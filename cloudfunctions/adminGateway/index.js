/**
 * 云函数：adminGateway —— 后台读写路由
 * 基本面录入 / 风险事件 / 参数配置 / 操作记录 / 数据管理，写操作后联动重算。
 * 单用户登录鉴权：密码与 token 存 param_config（admin_password / admin_token）。
 */

'use strict';

const crypto = require('crypto');
const cloudbase = require('@cloudbase/node-sdk');
const db = require('./common/utils/db');
const { COLLECTIONS, DEFAULT_PARAMS, RISK_EVENT_TYPES, FROZEN_PARAM_KEYS, pickTradeUpdate } = require('./common/constants');
const fund = require('./common/utils/fundamental');
const { validateDoc } = require('./common/schema');
const { liveTotalAsset, positionPct } = require('./common/utils/live-asset');
const {
  readAccountSnapshots, readAccountLedger, accountCheckpoint, checkpointCash, valueAccountHoldings
} = require('./common/utils/portfolio-account');
const {
  SYSTEM_SPLIT, confirmedCoreRatio, replayAccountSplits, projectAccountPositionSplit, bookFromRegisteredPositions
} = require('./common/account-position');
const { hashPassword, verifyPassword, getAdminToken, verifyAdminToken } = require('./common/utils/admin-auth');
const { requestId, safeErrorResponse } = require('./common/utils/gateway-errors');
const { triggerIntelRefresh } = require('./common/utils/intel-refresh');
// V3.6.5 Reader Migration：后台侧的 CLASS A（run-bound）读取也统一走 Authoritative Read Resolver
const publishStore = require('./common/utils/v365-publish-store');
const activeRead = require('./common/utils/v365-active-read');

let _authStore = null;
function authoritativeStore() {
  if (!_authStore) {
    try { _authStore = publishStore.createCloudbaseStore({ db }); } catch (e) { _authStore = null; }
  }
  return _authStore;
}

/**
 * 后台侧 authoritative 读取（**一次 request 只读一次 pointer** ⇒ run pinning）。
 * store 不可用 ⇒ fail-closed（⛔ 绝不回退 latest document）。
 */
async function resolveAuthoritativeDatasetAdmin(codes) {
  const store = authoritativeStore() || {
    getPointer: async () => null, listCandidates: async () => [],
    getCandidate: async () => null, getManifest: async () => null
  };
  return activeRead.readAuthoritativeDataset(store, { expected_codes: codes });
}
const { isDateStr, clampInt, isRiskEventTypeKey, normalizeRiskFlag, parseFiniteNumber } = require('./common/utils/request-validate');
// PR-UI-01：Health 四真值 / Canary 账本 / 每标的 Gen-1 契约 + legacy 声明 + runtime 三态真值
const {
  buildHealthTruth, buildCanaryLedger, buildEtfGen1, buildLegacyNotice,
  counterfactualInactiveReason, runtimeBool, safetyInvariant
} = require('./common/utils/gen1-ui-view-model');
// C-2：受控人工恢复 —— 复用 canonical 健康 latch / 熔断实现（⛔ 不新建第三份 Gen-1 health-state 实现）
const { HEALTH, computeHealthStatus } = require('./common/utils/gen1-circuit-breaker');
const {
  READ_STATUS, DOWN_STATES, readHealthState, writeHealthState, computeLatchedState, healthStateToGate
} = require('./common/utils/gen1-health-state');

const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });

function ok(data) { return { code: 0, data, message: 'ok' }; }
function fail(message, code = 1) { return { code, data: null, message }; }

function beijingDateStr() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }

/**
 * 后台 Gen-1 Canary 健康摘要（PR-UI-01 重写）：只读，不影响 Gen-1 / V3.6.1 的任何开关和计算。
 *
 * 数据源（四处真值）：
 *   runtime_status     authority / health 四真值 / canary 通路 / 账本（唯一运行时真相）
 *   gen1_health_state  持久化熔断 latch（交叉核对 current/latched/economic）
 *   ml_shadow_signal   每标的最新信号（概率 / 数据健康 / 域 / 日期）
 *   decision_result    每标的最新决策（Safety 许可 / 模型候选 / 反事实账本字段）
 *
 * 返回：Health 四字段（status/gate/source/safety_source，禁止合并）+ Canary Ledger 五字段
 * + authority + canary 权限链三真值（authorized / health_allowed / active，P1-1）
 * + 每标的信号表行（三种 stage 分列：stage_signal / stage_baseline / stage_effective）。
 * legacy 顶层字段（advisory_enabled / fast_path_enabled）保留一轮兼容，同时下发
 * 机器可读的 legacy.deprecated / legacy.do_not_use_for_authority（P1-2），
 * 权限真相只看 authority 与 canary.authorized / canary.health_allowed。
 */
async function getGen1Health() {
  const [{ params }, etfs, runtimeRows, healthRows] = await Promise.all([
    db.getParamConfig().catch(() => ({ params: {} })),
    db.getEtfList().catch(() => []),
    db.query(COLLECTIONS.RUNTIME_STATUS, { key: 'runtime-status' }, { limit: 1 }).catch(() => []),
    db.query(COLLECTIONS.GEN1_HEALTH_STATE, { key: 'gen1-health-state' }, { limit: 1 }).catch(() => [])
  ]);
  const p = params || {};
  const runtime = runtimeRows && runtimeRows[0] ? runtimeRows[0] : null;
  const healthState = healthRows && healthRows[0] ? healthRows[0] : null;
  const today = beijingDateStr();

  // V3.6.5 Reader Migration：decision 属 **CLASS A**（run-bound）⇒ 一次读取 pin 住 active run，
  // 之后按 code 取同一 run 的决策。⛔ 不再用 `decision_date desc limit 1` 猜"当前正式决策"（会跨 run 混读）。
  // ⚠️ 本改动**只换来源**，不触碰任何 Gen-1 权限/健康判据（Gen-1 Authority 不变）。
  const authDs = await resolveAuthoritativeDatasetAdmin((etfs || []).map((e) => e.code));
  const decisionByCode = authDs.available ? authDs.decision_map : {};

  const rows = await Promise.all((etfs || []).map(async (etf) => {
    const [signals, dailyRows] = await Promise.all([
      db.query(COLLECTIONS.ML_SHADOW_SIGNAL, { code: etf.code }, {
        orderBy: [{ field: 'date', direction: 'desc' }], limit: 1 // v365-reader-allow:input-data
      }).catch(() => []),
      db.query(COLLECTIONS.ETF_DAILY, { code: etf.code }, {
        orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 10 // v365-reader-allow:input-data
      }).catch(() => [])
    ]);
    const signal = signals[0] || null;
    const decision = decisionByCode[etf.code] || null;
    const signalDate = String((signal && (signal.date || signal.signal_date)) || '').slice(0, 10) || null;
    // 信号应与最新“正式 EOD”对齐，而不是强制等于自然日；盘中/早晨没有
    // 当日收盘数据时，上一交易日信号仍是有效的最新参考。
    const latestEod = (dailyRows || []).find((r) => r.source !== 'realtime' && r.trade_date && Number.isFinite(Number(r.close)));
    const latestEodDate = latestEod ? String(latestEod.trade_date).slice(0, 10) : null;
    const fresh = !!signalDate && (!latestEodDate || signalDate >= latestEodDate);
    // PR-UI-01：新契约行（信号 / 数据健康 / 域 / Safety / 反事实，全部来自决策+信号真值）
    const gen1 = buildEtfGen1({ code: etf.code, sector: etf.sector, decision, signal, runtime });
    return {
      code: etf.code,
      name: etf.name,
      signal_date: signalDate,
      latest_eod_date: latestEodDate,
      status: !signal ? '缺少信号' : (fresh ? '与最新收盘同步' : '等待最新收盘信号'),
      fresh,
      probability: gen1.signal.probability,
      permission: gen1.safety.permission,
      fast_path_candidate: !!(decision && decision.gen1_model_candidate === true),
      // 新契约字段（Control Center Main5 Signal Table 消费）
      gen1_status: gen1.status,
      // PR-UI-01 review-fix（P0）：三种 stage 分开下发，禁止互相冒充。
      // stage 保留一轮兼容 = stage_signal（模型评估时的 EOD stage），不再等于 effective。
      stage: gen1.stages.signal,
      stage_signal: gen1.stages.signal,
      stage_baseline: gen1.stages.baseline,
      stage_effective: gen1.stages.effective,
      threshold: gen1.signal.threshold,
      model_candidate: gen1.signal.model_candidate,
      data_health_status: gen1.data.health_status,
      source_trade_date: gen1.data.source_trade_date,
      benchmark_latest_date: gen1.data.benchmark_latest_date,
      domain_status: gen1.applicability.domain_status,
      domain_permission: gen1.applicability.domain_permission,
      safety_permission: gen1.safety.permission,
      // PR-UI-01 review-fix（P0-1）：阶段门四件套 —— EOD 门 / 基线门分开，不再是单一模糊 stage
      safety_eod_stage: gen1.safety.eod_stage,
      safety_baseline_stage: gen1.safety.baseline_stage,
      safety_binding_stage: gen1.safety.binding_stage,
      safety_binding_stage_source: gen1.safety.binding_stage_source,
      canary_eligible: !!(decision && decision.gen1_canary_eligible === true),
      baseline_suggested_pct: decision && decision.suggested_position != null ? decision.suggested_position : null,
      counterfactual_suggested_pct: gen1.counterfactual.suggested_pct,
      counterfactual_delta_pct: gen1.counterfactual.delta_pct
    };
  }));

  const healthTruth = buildHealthTruth(runtime);
  const ledger = buildCanaryLedger(runtime);
  return {
    model_id: (runtime && runtime.ml_model_id) || p.ml_challenger_model_id || 'HVT-A-ET-20260830',
    frozen: (runtime ? runtime.ml_gen1_frozen !== false : p.ml_gen1_frozen !== false),
    // legacy 兼容字段（一轮保留；不得再被解读为真实运行权限 —— 权限真相看 authority /
    // canary.authorized / canary.health_allowed；下方 legacy 块给出机器可读的禁用声明）
    advisory_enabled: p.ml_shadow_observe === true && p.ml_advisory_enabled === true,
    fast_path_enabled: p.ml_shadow_observe === true && p.ml_advisory_enabled === true && p.ml_fast_path_enabled === true,
    legacy_params_note: '兼容/历史配置；真实运行权限请看 runtime_status',
    auto_trading: '关闭',
    // 观测真值可用性（PR-UI-01 final-fix）：false 时 UI 必须显示 UNKNOWN ——
    // 「读不到 runtime_status」与「确认安全」是两件事，不得显示绿色
    runtime_status_available: !!runtime,
    today,
    // 新契约（PR-UI-01）
    authority: {
      value: runtime ? (runtime.gen1_authority || null) : null,
      label: runtime ? (runtime.gen1_authority_label || null) : null
    },
    // Health 四真值：逐字段独立，禁止合并为一个“健康正常”
    gen1_health_status: healthTruth.gen1_health_status,
    gen1_health_gate_status: healthTruth.gen1_health_gate_status,
    gen1_health_source: healthTruth.gen1_health_source,
    gen1_safety_source: healthTruth.gen1_safety_source,
    health_latch: healthState ? {
      current_health: healthState.current_health || null,
      latched_health: healthState.latched_health || null,
      manual_review_required: healthState.manual_review_required === true,
      economic_health: healthState.economic_health || null,
      runtime_data_health: healthState.runtime_data_health || null
    } : null,
    canary: (() => {
      // PR-UI-01 review-fix（P1-1）：权限链三真值独立下发，
      // active=false 时可回答到底是 Authority 没授权 / Health 不允许 / 其它条件未过。
      // PR-UI-01 final-fix（P0）：全部改为**三态**（true / false / null=UNKNOWN）——
      // 读不到 runtime_status 时必须是 null，不得当成「确认 false」伪造安全状态。
      const authorized = runtimeBool(runtime, 'gen1_counterfactual_canary_authorized');
      const healthAllowed = runtimeBool(runtime, 'gen1_counterfactual_canary_health_allowed');
      const active = runtimeBool(runtime, 'gen1_counterfactual_canary_active');
      const productionWrite = runtimeBool(runtime, 'gen1_production_write');
      const fastPathEnabled = runtimeBool(runtime, 'gen1_production_fast_path_enabled');
      const autoExecution = runtimeBool(runtime, 'gen1_auto_execution');
      return {
        authorized,
        health_allowed: healthAllowed,
        active,
        inactive_reason: counterfactualInactiveReason(authorized, healthAllowed, active),
        invocations: runtime && runtime.gen1_counterfactual_canary_invocations != null
          ? runtime.gen1_counterfactual_canary_invocations : null,
        production_write: productionWrite,
        production_fast_path_enabled: fastPathEnabled,
        auto_execution: autoExecution,
        // 不变量期望全部为 false；任一 true → false（报警）；任一 UNKNOWN → null（不得显示绿色）
        safety_invariant_ok: safetyInvariant(productionWrite, fastPathEnabled, autoExecution)
      };
    })(),
    // Canary Ledger（cap 合规证据只看 intended；target_sum 仅 info）
    ledger,
    // PR-UI-01 review-fix（P1-2）：legacy 块显式声明 deprecated
    legacy: buildLegacyNotice(),
    // V3.6.5 Reader Migration：**只读 provenance**（decision 是从哪个 active run 读的）。
    // ⚠️ 刻意命名为 `authoritative_read`：与上方 `authority`（**Gen-1 Authority 真相**）**同名不同义**，
    //    ⛔ 两者不得合并、不得互相推断；本键不参与任何权限/健康判定。
    authoritative_read: activeRead.buildAuthoritativeProvenance(authDs),
    rows
  };
}

/** Gen-2 Selection Shadow 只读观察（P1-2 消费闭环 + 工作包5）。
 *  消费者先选「同交易日最新 completed 运行」，再按其 run_id 读取 gen2_ranking，
 *  禁止按每只 ETF 最新日期拼接。Gen-2 仅有 selection_share / candidate_weight 观察权限，
 *  final_target_pct 由 V3.6.1 Safety Core 产出，本接口不读取、不合并。 */
async function getGen2SelectionShadow(query) {
  const tradeDate = query.date || query.trade_date || null;
  // 1) 选最新 completed 运行：优先指定日期，否则取最新 completed
  let runRows;
  if (tradeDate) {
    runRows = await db.query(COLLECTIONS.GEN2_SHADOW, { type: 'gen2_run', status: 'completed', run_date: tradeDate }, {
      orderBy: [{ field: 'created_at', direction: 'desc' }], limit: 1
    }).catch(() => []);
  } else {
    runRows = await db.query(COLLECTIONS.GEN2_SHADOW, { type: 'gen2_run', status: 'completed' }, {
      orderBy: [{ field: 'created_at', direction: 'desc' }], limit: 1
    }).catch(() => []);
  }
  const run = runRows[0] || null;
  if (!run) {
    return { run: null, rankings: [], selection: null };
  }
  // 2) 按 run_id 读该次完整横截面（不做按 code 最新拼接）
  const rankings = await db.query(COLLECTIONS.GEN2_SHADOW, { type: 'gen2_ranking', run_id: run.run_id }, {
    orderBy: [{ field: 'rank', direction: 'asc' }]
  }).catch(() => []);
  // 3) 观察字段分层：selection_share（池内相对份额）/ candidate_weight（影子权重 0-1）。
  //    final_target_pct 明确不在 Gen-2 权限内，此处不产出。
  const selection = {
    run_id: run.run_id,
    run_date: run.run_date,
    as_of_trade_date: run.as_of_trade_date,
    mode: run.mode || null,
    engine_id: run.engine_id || null,
    universe_version: run.universe_version || null,
    eligible_count: run.eligible_count ?? null,
    ranked_count: run.ranked_count ?? null,
    selection_confidence: run.selection_confidence || null,
    confidence_reason: run.confidence_reason || null,
    role_classification: run.role_classification || null,
    universe_coverage: run.universe_coverage || null,
    benchmark: run.benchmark || null,
    production_write: run.production_write === true,
    status: run.status,
  };
  const rows = (rankings || []).map((r) => ({
    code: r.code,
    name: r.name || '',
    correlation_cluster: r.correlation_cluster || '',
    rank: r.rank ?? null,
    alpha_score_v2: r.alpha_score_v2 ?? null,
    trend_gate: r.trend_gate === true,
    regime: r.regime || null,
    proposed_role: r.proposed_role || null,
    role: r.role || null,
    persistence_days: r.persistence_days ?? null,
    reason_codes: r.reason_codes || null,
    selection_share: r.target_weight ?? 0,   // 池内相对份额（观察字段）
    candidate_weight: r.target_weight ?? 0,  // 影子组合权重 0-1（观察字段）
    defense_state: r.defense_state || null,
  }));
  return { run, rankings: rows, selection };
}

/** Integrated Shadow 只读观察（WP7 消费端）。
 *  消费者先选「最新 completed 运行」，再按其 run_id 读取 integrated_shadow_result，
 *  禁止按每只 ETF 最新日期拼接。结果含四层（Gen-2 选池 / Gen-1 择时 / V3.6.1 基线 / 集成反事实建议），
 *  production_write 恒 false，final_target 明确不产出（反事实建议用 safety_clamped_target 表达）。 */
async function getIntegratedShadow(query) {
  const tradeDate = query.date || query.trade_date || null;
  let runRows;
  if (tradeDate) {
    runRows = await db.query(COLLECTIONS.INTEGRATED_SHADOW_RUN, { status: 'completed', run_date: tradeDate }, {
      orderBy: [{ field: 'created_at', direction: 'desc' }], limit: 1
    }).catch(() => []);
  } else {
    runRows = await db.query(COLLECTIONS.INTEGRATED_SHADOW_RUN, { status: 'completed' }, {
      orderBy: [{ field: 'created_at', direction: 'desc' }], limit: 1
    }).catch(() => []);
  }
  const run = runRows[0] || null;
  if (!run) return { run: null, results: [] };
  const results = await db.query(COLLECTIONS.INTEGRATED_SHADOW_RESULT, { run_id: run.run_id }, {
    orderBy: [{ field: 'gen2_rank', direction: 'asc' }]
  }).catch(() => []);
  return { run, results: results || [] };
}

/* ---------- 登录鉴权 ---------- */

const genToken = () => crypto.randomBytes(24).toString('hex');

function requestIp(event) {
  const rc = event && event.requestContext;
  const source = rc && ((rc.identity && rc.identity.sourceIp) || (rc.http && rc.http.sourceIp));
  if (source) return String(source).slice(0, 64);
  const headers = (event && event.headers) || {};
  const forwarded = Object.keys(headers).find((k) => k.toLowerCase() === 'x-forwarded-for');
  return forwarded ? String(headers[forwarded]).split(',')[0].trim().slice(0, 64) : 'unknown';
}

function ipGuardKey(ip) {
  return `admin_login_guard_ip_${crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 24)}`;
}

async function readLoginGuard(key = 'admin_login_guard') {
  const guard = await db.query(COLLECTIONS.PARAM_CONFIG, { key }, { limit: 1 });
  const row = guard.length ? guard[0] : null;
  const gv = row && row.value ? row.value.v : null;
  return { row, gv };
}

/** 登录失败累加（IP 独立退避；不再全局锁死管理员账号） */
async function bumpLoginFail(key, mode = 'ip') {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { row, gv: cur } = await readLoginGuard(key);
    const failCount = (cur && cur.fail_count) || 0;
    const newFail = failCount + 1;
    const lockMinutes = mode === 'ip'
      ? (newFail >= 20 ? 30 : (newFail >= 10 ? 5 : (newFail >= 5 ? 1 : 0)))
      : 0;
    const locked = lockMinutes > 0;
    const newGuard = {
      fail_count: newFail,
      locked_until: locked ? new Date(Date.now() + lockMinutes * 60000).toISOString() : null,
      last_fail_at: new Date().toISOString()
    };
    const prevVersion = row && row.version != null ? row.version : 0;
    const again = await readLoginGuard(key);
    if (again.row && again.row.version !== prevVersion) continue;
    await db.upsert(COLLECTIONS.PARAM_CONFIG,
      {
        key,
        value: { v: newGuard },
        version: prevVersion + 1,
        updated_at: new Date()
      },
      { key });
    return { locked, newFail, lockMinutes };
  }
  return { locked: mode === 'ip', newFail: 20, lockMinutes: mode === 'ip' ? 30 : 0 };
}

async function resetLoginGuard(key = 'admin_login_guard') {
  await db.upsert(COLLECTIONS.PARAM_CONFIG,
    { key, value: { v: { fail_count: 0, locked_until: null, last_fail_at: null } }, version: 1, updated_at: new Date() },
    { key });
}

async function savePasswordHash(password, prevVersion) {
  const hashed = hashPassword(password);
  await db.upsert(COLLECTIONS.PARAM_CONFIG,
    {
      key: 'admin_password',
      value: { v: hashed },
      version: (prevVersion || 0) + 1,
      updated_at: new Date()
    },
    { key: 'admin_password' });
}

/** 登录：IP 维度指数退避；账号只累加延迟状态，不再全局锁死。 */
async function login(payload, event) {
  const { password } = payload;
  if (!password) return fail('密码不能为空');

  const ipKey = ipGuardKey(requestIp(event));
  const { gv: ipGuard } = await readLoginGuard(ipKey);
  if (ipGuard && ipGuard.locked_until && new Date(ipGuard.locked_until).getTime() > Date.now()) {
    const remainMin = Math.ceil((new Date(ipGuard.locked_until).getTime() - Date.now()) / 60000);
    return fail(`当前来源尝试过多，请 ${remainMin} 分钟后再试`, 429);
  }

  const rows = await db.query(COLLECTIONS.PARAM_CONFIG, { key: 'admin_password' }, { limit: 1 });
  // 去掉 1234 兜底：密码未初始化时拒绝登录，提示先初始化（部署后必须手动设置密码）
  if (rows.length === 0 || !rows[0].value || !rows[0].value.v) {
    return fail('后台密码未初始化，请联系管理员先在 param_config 设置 admin_password', 403);
  }
  const saved = rows[0].value.v;
  const checked = verifyPassword(password, saved);
  if (!checked.ok) {
    const account = await bumpLoginFail('admin_login_guard', 'account');
    const ip = await bumpLoginFail(ipKey, 'ip');
    const retrySec = Math.min(60, Math.max(1, 2 ** Math.min(account.newFail - 1, 6)));
    if (ip.locked) return fail(`当前来源尝试过多，请 ${ip.lockMinutes} 分钟后再试`, 429);
    return fail(`密码错误，请 ${retrySec} 秒后重试`, 401);
  }

  if (checked.migrate) {
    await savePasswordHash(password, rows[0].version);
  }

  // 登录成功：重置失败计数，生成 24h 有效 token
  const token = genToken();
  const expAt = new Date(Date.now() + 24 * 3600 * 1000);
  await db.upsert(COLLECTIONS.PARAM_CONFIG,
    { key: 'admin_token', value: { v: token, exp: expAt }, version: 1, updated_at: new Date() },
    { key: 'admin_token' });
  await resetLoginGuard('admin_login_guard');
  await resetLoginGuard(ipKey);
  return ok({ token, expires_at: expAt.toISOString() });
}

/** 修改密码（旧 token 失效，强制重登） */
async function changePassword(payload) {
  const { oldPassword, newPassword } = payload;
  if (!oldPassword || !newPassword) return fail('新旧密码必填');
  const rows = await db.query(COLLECTIONS.PARAM_CONFIG, { key: 'admin_password' }, { limit: 1 });
  if (rows.length === 0 || !rows[0].value || !rows[0].value.v) {
    return fail('后台密码未初始化，无法修改', 403);
  }
  const saved = rows[0].value.v;
  const checked = verifyPassword(oldPassword, saved);
  if (!checked.ok) return fail('原密码错误', 401);
  if (String(newPassword).length < 4) return fail('新密码至少 4 位');
  await savePasswordHash(newPassword, rows[0].version);
  await db.upsert(COLLECTIONS.PARAM_CONFIG,
    { key: 'admin_token', value: { v: '', exp: null }, updated_at: new Date() }, { key: 'admin_token' }); // 失效
  return ok({ changed: true });
}

/** 登出（失效 token） */
async function logout() {
  await db.upsert(COLLECTIONS.PARAM_CONFIG,
    { key: 'admin_token', value: { v: '', exp: null }, updated_at: new Date() }, { key: 'admin_token' });
  return ok({ loggedOut: true });
}

/* ---------- 基本面 ---------- */

async function getFundamentalConfig(code) {
  const rows = await db.query(COLLECTIONS.FUNDAMENTAL_CONFIG, { code }, {
    orderBy: [{ field: 'indicator', direction: 'asc' }]
  });
  return { code, configs: rows };
}

async function saveFundamentalConfig(payload) {
  const { code, configs } = payload;
  if (!code || !Array.isArray(configs)) return fail('参数错误：code/configs 必填');
  for (const cfg of configs) {
    if (!cfg.indicator) continue;
    await db.upsert(COLLECTIONS.FUNDAMENTAL_CONFIG, {
      code, indicator: cfg.indicator, name: cfg.name || '', weight: cfg.weight || 0,
      freq: cfg.freq || 'monthly', source: cfg.source || 'manual', unit: cfg.unit || '',
      metric_type: cfg.metric_type || 'quantitative',
      layer: cfg.layer || '',
      signal_invert: cfg.signal_invert === true
    }, { code, indicator: cfg.indicator });
  }
  return ok({ code, saved: configs.length });
}

async function addFundamentalData(payload) {
  const { code, indicator, value, source, confidence, data_date, unit, note } = payload;
  if (!code || !indicator || value == null || !source) return fail('参数错误：code/indicator/value/source 必填');
  let valueNum;
  let confidenceNum;
  try {
    valueNum = parseFiniteNumber(value, { name: 'value', min: -1e15, max: 1e15 });
    confidenceNum = parseFiniteNumber(confidence, { name: 'confidence', min: 0, max: 1 });
  } catch (e) { return fail(e.message, 400); }
  if (confidence == null) return fail('置信度 confidence 必填（0~1）', 400);
  if (data_date && !isDateStr(data_date)) return fail('data_date 须为 YYYY-MM-DD');

  // P2-1：schema 校验（类型 + 范围：confidence 0~1、value 数字）
  // 注：direction/prev 由后端自动计算，校验时跳过
  const doc = {
    code, indicator, data_date: data_date || beijingDateStr(), value: valueNum,
    source, confidence: confidenceNum, unit: unit || '', note: note || ''
  };
  const v = validateDoc(COLLECTIONS.FUNDAMENTAL_SERIES, doc, { skipRequired: true });
  if (!v.ok) return fail(`校验失败：${v.errors.join('；')}`);

  const prevRows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES, { code, indicator }, {
    orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 1
  });
  const prev = prevRows.length > 0 ? prevRows[0].value : null;
  let direction = 'na';
  if (prev != null && valueNum != null) {
    if (valueNum > prev) direction = 'up';
    else if (valueNum < prev) direction = 'down';
    else direction = 'flat';
  }

  doc.direction = direction;
  doc.prev = prev;
  const isVeto = source === 'manual_veto' || fund.isQualitative(code, indicator);
  if (isVeto && fund.isQualitative(code, indicator)) {
    const week = fund.weekDataDate();
    await db.upsert(COLLECTIONS.FUNDAMENTAL_EVIDENCE, {
      code, indicator, week_date: week, title: note || '人工否决',
      grade: valueNum, confidence: confidenceNum, source: 'manual_veto',
      reason: note || '人工否决', created_at: new Date()
    }, { code, indicator, week_date: week, title: note || '人工否决' });
    doc.data_date = week;
    doc.source = 'manual_veto';
    doc.unit = '级';
    doc.direction = 'na';
  }
  await db.upsert(COLLECTIONS.FUNDAMENTAL_SERIES, doc, { code, indicator, data_date: doc.data_date });

  return ok({ code, indicator, prev, direction: doc.direction, saved: true, veto: isVeto && fund.isQualitative(code, indicator) });
}

async function getFundamentalSeries(code, indicator) {
  const rows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES, { code, indicator }, {
    orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 200
  });
  return { code, indicator, series: rows };
}

async function getEtfHoldings(code) {
  let rows = [];
  try {
    rows = await db.query(COLLECTIONS.ETF_HOLDINGS, { code }, { limit: 40 });
  } catch (e) { rows = []; }
  const latest = {};
  rows.forEach((r) => {
    if (!latest.report_date || r.report_date > latest.report_date) latest.report_date = r.report_date;
  });
  const holdings = rows.filter((r) => r.report_date === latest.report_date).sort((a, b) => a.rank - b.rank);
  return { code, report_date: latest.report_date || null, holdings };
}

/* ---------- 风险事件 ---------- */

async function readCorePublication() {
  try {
    const codes = (await db.getEtfList()).map((etf) => etf.code);
    if (!codes.length) return null;
    const active = await resolveAuthoritativeDatasetAdmin(codes);
    if (!active.available || active.run_status?.status !== 'COMPLETE'
      || !active.active_run_id || !Number.isSafeInteger(active.active_revision)
      || !isDateStr(active.expected_trade_date)) return null;
    return {
      publication: { run_id: active.active_run_id, revision: active.active_revision, trade_date: active.expected_trade_date },
      decisions: codes.map((code) => active.decision_map[code])
    };
  } catch (_) {
    return null;
  }
}

async function recomputeAdminDecision(request) {
  try {
    return await app.callFunction(request);
  } catch (e) {
    const denied = ['WRITER_ADMISSION_CLOSED', 'WRITER_ADMISSION_DENIED',
      'WRITER_CALLER_BUDGET_EXHAUSTED', 'WRITER_CALLER_IDENTITY_UNAVAILABLE', 'WRITER_CONTROL_UNAVAILABLE'].includes(e.code);
    return { error: String(e.message || e), outcome: denied ? 'FAILED' : 'UNCONFIRMED' };
  }
}

async function postRisk(payload) {
  const { code, event_type, reason, risk_flag, risk_override, action } = payload;
  if (action === 'resolve') {
    // 解除：必须填解除理由
    if (!payload.resolve_reason && !reason) return fail('解除必须填写解除理由');
    const id = payload.event_id;
    if (!id) return fail('缺少 event_id');
    const updated = await db.updateById(COLLECTIONS.RISK_EVENTS, id, {
      status: 'resolved', resolve_time: new Date(), note: payload.resolve_reason || reason
    });
    if (!updated) return fail('风险事件不存在或登记解除失败', 404);
    // P2-2：联动重算失败落库（不静默吞错）
    const recomputed = await recomputeAdminDecision({ name: 'runDecisionEngine', data: { from: 'riskResolve' } });
    if (recomputed?.error) {
      await db.getCollection(COLLECTIONS.FETCH_LOG).add({
        source: 'admin_trigger', fetch_time: new Date(), status: 'fail',
        item_count: 0, error: recomputed.error.slice(0, 200), task_name: 'runDecisionEngine(riskResolve)', duration_ms: 0
      }).catch(() => null);
    }
    return ok({ resolved: true, event_id: id, recomputed });
  }

  // 触发
  if (!code || !event_type || !reason) return fail('参数错误：code/event_type/reason 必填');
  if (!isRiskEventTypeKey(event_type)) return fail('event_type 无效，须为 POLICY/TECH/DEMAND/STRUCTURE/FALSIFY/OTHER');
  const flag = normalizeRiskFlag(risk_flag, (String(event_type).toUpperCase() === 'FALSIFY' ? 'RED' : 'YELLOW'));
  const doc = {
    code,
    event_type: RISK_EVENT_TYPES[event_type] || event_type,
    risk_flag: flag,
    // RED or an explicit override enters the risk circuit-breaker branch.
    risk_override: risk_override === true,
    trigger_time: new Date(),
    resolve_time: null,
    status: 'active',
    reason,
    note: payload.note || ''
  };
  const res = await db.getCollection(COLLECTIONS.RISK_EVENTS).add(doc);

  // 联动重算
  const recomputed = await recomputeAdminDecision({ name: 'runDecisionEngine', data: { from: 'riskTrigger' } });
  return ok({ event_id: (res && res.id) || null, recomputed });
}

async function getRiskList() {
  const [rows, published] = await Promise.all([
    db.query(COLLECTIONS.RISK_EVENTS, {}, { orderBy: [{ field: 'trigger_time', direction: 'desc' }], limit: 200 }),
    readCorePublication()
  ]);
  return {
    list: rows,
    publication: published?.publication ?? null,
    published_risk: published?.decisions.map(({ code, risk_flag, risk_override }) => ({ code, risk_flag, risk_override })) ?? []
  };
}

/* ---------- 参数配置 ---------- */

function paramValueType(key, stored) {
  const raw = stored && typeof stored === 'object' && Object.hasOwn(stored, 'v') ? stored.v : stored;
  const expected = Object.hasOwn(DEFAULT_PARAMS, key) ? (DEFAULT_PARAMS[key] ?? raw) : raw;
  return Array.isArray(expected) ? 'array' : expected == null ? null : typeof expected;
}

async function getParams() {
  const [rows, published] = await Promise.all([
    db.query(COLLECTIONS.PARAM_CONFIG, {}, { orderBy: [{ field: 'key', direction: 'asc' }] }),
    readCorePublication()
  ]);
  // 敏感凭据不下发：admin_password / admin_token 仅服务端内部使用
  return {
    list: rows
      .filter((r) => r.key !== 'admin_password' && r.key !== 'admin_token')
      .map((r) => ({ ...r, value_type: paramValueType(r.key, r.value), frozen: FROZEN_PARAM_KEYS.indexOf(r.key) >= 0 })),
    publication: published?.publication ?? null
  };
}

async function updateParam(payload) {
  const { key } = payload;
  let { value } = payload;
  if (typeof key !== 'string' || !key.trim() || value == null || (typeof value === 'string' && !value.trim())) {
    return fail('参数错误：key/value 必填', 400);
  }
  // 敏感凭据禁止直接改写（改密码走 changePassword，token 由登录/登出管理）
  if (key === 'admin_password' || key === 'admin_token') {
    return fail('敏感参数不允许直接修改，请使用修改密码功能', 403);
  }
  if (FROZEN_PARAM_KEYS.indexOf(key) >= 0) {
    return fail(`参数 ${key} 已冻结，禁止从后台改。解冻须改 constants.FROZEN_PARAM_KEYS`, 403);
  }

  // R3-6：关键阈值参数范围校验（百分比类 0~100、比率类 0~1、正整数类）
  // 命中规则的 key 才校验；未收录 key 不拦截（兼容自由参数）
  const rangeRules = {
    sideway_days: [0, 100], sideway_days_min: [0, 100], sideway_days_mature: [0, 100],
    sideway_range_base: [0, 100], sideway_range_max: [0, 100], sideway_range_hard_cap: [0, 100],
    ma20_slope_flat: [0, 100], trend_context_up: [-100, 100], trend_context_down: [-100, 100],
    tech_sector_max: [0, 100], single_etf_max: [0, 100],
    premium_qdii_light: [0, 100], premium_qdii_obvious: [0, 100], premium_qdii_extreme: [0, 100],
    premium_etf_light: [0, 100], premium_etf_obvious: [0, 100], premium_etf_extreme: [0, 100],
    bias_20d_hot: [0, 100], bias_20d_crowd: [0, 100],
    cooldown_days: [0, 365], add_breakout_max_pct: [0, 100],
    volume_ratio: [0, 1], volume_ratio_mild: [0, 1], volume_ratio_high: [0, 1], volume_ratio_extreme: [0, 1],
    stagnation_atr_ratio: [0, 1]
  };
  const rows = await db.query(COLLECTIONS.PARAM_CONFIG, { key }, { limit: 1 });
  const type = paramValueType(key, rows[0]?.value);
  if (type === 'boolean' && typeof value !== 'boolean') return fail(`参数 ${key} 必须为布尔值`, 400);
  const rule = Object.hasOwn(rangeRules, key) ? rangeRules[key] : null;
  if (rule || type === 'number') {
    if (typeof value !== 'number' && typeof value !== 'string') return fail(`参数 ${key} 必须为数字`, 400);
    try {
      value = parseFiniteNumber(value, { name: key, ...(rule ? { min: rule[0], max: rule[1] } : {}) });
    } catch (e) {
      return fail(e.message, 400);
    }
  }
  let version;
  let prevValue = null;
  if (rows.length === 0) {
    version = 1;
    await db.getCollection(COLLECTIONS.PARAM_CONFIG).add({
      key, value: { v: value }, prev_value: null, version, updated_at: new Date()
    });
  } else {
    const old = rows[0];
    prevValue = old.value;
    version = (old.version || 0) + 1;
    await db.updateById(COLLECTIONS.PARAM_CONFIG, old._id, {
      value: { v: value }, prev_value: old.value, version, updated_at: new Date()
    });
  }

  // 联动重算
  const recomputed = await recomputeAdminDecision({ name: 'runDecisionEngine', data: { from: 'paramChange' } });
  return ok({ key, prev_value: prevValue, value: { v: value }, version, recomputed });
}

/* ---------- 操作记录 ---------- */

async function tradeCRUD(payload) {
  const action = payload._op || 'list';
  if (action === 'list') {
    const rows = await db.query(COLLECTIONS.TRADE_LOG, {}, {
      orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 200
    });
    return ok({ list: rows });
  }
  if (action === 'initialize_split') return initializeAccountSplit(payload.code);
  if (action === 'create') {
    const { trade_date, code, action: tradeAction, shares, price, amount, reason, decision_id, position_after, add_mode } = payload;
    if (!trade_date || !code || !tradeAction || shares == null || price == null) {
      return fail('参数错误：trade_date/code/action/shares/price 必填');
    }
    if (!isDateStr(trade_date)) return fail('trade_date 须为 YYYY-MM-DD', 400);
    if (!/^[0-9]{6}$/.test(String(code))) return fail('code 必须为 6 位 ETF 代码', 400);
    const etf = await db.getEtf(code);
    if (!etf || etf.status === 'disabled' || etf.enabled_for_api === false) return fail('ETF 不存在或未启用', 404);
    let sharesNum;
    let priceNum;
    let amountNum = null;
    let positionNum = null;
    try {
      sharesNum = parseFiniteNumber(shares, { name: 'shares', min: 0, max: 1e12 });
      priceNum = parseFiniteNumber(price, { name: 'price', min: Number.EPSILON, max: 1e9 });
      if (amount != null) amountNum = parseFiniteNumber(amount, { name: 'amount', min: 0, max: 1e15 });
      if (position_after != null) positionNum = parseFiniteNumber(position_after, { name: 'position_after', min: 0, max: 100 });
    } catch (e) { return fail(e.message, 400); }
    if (!['buy', 'sell'].includes(tradeAction)) return fail('action 必须为 buy 或 sell', 400);
    const checkpoint = await prepareAccountCash();
    if (!checkpoint) return fail('账户现金基准待核对', 409);
    const fillAmt = amountNum != null ? amountNum : sharesNum * priceNum;
    const res = await db.getCollection(COLLECTIONS.TRADE_LOG).add({
      trade_date, code, action: tradeAction, shares: sharesNum, price: priceNum,
      amount: fillAmt,
      reason: reason || '', decision_id: decision_id || '', position_after: positionNum,
      add_mode: add_mode || '', created_at: new Date(),
      split_core_ratio: confirmedCoreRatio(checkpoint.positions.find((item) => item.code === code), trade_date)
    });
    // 仓位联动：手动 position_after 优先；分母一律用持股市值+现金
    const sync = await autoSyncPosition(code, checkpoint, { manualPosition: positionNum });
    if (sync && sync.ok && sync.position != null && !sync.manual && res && res.id) {
      await db.updateById(COLLECTIONS.TRADE_LOG, res.id, { position_after: sync.position });
    }
    return ok({ id: (res && res.id) || null, created: true, sync });
  }
  if (action === 'update') {
    const id = payload._id;
    if (!id) return fail('缺少 _id');
    const old = await db.getById(COLLECTIONS.TRADE_LOG, id);
    if (!old) return fail('记录不存在', 404);
    const data = pickTradeUpdate(payload);
    if (!Object.keys(data).length) return fail('没有可更新的字段');
    try {
      if (data.trade_date != null && !isDateStr(data.trade_date)) throw new Error('trade_date 须为 YYYY-MM-DD');
      if (data.shares != null) data.shares = parseFiniteNumber(data.shares, { name: 'shares', min: 0, max: 1e12 });
      if (data.price != null) data.price = parseFiniteNumber(data.price, { name: 'price', min: Number.EPSILON, max: 1e9 });
      if (data.amount != null) data.amount = parseFiniteNumber(data.amount, { name: 'amount', min: 0, max: 1e15 });
      if (data.position_after != null) data.position_after = parseFiniteNumber(data.position_after, { name: 'position_after', min: 0, max: 100 });
      if (data.action != null && !['buy', 'sell'].includes(data.action)) throw new Error('action 必须为 buy 或 sell');
      if (data.code != null) {
        if (!/^[0-9]{6}$/.test(String(data.code))) throw new Error('code 必须为 6 位 ETF 代码');
        const nextEtf = await db.getEtf(data.code);
        if (!nextEtf || nextEtf.status === 'disabled' || nextEtf.enabled_for_api === false) throw new Error('ETF 不存在或未启用');
      }
    } catch (e) { return fail(e.message, 400); }
    const quantityChanged = data.shares != null && data.shares !== Number(old.shares);
    const priceChanged = data.price != null && data.price !== Number(old.price);
    if (data.amount == null && (quantityChanged || priceChanged)) {
      data.amount = Number(data.shares ?? old.shares) * Number(data.price ?? old.price);
    }
    const valuationChanged = quantityChanged || priceChanged
      || (data.amount != null && data.amount !== Number(old.amount ?? Number(old.shares) * Number(old.price)))
      || ['code', 'action', 'trade_date'].some((key) => data[key] != null && data[key] !== old[key]);
    // Older clients prefill the historical percentage on edit.
    const manualPosition = data.position_after != null
      && (payload.position_override === true || data.position_after !== Number(old.position_after ?? NaN))
      ? data.position_after : null;
    if (manualPosition == null) delete data.position_after;
    if (!valuationChanged && manualPosition == null) {
      if (Object.keys(data).length) await db.updateById(COLLECTIONS.TRADE_LOG, id, data);
      return ok({ updated: true, sync: null });
    }
    const checkpoint = await prepareAccountCash();
    if (!checkpoint) return fail('账户现金基准待核对', 409);
    if (Object.hasOwn(old, 'split_core_ratio') &&
      ((data.code != null && data.code !== old.code) || (data.trade_date != null && data.trade_date !== old.trade_date))) {
      const target = checkpoint.positions.find((item) => item.code === (data.code || old.code));
      data.split_core_ratio = confirmedCoreRatio(target, data.trade_date || old.trade_date);
    }
    await db.updateById(COLLECTIONS.TRADE_LOG, id, data);
    const sync = await autoSyncPosition(data.code || old.code, checkpoint, {
      previousCode: old.code, manualPosition
    });
    if (sync && sync.ok && sync.position != null && !sync.manual) {
      await db.updateById(COLLECTIONS.TRADE_LOG, id, { position_after: sync.position });
    }
    return ok({ updated: true, sync });
  }
  if (action === 'delete') {
    const id = payload._id;
    if (!id) return fail('缺少 _id');
    const old = await db.getById(COLLECTIONS.TRADE_LOG, id);
    if (!old) return ok({ deleted: true, sync: null });
    const checkpoint = await prepareAccountCash();
    if (!checkpoint) return fail('账户现金基准待核对', 409);
    await db.removeById(COLLECTIONS.TRADE_LOG, id);
    const sync = await autoSyncPosition(old.code, checkpoint);
    return ok({ deleted: true, sync });
  }
  return fail('未知 action');
}

async function initializeAccountSplit(code) {
  if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return fail('code 必须为 6 位 ETF 代码', 400);
  const [position, ledger] = await Promise.all([db.getPosition(code), readAccountLedger(db)]);
  if (!position || position.shares === 0 || position.split_source === SYSTEM_SPLIT) {
    return ok({ initialized: false, code });
  }
  if (!ledger.complete || ledger.holdings[code]?.shares !== position.shares
    || !Number.isFinite(position.current_position) || position.current_position < 0) {
    return fail('登记份额或仓位与成交记录无法核对', 409);
  }
  const split = projectAccountPositionSplit(position, position.shares, position.current_position,
    replayAccountSplits(ledger.trades, [position]).get(code));
  if (split.split_status !== 'CONFIRMED') return fail('缺少有效的分仓比例或历史', 409);
  if (await db.updateById(COLLECTIONS.PORTFOLIO_POSITION, position._id, { ...split, updated_at: new Date() }) !== 1) {
    return fail('分仓记录更新失败', 409);
  }
  return ok({ initialized: true, code });
}

/** Persist the opening cash/flow pair before the first trade can change the ledger. */
async function prepareAccountCash() {
  const [snaps, ledger, positions] = await Promise.all([
    readAccountSnapshots(db),
    readAccountLedger(db),
    db.query(COLLECTIONS.PORTFOLIO_POSITION, {})
  ]);
  const checkpoint = accountCheckpoint(snaps, ledger, positions);
  if (!checkpoint) return null;
  if (checkpoint.recorded) return { ...checkpoint, positions };
  const cashFields = { cash_balance: checkpoint.cash, trade_cash_flow: checkpoint.flow };
  if (checkpoint.snapshot) {
    if (await db.updateById(COLLECTIONS.PORTFOLIO_SNAPSHOT, checkpoint.snapshot._id, cashFields) !== 1) {
      throw new Error('账户现金基准保存失败');
    }
  } else {
    const snapshotDate = beijingDateStr();
    await db.upsert(COLLECTIONS.PORTFOLIO_SNAPSHOT, {
      ...cashFields, snapshot_date: snapshotDate, total_asset: checkpoint.cash,
      holdings_mv: 0, total_pnl: 0, auto_pnl: 0, asset_source: 'live', updated_at: new Date()
    }, { snapshot_date: snapshotDate });
  }
  return { ...checkpoint, positions };
}

async function persistLiveSnapshot(book) {
  const snapshotDate = beijingDateStr();
  const existRows = await db.query(COLLECTIONS.PORTFOLIO_SNAPSHOT, { snapshot_date: snapshotDate }, { limit: 1 });
  const exist = existRows.length > 0 ? existRows[0] : null;
  let prev = exist;
  if (!prev) {
    const snaps = await db.query(COLLECTIONS.PORTFOLIO_SNAPSHOT, {}, {
      orderBy: [{ field: 'snapshot_date', direction: 'desc' }], limit: 1
    });
    prev = snaps.length ? snaps[0] : null;
  }
  const keep = (key) => (exist && exist[key] != null ? exist[key] : (prev && prev[key] != null ? prev[key] : null));
  const bookPct = await Promise.all([db.getEtfList(), db.query(COLLECTIONS.PORTFOLIO_POSITION, {})])
    .then(([etfs, positions]) => bookFromRegisteredPositions(etfs, positions))
    .catch(() => null);
  const pickBook = (key) => bookPct ? bookPct[key] : keep(key);
  await db.upsert(COLLECTIONS.PORTFOLIO_SNAPSHOT, {
    snapshot_date: snapshotDate,
    total_asset: book.totalAsset,
    cash_balance: book.cashYuan,
    trade_cash_flow: book.cashFlow,
    holdings_mv: book.holdingsMv,
    asset_source: 'live',
    total_pnl: book.pnl,
    auto_pnl: book.pnl,
    tech_position: pickBook('tech_position'),
    gold_position: pickBook('gold_position'),
    semi_position: pickBook('semi_position'),
    drug_position: pickBook('drug_position'),
    cash_ratio: pickBook('cash_ratio'),
    strategic_cash: keep('strategic_cash'),
    deployable_cash: keep('deployable_cash'),
    market_regime: keep('market_regime'),
    positions: (exist && exist.positions) || (prev && prev.positions) || [],
    updated_at: new Date()
  }, { snapshot_date: snapshotDate });
}

/** 用同一套估值和现金基准更新仓位。 */
async function autoSyncPosition(code, checkpoint, { previousCode, manualPosition } = {}) {
  if (!code) return { ok: false, error: '缺少代码' };
  const [ledger, positions] = await Promise.all([
    readAccountLedger(db), db.query(COLLECTIONS.PORTFOLIO_POSITION, {})
  ]);
  const savedPositions = new Map(positions.map((position) => [position.code, position]));
  const splits = replayAccountSplits(ledger.trades, positions);
  const refreshCodes = new Set([code, previousCode].filter(Boolean));
  const { mv, complete, pnl } = await valueAccountHoldings(db, ledger, positions.filter((p) => !refreshCodes.has(p.code)));
  const cashYuan = checkpointCash(checkpoint, ledger);
  const totalAsset = liveTotalAsset(complete ? mv.total : null, cashYuan);
  const canSync = totalAsset > 0;
  const touched = new Set([...Object.keys(mv.per), ...refreshCodes]);
  const row = mv.per[code] || { shares: 0, price: null, value: 0 };
  const manual = manualPosition != null && row.shares > 0;
  let synced = 0;
  for (const target of touched) {
    const targetRow = mv.per[target] || { shares: 0, value: 0 };
    const useManual = target === code && manual;
    const flat = targetRow.shares === 0;
    if (!ledger.complete || (!flat && !canSync && !useManual)) continue;
    const position = flat ? 0 : useManual ? manualPosition : positionPct(targetRow.value, totalAsset);
    const previous = savedPositions.get(target);
    const split = projectAccountPositionSplit(previous, targetRow.shares, position, splits.get(target));
    const avgCost = ledger.holdings[target]?.avgCost;
    await db.upsert(COLLECTIONS.PORTFOLIO_POSITION, {
      code: target,
      current_position: position,
      shares: targetRow.shares,
      avg_cost: !flat && Number.isFinite(avgCost) && avgCost > 0 ? avgCost : null,
      ...split,
      updated_at: new Date()
    }, { code: target });
    synced += 1;
  }
  if (!complete) {
    return { ok: false, manual, error: '持仓数据不全，暂无法自动估值和算仓' };
  }
  await persistLiveSnapshot({ totalAsset, cashYuan, holdingsMv: mv.total, cashFlow: ledger.cashFlow, pnl });
  if (!canSync && row.shares > 0) return { ok: false, manual, error: '总资产不足以计算仓位' };
  return {
    ok: true,
    manual,
    shares: row.shares,
    price: row.price,
    market_value: Math.round(row.value),
    position: row.shares === 0 ? 0 : manual ? manualPosition : positionPct(row.value, totalAsset),
    synced_count: synced,
    total_asset: totalAsset,
    cash_balance: cashYuan,
    holdings_mv: mv.total
  };
}

/* ---------- 数据管理 ---------- */

async function triggerFetch(payload) {
  const task = payload.task || 'fetchDailyData';
  // 任务名 → 云函数映射（日线/实时/新闻财报搜集/LLM 提取）
  const nameMap = {
    realtime: 'fetchRealtimeData',
    daily: 'fetchDailyData',
    fetchDailyData: 'fetchDailyData',
    news: 'fetchFundamentalNews',
    extract: 'extractFundamental'
  };
  const name = nameMap[task] || 'fetchDailyData';
  app.callFunction({ name, data: { force: true, task_name: task } }).catch(async (e) => {
    console.error(`[triggerFetch] ${name} failed`, e);
    try {
      await db.getCollection(COLLECTIONS.FETCH_LOG).add({
        source: 'admin_trigger', fetch_time: new Date(), status: 'fail',
        item_count: 0, error: String(e.message || e).slice(0, 200),
        task_name: `triggerFetch:${name}`, duration_ms: 0
      });
    } catch (logErr) { console.error('[triggerFetch] fetch_log failed', logErr); }
  });
  return ok({ task: name, triggered: true, message: '已触发。新闻搜集约 5～8 分钟，不要连点；等日志里 fundamental_news 变成 success/partial、并出现 etf_holdings 再提取' });
}

const coreNewsProviders = ['eastmoney_search', 'clinicaltrials', 'openfda'];
const latestFetch = { orderBy: [{ field: 'fetch_time', direction: 'desc' }], limit: 1 };

function fetchTimestamp(value) {
  const date = new Date(value?.$date ?? value ?? NaN);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

async function getCoreDailyFetchHealth() {
  const [round, authoritative] = await Promise.all([
    Promise.all(['PUBLISHED', 'BLOCKED'].map(publication_status =>
      db.query(COLLECTIONS.FETCH_LOG, { source: 'daily', publication_status }, latestFetch)
    )).then(results => ({
      latest: results.flat().sort((a, b) => (fetchTimestamp(b.fetch_time) || '').localeCompare(fetchTimestamp(a.fetch_time) || ''))[0],
      status: 'OK'
    })).catch(() => ({ status: 'UNAVAILABLE' })),
    readCorePublication()
  ]);
  const latest = round.latest;
  return {
    read_status: round.status,
    publication: authoritative?.publication ?? null,
    latest: latest ? {
      trade_date: latest.trade_date,
      fetch_time: fetchTimestamp(latest.fetch_time),
      task_name: latest.task_name,
      ready_count: latest.ready_count,
      expected_count: latest.expected_count,
      publication_status: latest.publication_status,
      missing_codes: latest.missing_codes,
      provider_failures: latest.provider_failures
    } : null
  };
}

async function getCoreIntelHealth() {
  const providers = await Promise.all(coreNewsProviders.map(async (name) => {
    const source = 'provider:' + name;
    const [latest, complete, partial] = await Promise.all([
      db.query(COLLECTIONS.FETCH_LOG, { source }, latestFetch),
      db.query(COLLECTIONS.FETCH_LOG, { source, status: 'success' }, latestFetch),
      db.query(COLLECTIONS.FETCH_LOG, { source, status: 'partial' }, latestFetch)
    ]);
    const lastComplete = fetchTimestamp(complete[0]?.fetch_time);
    const lastPartial = fetchTimestamp(partial[0]?.fetch_time);
    return {
      name, status: latest[0]?.status ?? null, observed_at: fetchTimestamp(latest[0]?.fetch_time),
      last_success_at: [lastComplete, lastPartial].filter(Boolean).sort().at(-1) ?? null,
      last_complete_at: lastComplete,
      last_partial_at: lastPartial,
      issue: latest[0]?.error || null,
      affected_codes: latest[0]?.provider_coverage?.affected_codes ?? null
    };
  }));
  const controls = await Promise.all(['fetchFundamentalNews', 'extractFundamental'].map(async (name) => {
    const scope = 'production/' + name;
    try {
      const rows = await db.query('writer_admission_journal_v1', { scope, kind: 'control' }, { limit: 2 });
      if (rows.length !== 1) return { name, status: 'UNAVAILABLE' };
      const value = JSON.parse(rows[0].payload_json);
      if (value.scope !== scope || !Array.isArray(value.receipts)) return { name, status: 'UNAVAILABLE' };
      const status = value.state === 'HOLD' || value.receipts.some((record) => record.status === 'UNKNOWN')
        ? 'RECONCILIATION_REQUIRED'
        : value.state === 'DRAINING' ? 'DRAINING'
          : value.state === 'ACTIVE' ? (value.active ? 'OCCUPIED' : 'READY') : 'UNAVAILABLE';
      return { name, status };
    } catch {
      return { name, status: 'UNAVAILABLE' };
    }
  }));
  return { providers, controls };
}

async function getFetchLog(from, to) {
  const rows = await db.query(COLLECTIONS.FETCH_LOG, {}, {
    orderBy: [{ field: 'fetch_time', direction: 'desc' }], limit: 200
  });
  const filtered = rows.filter((r) => {
    const t = r.fetch_time instanceof Date ? r.fetch_time.toISOString().slice(0, 10) : String(r.fetch_time || '').slice(0, 10);
    if (from && t < from) return false;
    if (to && t > to) return false;
    return true;
  });
  const [intelHealth, dailyHealth] = await Promise.all([
    getCoreIntelHealth().catch(() => null),
    getCoreDailyFetchHealth()
  ]);
  return { list: filtered, core_intel_health: intelHealth, core_daily_fetch_health: dailyHealth };
}

/* ---------- Gen-1 健康受控恢复（C-2：DEGRADED → OK） ---------- */

/**
 * C-2：DEGRADED → OK 的**受控人工恢复**。全程保持 fail-closed。
 *
 * 恢复必须**同时**满足：
 *   ① 请求显式携带 `manualReviewConfirmed === true`（缺省/非 true 一律拒绝，⛔ 无隐式确认）；
 *   ② 持久化 latch 当前确为 DEGRADED（ML_OFF 不在本轮授权范围）；
 *   ③ **重新校验**的当前运行时数据健康为 OK —— 两个独立持久化真值源都要过：
 *        · `gen1_health_state.runtime_data_health === 'OK'`（由 EOD 健康计算写入）
 *        · 最新 EOD 信号批次（ml_shadow_signal 同 date）**逐标的** `data_health_status === 'DATA_OK'`
 *   ④ 合成后的 incoming 健康（含 `economic_health`）非下行 —— 交由 canonical `computeLatchedState` 判定。
 *
 * ⛔ 绝不把调用方传入的 health / incomingHealth / runtime_data_health 当作可信健康状态：
 *    本模块只读持久化真值，请求体只允许 `manualReviewConfirmed` 与 `reviewedBy`。
 * ⛔ 不改 C3-R2（gen1-data-health.js）｜⛔ 不改 V3.6.4 强制面｜⛔ 不改 EOD 正常 health 写入路径。
 */

/** 恢复被拒的稳定原因码（机器可读，供审计与测试断言）。 */
const RECOVERY_REASON = Object.freeze({
  NOT_CONFIRMED: 'RECOVERY_NOT_CONFIRMED',
  LATCH_READ_ERROR: 'RECOVERY_LATCH_READ_ERROR',
  LATCH_NOT_INITIALIZED: 'RECOVERY_LATCH_NOT_INITIALIZED',
  ML_OFF_OUT_OF_SCOPE: 'RECOVERY_ML_OFF_OUT_OF_SCOPE',
  ALREADY_UP: 'RECOVERY_ALREADY_UP',
  RUNTIME_DATA_HEALTH_NOT_OK: 'RECOVERY_RUNTIME_DATA_HEALTH_NOT_OK',
  HEALTH_BATCH_NOT_OK: 'RECOVERY_HEALTH_BATCH_NOT_OK',
  HEALTH_BATCH_UNAVAILABLE: 'RECOVERY_HEALTH_BATCH_UNAVAILABLE',
  GATE_NOT_SATISFIED: 'RECOVERY_GATE_NOT_SATISFIED'
});

/** 运行时数据健康必须达到的字面值（runGen1ShadowEod 写入的 worstData 口径）。 */
const REQUIRED_RUNTIME_DATA_HEALTH = 'OK';
/** 信号批次逐标的健康必须达到的字面值（evaluateDataHealth 的 STATUS 口径）。 */
const REQUIRED_BATCH_DATA_HEALTH = 'DATA_OK';

function isDownHealth(h) {
  return DOWN_STATES.indexOf(h) >= 0;
}

/**
 * 重新校验**当前**运行时数据健康（⛔ 不读任何调用方传入值）。
 * 两个独立持久化真值源必须同时为 OK，否则 fail-closed（宁可拒绝，不得放行）。
 *
 * @param {object} latch 由 readHealthState 读出的持久化 latch
 * @returns {Promise<{ok:boolean, reason_code:(string|null), runtime_data_health:(string|null),
 *   health_batch_date:(string|null), health_batch_codes:string[], health_batch_statuses:string[],
 *   read_error:(string|null)}>}
 */
async function revalidateRuntimeDataHealth(latch) {
  const runtimeDataHealth = (latch && latch.runtime_data_health != null)
    ? String(latch.runtime_data_health) : null;

  let batchDate = null;
  let batchRows = [];
  let readError = null;
  try {
    const newest = await db.query(COLLECTIONS.ML_SHADOW_SIGNAL, {}, {
      orderBy: [{ field: 'date', direction: 'desc' }], limit: 1
    });
    batchDate = (newest && newest[0] && newest[0].date) ? String(newest[0].date).slice(0, 10) : null;
    if (batchDate) {
      batchRows = await db.query(COLLECTIONS.ML_SHADOW_SIGNAL, { date: batchDate }, {});
    }
  } catch (e) {
    readError = String((e && e.message) || e);
  }

  const rows = batchRows || [];
  const codes = rows.map((r) => String((r && r.code) || ''));
  const statuses = rows.map((r) => String((r && r.data_health_status) || 'MISSING'));
  const batchAllOk = rows.length > 0 && statuses.every((x) => x === REQUIRED_BATCH_DATA_HEALTH);

  let reason = null;
  if (readError) reason = RECOVERY_REASON.HEALTH_BATCH_UNAVAILABLE;
  else if (runtimeDataHealth !== REQUIRED_RUNTIME_DATA_HEALTH) reason = RECOVERY_REASON.RUNTIME_DATA_HEALTH_NOT_OK;
  else if (!batchAllOk) reason = RECOVERY_REASON.HEALTH_BATCH_NOT_OK;

  return {
    ok: reason === null,
    reason_code: reason,
    runtime_data_health: runtimeDataHealth,
    health_batch_date: batchDate,
    health_batch_codes: codes,
    health_batch_statuses: statuses,
    read_error: readError
  };
}

/** latch 的可审计视图（只取与本动作相关的字段，便于前后对照取证）。 */
function recoveryLatchView(state) {
  const s = state || {};
  return {
    latched_health: s.latched_health != null ? s.latched_health : null,
    current_health: s.current_health != null ? s.current_health : null,
    manual_review_required: s.manual_review_required === true,
    recovery_allowed: s.recovery_allowed === true,
    degraded_at: s.degraded_at || null,
    ml_off_at: s.ml_off_at || null,
    reviewed_at: s.reviewed_at || null,
    reviewed_by: s.reviewed_by || null,
    runtime_data_health: s.runtime_data_health != null ? s.runtime_data_health : null,
    economic_health: s.economic_health != null ? s.economic_health : null
  };
}

/**
 * POST /api/admin/gen1/health/review —— 受控人工恢复（C-2）。
 *
 * @param {object} payload 仅接受 { manualReviewConfirmed:boolean, reviewedBy?:string }
 */
async function reviewGen1Health(payload) {
  const p = payload || {};

  // ① 显式人工确认（fail-closed：缺省 / 非 true 一律拒绝）
  if (p.manualReviewConfirmed !== true) {
    return fail('恢复被拒绝：缺少显式人工复核确认（manualReviewConfirmed 必须为 true）'
      + `［${RECOVERY_REASON.NOT_CONFIRMED}］`, 400);
  }
  // reviewed_by 只是**自述标签**，不是认证身份（GOV-GAP-ACTOR：后台单一口令，无自然人身份）
  const reviewedBy = (typeof p.reviewedBy === 'string' && p.reviewedBy.trim())
    ? p.reviewedBy.trim().slice(0, 64) : 'admin';

  // ② 重新读取持久化 latch（⛔ 不信任调用方传入的健康值）
  const latch = await readHealthState(db, COLLECTIONS);
  if (latch.read_status === READ_STATUS.READ_ERROR) {
    return fail('恢复被拒绝：健康 latch 读取异常，fail-closed 不写入'
      + `［${RECOVERY_REASON.LATCH_READ_ERROR}］`, 409);
  }
  if (latch.read_status === READ_STATUS.NOT_INITIALIZED) {
    return fail('恢复被拒绝：健康 latch 尚未初始化'
      + `［${RECOVERY_REASON.LATCH_NOT_INITIALIZED}］`, 409);
  }

  // ③ 幂等：当前已非下行 → 不产生任何写入（⛔ 不制造非法状态变化）
  if (!isDownHealth(latch.latched_health)) {
    return ok({
      recovery_applied: false,
      idempotent: true,
      reason_code: RECOVERY_REASON.ALREADY_UP,
      latch_before: recoveryLatchView(latch),
      latch_after: recoveryLatchView(latch)
    });
  }
  // ML_OFF 不在 C-2 授权范围（本轮只实现 DEGRADED → OK）
  if (latch.latched_health !== HEALTH.DEGRADED) {
    return fail(`恢复被拒绝：当前 latch=${latch.latched_health}，不在 C-2 授权范围`
      + `［${RECOVERY_REASON.ML_OFF_OUT_OF_SCOPE}］`, 409);
  }

  // ④ 重新校验当前运行时数据健康（两个独立持久化真值源都必须 OK）
  const reval = await revalidateRuntimeDataHealth(latch);
  if (!reval.ok) {
    return fail(`恢复被拒绝：当前运行时数据健康未达 OK（${reval.reason_code}；`
      + `runtime_data_health=${reval.runtime_data_health}，batch=${reval.health_batch_date}）`, 409);
  }

  // ⑤ 交给 canonical 计算函数施加恢复（含 economic_health 合成；下行则自动拒绝）
  const incoming = computeHealthStatus({
    dataHealth: reval.runtime_data_health,
    economicHealth: latch.economic_health || 'PENDING'
  });
  const latched = computeLatchedState(latch, incoming, {
    manualReviewConfirmed: true,
    reviewedBy,
    now: new Date().toISOString(),
    runtimeDataHealth: reval.runtime_data_health
  });
  if (latched.recovery_applied !== true || isDownHealth(latched.state.latched_health)) {
    return fail(`恢复被拒绝：恢复条件未满足（${RECOVERY_REASON.GATE_NOT_SATISFIED}；incoming=${incoming}）`, 409);
  }

  // ⑥ 落库（writeHealthState 对 persist_allowed=false 会跳过写入 —— fail-closed 兜底）
  const saved = await writeHealthState(db, latched.state, COLLECTIONS);
  if (saved.persist_allowed === false) {
    return fail('恢复被拒绝：latch 落库被 fail-closed 跳过'
      + `［${RECOVERY_REASON.LATCH_READ_ERROR}］`, 409);
  }

  return ok({
    recovery_applied: true,
    idempotent: false,
    recovered_from: HEALTH.DEGRADED,
    recovered_to: saved.latched_health,
    reviewed_by: saved.reviewed_by,
    reviewed_at: saved.reviewed_at,
    runtime_data_health: reval.runtime_data_health,
    health_batch_date: reval.health_batch_date,
    health_batch_codes: reval.health_batch_codes,
    latch_before: {
      latched_health: HEALTH.DEGRADED,
      manual_review_required: true,
      recovery_allowed: false,
      reviewed_at: null
    },
    latch_after: recoveryLatchView(saved),
    gate_after: healthStateToGate(saved)
  });
}

/* ---------- 路由 ---------- */

exports.main = async (event = {}, context = {}) => {
  const method = (event.httpMethod || event.method || 'GET').toUpperCase();
  let path = event.path || event.url || '/';
  // 剥掉 HTTP 网关路径前缀（兼容 /apiGateway 或 /adminGateway 前缀透传）
  path = path.replace(/^\/(apiGateway|adminGateway)/, '') || '/';
  // S-003 修复（2026-08-22）：写接口仅允许 POST——防 GET 带 body 触发写操作/缓存污染（GLM 深审）。
  // 注意：仅列「纯写」路径；fundamental/config、param、trade 为同路径双方法（GET 读 + POST 写），
  // 不得列入（否则会挡住前端正常的 GET 读取——此前误伤后台多个页面）。
  // V3.1 A6：只列真实存在的纯写路径。禁止再写 fetch/trigger、portfolio/position、fundamental/state。
  const POST_ONLY = new Set([
    '/api/admin/changePassword', '/api/admin/logout',
    '/api/admin/fundamental/data', '/api/admin/risk',
    '/api/admin/portfolio/snapshot', '/api/admin/fetch', '/api/admin/intel/refresh',
    '/api/admin/gen1/health/review'
  ]);
  if (POST_ONLY.has(path) && method !== 'POST') {
    return fail(`接口 ${path} 仅支持 POST`, 405);
  }
  const query = event.queryStringParameters || event.query || {};
  const body = (() => {
    if (!event.body) return {};
    if (typeof event.body === 'string') { try { return JSON.parse(event.body); } catch (e) { return {}; } }
    return event.body;
  })();
  // S-004 修复（2026-08-22）：body 必须是普通对象——防数组/原始类型伪装成查询条件触发 NoSQL 注入面（GLM 深审）
  if (body !== null && (typeof body !== 'object' || Array.isArray(body))) {
    return fail('请求体格式错误：需为 JSON 对象', 400);
  }

  try {
    // POST /api/admin/login —— 登录无需鉴权
    if (path === '/api/admin/login') return login(body, event);

    // 其余 /api/admin/* 统一校验 token（含 changePassword / logout 及所有读写接口）
    if (path.startsWith('/api/admin/')) {
      const okToken = await verifyAdminToken(db, getAdminToken(event));
      if (!okToken) return fail('未登录或登录已过期', 401);
    }

    // POST /api/admin/changePassword
    if (path === '/api/admin/changePassword') return changePassword(body);
    // POST /api/admin/logout
    if (path === '/api/admin/logout') return logout();

    // GET/POST /api/admin/fundamental/config
    if (path === '/api/admin/fundamental/config') {
      return method === 'POST' ? saveFundamentalConfig(body) : ok(await getFundamentalConfig(query.code || body.code || ''));
    }
    // POST /api/admin/fundamental/data
    if (path === '/api/admin/fundamental/data') return addFundamentalData(body);
    // GET /api/admin/fundamental/series
    if (path === '/api/admin/fundamental/series') return ok(await getFundamentalSeries(query.code || body.code, query.indicator || body.indicator));
    if (path === '/api/admin/fundamental/holdings') return ok(await getEtfHoldings(query.code || body.code || ''));
    // POST /api/admin/risk
    if (path === '/api/admin/risk') return postRisk(body);
    // GET /api/admin/risk/list
    if (path === '/api/admin/risk/list') return ok(await getRiskList());
    // GET/POST /api/admin/param
    if (path === '/api/admin/param') {
      return method === 'POST' ? updateParam(body) : ok(await getParams());
    }
    // GET /api/admin/gen1/health
    if (path === '/api/admin/gen1/health') return ok(await getGen1Health());
    // POST /api/admin/gen1/health/review（C-2：DEGRADED → OK 受控人工恢复）
    if (path === '/api/admin/gen1/health/review') return reviewGen1Health(body);
    // GET /api/admin/gen2/shadow（只读 Selection Shadow 观察）
    if (path === '/api/admin/gen2/shadow') return ok(await getGen2SelectionShadow(query));
    // GET /api/admin/integrated-shadow（只读 Integrated Shadow 反事实观察，WP7）
    if (path === '/api/admin/integrated-shadow') return ok(await getIntegratedShadow(query));
    if (path === '/api/admin/portfolio/snapshot') return fail('账户金额已改为自动计算', 410);
    // GET/POST /api/admin/trade
    if (path === '/api/admin/trade') {
      return method === 'POST' ? tradeCRUD(body) : ok((await tradeCRUD({ action: 'list' })).data);
    }
    // POST /api/admin/fetch
    if (path === '/api/admin/fetch') return triggerFetch(body);
    // POST /api/admin/intel/refresh（原前台匿名接口迁入后台）
    if (path === '/api/admin/intel/refresh') return ok(await triggerIntelRefresh());
    // GET /api/admin/fetchlog
    if (path === '/api/admin/fetchlog') {
      if (query.from && !isDateStr(query.from)) return fail('from 须为 YYYY-MM-DD');
      if (query.to && !isDateStr(query.to)) return fail('to 须为 YYYY-MM-DD');
      return ok(await getFetchLog(query.from, query.to));
    }

    return fail(`未匹配路由: ${method} ${path}`, 404);
  } catch (e) {
    return safeErrorResponse(e, requestId(event), 500);
  }
};
