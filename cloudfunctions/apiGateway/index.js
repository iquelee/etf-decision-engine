/**
 * 云函数：apiGateway —— 前台只读聚合路由
 * GET /api/dashboard /api/etf/list /api/etf/:code /api/etf/:code/kline
 *     /api/etf/:code/decisions /api/portfolio /api/review
 *     /api/fundamentals /api/intel /api/macro /api/constants
 */

'use strict';

const { createHash, timingSafeEqual } = require('crypto');
const cloudbase = require('@cloudbase/node-sdk');
const db = require('./common/utils/db');
const { COLLECTIONS, W_STATE_LABELS, D_STATE_LABELS, H_STATE_LABELS, V_STATE_LABELS, F_STATE_LABELS, C_STATE_LABELS, ACTION_LABELS, RISK_FLAG_LABELS, SECTORS, ETF_NAMES, ENGINE_VERSION, MARKET_REGIME_LABELS } = require('./common/constants');
const { readAccountLedger, readAccountSnapshots, readAccountOverview } = require('./common/utils/portfolio-account');
const { inspectAccountPosition, bookFromRegisteredPositions } = require('./common/account-position');
const { getAdminToken, verifyAdminToken } = require('./common/utils/admin-auth');
const { calendarExpiryStatus, loadRepoCalendar, resolveExpectedTradeDate } = require('./common/utils/cn-trading-calendar');
const { actualHeldPosition } = require('./common/utils/review-position');
const { computeReviewStats } = require('./common/utils/review-stats');
const { computeCooldownDays } = require('./common/utils/cooldown');
const fund = require('./common/utils/fundamental');
const { buildPortfolioMlShadow, buildEtfMlShadow, slimCardMlShadow } = require('./common/utils/ml-shadow');
// PR-UI-01：三层契约 ViewModel（production / gen1 counterfactual / system_runtime）
const {
  buildSystemRuntime, buildEtfUiViewModel, buildReviewGen1, buildLegacyNotice, engineFromDecision
} = require('./common/utils/gen1-ui-view-model');
// V3.6.5 Reader Migration：统一 Authoritative Read Resolver
//   语义：endpoint → resolver → active_run_pointer → active run_id → 只读该 run_id 的数据
//   ⛔ 不得用 orderBy(...desc).limit(1) 猜"当前权威结果"（见 v365-active-read 的 FORBIDDEN_READ_PATTERNS）
const publishStore = require('./common/utils/v365-publish-store');
const activeRead = require('./common/utils/v365-active-read');
const { readProductionHistory, validateRun } = require('./common/utils/production-history');
const { buildReleaseIdentity } = require('./common/utils/release-identity');
const { V365_COLLECTIONS: RUN_COLLECTIONS } = require('./common/utils/v365-contracts');
let apiBuildSource = null;
try { apiBuildSource = require('./RELEASE_SOURCE.json'); } catch (e) { /* older/source-only packages have no build identity */ }

async function withReleaseIdentity(dataset, runtime) {
  const manifest = dataset.run_status;
  let history = null;
  if (manifest && manifest.run_id) {
    try {
      const rows=await db.query(RUN_COLLECTIONS.RUN_HISTORY, {run_id:manifest.run_id},{limit:1});
      history=rows[0] || null;
    } catch (e) { /* expose missing identity as null; never infer it from another run */ }
  }
  const identity=buildReleaseIdentity({runtime,manifest,history,decision:dataset.decisions && dataset.decisions[0],apiSource:apiBuildSource});
  return {...dataset,version_identity:identity,
    run_status:manifest ? {...manifest,engine_version:identity.release_version} : null};
}

const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });

/* ------------------------------------------------------------------ *
 * V3.6.5 authoritative 读取入口（唯一；⛔ endpoint 不得自行拼装）
 * ------------------------------------------------------------------ */

let _authStore = null;
/** 懒建发布存储适配器（只读用途；读 pointer + candidate 集合） */
function authoritativeStore() {
  if (!_authStore) {
    try {
      _authStore = publishStore.createCloudbaseStore({ db });
    } catch (e) {
      _authStore = null;
    }
  }
  return _authStore;
}

/**
 * 解析 authoritative 数据集（**一次请求只调一次** ⇒ 单请求 run pinning）。
 * store 不可用时返回 fail-closed 结果（⛔ 绝不回退 latest）。
 */
async function resolveAuthoritative(codes) {
  const store = authoritativeStore();
  if (!store) {
    return activeRead.readAuthoritativeDataset({
      // 空 store：所有读取均视为不可用 ⇒ fail-closed
      getPointer: async () => null,
      listCandidates: async () => [],
      getCandidate: async () => null,
      getManifest: async () => null
    }, { expected_codes: codes });
  }
  return withReleaseIdentity(await activeRead.readAuthoritativeDataset(store, { expected_codes: codes }));
}

/** 读一个 code 的 authoritative decision（薄封装，内部仍只读一次 pointer） */
async function resolveAuthoritativeDecision(code) {
  return activeRead.readActiveDecision(authoritativeStore() || {
    getPointer: async () => null,
    listCandidates: async () => [],
    getCandidate: async () => null,
    getManifest: async () => null
  }, { code, expected_codes: [code] });
}

/**
 * 兼容投影：把「run 产物」与「用户维护的可变资产字段」合成一个 **legacy-shape** 快照对象。
 *
 * ⚠️ 两轴来源不同，必须分别取：
 *   - run 轴（`run_candidate_portfolio`）：snapshot_date / market_regime / strategic_cash /
 *     deployable_cash / semi_position / 诊断字段 / intended_* …
 *   - 可变轴（legacy `portfolio_snapshot` 最新）：total_asset / cash_balance / total_pnl /
 *     asset_source / auto_pnl / holdings_mv —— 账户快照，独立于决策发布
 * ⛔ 不是"大一统 snapshot"；两条轴的时间语义不同（见 provenance）。
 */
const MUTABLE_ASSET_FIELDS = Object.freeze([
  'total_asset', 'cash_balance', 'total_pnl', 'asset_source', 'auto_pnl', 'holdings_mv'
]);

function projectCompatSnapshot(runPortfolio, mutableLatest) {
  if (!runPortfolio && !mutableLatest) return null;
  const out = {};
  // 1) 先铺可变轴（仅限用户维护字段）
  if (mutableLatest) {
    MUTABLE_ASSET_FIELDS.forEach((f) => {
      if (mutableLatest[f] !== undefined) out[f] = mutableLatest[f];
    });
  }
  // 2) run 轴覆盖（run 产物优先；可变字段不在覆盖集内，故不会被冲掉）
  if (runPortfolio) {
    Object.keys(runPortfolio).forEach((k) => {
      if (MUTABLE_ASSET_FIELDS.indexOf(k) >= 0) return;   // 可变字段跳过
      if (k === 'run_id' || k === 'candidate_key' || k === 'written_at') return;
      out[k] = runPortfolio[k];
    });
  }
  return out;
}

const SELL_ACTIONS = new Set(['TACTICAL_REDUCE', 'STRATEGIC_REDUCE', 'EXIT']);

function currentExecution(decision, position, shares, splitRevision) {
  if (!decision?.final_action) return null;
  const { final_action, suggested_position, position_gap, risk_flag, risk_override } = decision;
  const current = position.current_position;
  if (current === 0 && shares === 0 && SELL_ACTIONS.has(final_action)) {
    return { action: 'WAIT', suggested_position: 0, position_gap: 0, reason: 'ALREADY_FLAT' };
  }
  if (current == null) return { reason: 'POSITION_UNCONFIRMED' };
  // Both strategy paths store the signed execution adjustment rounded to one decimal.
  if (Number.isFinite(suggested_position) && Number.isFinite(position_gap)
    && Math.abs(current - (suggested_position - position_gap)) > 0.050001) {
    return { reason: 'POSITION_CHANGED' };
  }
  if ((final_action === 'STRATEGIC_REDUCE' || final_action === 'TACTICAL_REDUCE')
    && Number.isFinite(shares) && shares > 0 && current > 0
    && suggested_position === current && position_gap === 0
    && risk_flag !== 'RED' && risk_override !== true) {
    return { action: 'HOLD', suggested_position: current, position_gap: 0, reason: 'NO_POSITION_ADJUSTMENT' };
  }
  if (SELL_ACTIONS.has(final_action)) {
    if (position.split_status === 'UNCONFIRMED') return { reason: 'POSITION_SPLIT_UNCONFIRMED' };
    if (splitRevision > 0 && decision.account_split_revision !== splitRevision) {
      return { reason: 'POSITION_SPLIT_CHANGED' };
    }
  }
  return null;
}

/** 可变轴 provenance（§8） */
async function mutableStateProvenance(positions) {
  const rows = positions || [];
  let latest = null;
  rows.forEach((r) => {
    const t = r && r.updated_at != null ? String(r.updated_at) : null;
    if (t && (latest == null || t > latest)) latest = t;
  });
  return activeRead.buildMutableStateProvenance({
    rows,
    position_source: 'portfolio_position(current mutable state, admin/trade-maintained)'
  });
}

/**
 * 轻量 pointer provenance（供只读单文档的端点用，例如 `getConstants`）。
 * 只读 pointer，不读 run 数据 ⇒ 开销最小；⛔ 仍走同一 selector，不得用 latest 猜。
 */
async function resolvePointerProvenance(runtime) {
  const store = authoritativeStore();
  if (!store) {
    return activeRead.buildAuthoritativeProvenance({
      status: activeRead.AUTH_READ_STATUS.AUTHORITATIVE_READ_UNAVAILABLE,
      available: false, reason: activeRead.AUTH_READ_REASON.READ_ERROR
    });
  }
  try {
    const ptr = await activeRead.resolveActivePointer(store);
    if (!ptr.resolved) {
      return activeRead.buildAuthoritativeProvenance({
        status: activeRead.AUTH_READ_STATUS.AUTHORITATIVE_READ_UNAVAILABLE,
        available: false, reason: activeRead.AUTH_READ_REASON.NO_ACTIVE_POINTER
      });
    }
    const manifests=await db.query(RUN_COLLECTIONS.RUN_MANIFEST,{run_id:ptr.run_id},{limit:1});
    const ds=await withReleaseIdentity({run_status:manifests[0] || null,decisions:[]},runtime);
    const authority=activeRead.buildAuthoritativeProvenance({
      status: activeRead.AUTH_READ_STATUS.OK, available: true, reason: null,
      active_run_id: ptr.run_id, active_revision: ptr.revision,
      expected_trade_date: ptr.expected_trade_date, run_status: ds.run_status
    });
    return {...authority,version_identity:ds.version_identity};
  } catch (e) {
    return activeRead.buildAuthoritativeProvenance({
      status: activeRead.AUTH_READ_STATUS.AUTHORITATIVE_READ_UNAVAILABLE,
      available: false, reason: activeRead.AUTH_READ_REASON.READ_ERROR
    });
  }
}

async function getLatestMlShadowSignal(code) {
  try {
    const rows = await db.query(COLLECTIONS.ML_SHADOW_SIGNAL, { code }, {
      orderBy: [{ field: 'date', direction: 'desc' }],
      limit: 1
    });
    return rows && rows[0] ? rows[0] : null;
  } catch (e) {
    return null;
  }
}

/** 读取某标的最新 Shadow 信号行（EOD 推送；无则 null） */

/** 北京今天（YYYY-MM-DD）：前台展示「当前状态」用，避免用决策快照里的历史冷静期 */
function beijingTodayStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 用当前 trade_log 实时重算冷静期，覆盖决策快照里的历史值（冷静期是当前状态，不是历史快照） */
async function attachLiveCooldown(decision) {
  if (!decision || !decision.code) return decision;
  try {
    const cd = await computeCooldownDays(db, decision.code, beijingTodayStr(), {}, '无');
    return { ...decision, cooldown_days: cd };
  } catch (e) {
    return decision;
  }
}

/** 统一响应 */
function ok(data) { return { code: 0, data, message: 'ok' }; }
function fail(message, code = 1) { return { code, data: null, message }; }

/** 展示用动作名：强制按 final_action 映射中文，避免库里残留英文 BUILD */
function resolveActionLabel(finalAction, fallbackLabel) {
  return ACTION_LABELS[finalAction] || fallbackLabel || finalAction || null;
}

/** 决策文档出站前统一改写 action_label（详情/历史接口直接返回决策文档） */
function withChineseActionLabel(decision) {
  if (!decision) return decision;
  return {
    ...decision,
    action_label: resolveActionLabel(decision.final_action, decision.action_label)
  };
}

/**
 * 等待/暂停的主卡点文案（P2 可解释性）。
 * 从 add_eligibility 分项提取未通过项，按「主因 + 次因」生成，替代单一 stage_summary。
 * @param {object} decision decision_result 文档
 * @returns {string|null} 如「周线趋势未过；横盘结构未过」或 null（非等待状态）
 */
function formalMarketOverview(portfolio) {
  if (!portfolio) return null;
  const market = portfolio.decision_market_regime;
  return {
    snapshot_date: portfolio.snapshot_date ?? null,
    market_regime: Object.hasOwn(MARKET_REGIME_LABELS, market) ? market : null,
    snapshot_market_regime: portfolio.market_regime ?? null
  };
}

function publishedDecisionReason(decision) {
  const reason = decision?.decision_reason;
  if (typeof reason?.text !== 'string' || typeof reason.code !== 'string') return null;
  const format = value => Number(value.toFixed(2));
  if (reason.code === 'ADD_GAP_BELOW_THRESHOLD'
      && Number.isFinite(reason.gap_pp) && Number.isFinite(reason.threshold_pp)) {
    return { ...reason, text: `目标差距 ${format(reason.gap_pp)} 个百分点，常规加仓门槛 ${format(reason.threshold_pp)} 个百分点` };
  }
  return reason;
}

/** 三问 + 账户总览 + 5 ETF 状态卡 */
/** 运行状态单一真相（runtime_status 单文档）；读不到返回 null，调用方按 fail-open 展示兜底 */
/**
 * 读运行时真相（runtime_status 单文档）。
 *
 * 读不到 / 查询失败 → 返回 null，**不是**「安全状态」而是「UNKNOWN」：
 * 下游契约（gen1-ui-view-model）会把 null 表达成三态里的 null（UNKNOWN），
 * 并给出 runtime_status_available=false / production.status=UNKNOWN，
 * 绝不用 false 冒充「确认安全」。
 */
async function getRuntimeStatus() {
  try {
    const rows = await db.query(COLLECTIONS.RUNTIME_STATUS, { key: 'runtime-status' }, { limit: 1 });
    return rows && rows[0] ? rows[0] : null;
  } catch (e) {
    return null;
  }
}

async function getDashboard() {
  const etfs = await db.getEtfList();
  const positions = await db.query(COLLECTIONS.PORTFOLIO_POSITION, {});
  // 引擎模式（2026-08-26 进攻引擎接入）：param_config 的 opportunity_factors 是否为 O3 系数
  let engine_mode = 'defense';
  let v3_mode = 'off';
  let paramBag = {};
  try {
    const { params } = await db.getParamConfig();
    paramBag = params || {};
    const of = params && params.opportunity_factors;
    if (of && typeof of === 'object' && of.A && Array.isArray(of.A) && of.A[0] === 1) engine_mode = 'offense';
    const trendOn = params && params.trend_stage_enabled === true;
    const v361Shadow = params && params.v3_6_1_enabled === true && params.v3_6_1_shadow === true;
    const shadowOn = v361Shadow || (!params || params.v3_shadow_enabled !== false);
    if (trendOn) v3_mode = 'cutover';
    else if (v361Shadow) v3_mode = 'v361_shadow';
    else if (shadowOn) v3_mode = 'shadow';
  } catch (e) { /* 读不到不阻断 */ }
  // 组合级 Shadow 状态（顶栏）；标的级信号挂在 cards[].ml_shadow
  const ml_shadow = buildPortfolioMlShadow(paramBag);

  // ================= V3.6.5 Reader Migration：双轴读取 =================
  // ① Authoritative 轴（不可变 run 产物）：decision + run portfolio —— selector = active_run_pointer.run_id
  const auth = await resolveAuthoritative(etfs.map((e) => e.code));
  // ② Mutable 轴：先取成交再取现金基准，避免首次记录基准时混用新成交和旧快照。
  const ledger = await readAccountLedger(db).catch(() => null);
  const mutableSnapshots = await readAccountSnapshots(db).catch(() => null);
  const mutableLatest = mutableSnapshots?.[0] || null;
  // 兼容投影：run 轴供决策字段、可变轴供资产字段（⛔ 两者不是同一时间轴）
  const portSnapshot = projectCompatSnapshot(auth.available ? auth.portfolio : null, mutableLatest);

  // PR-UI-01：三层契约的运行时真相（authority/health 只来自 runtime_status —— 单文档按 key 取，不可能读到 candidate）
  const runtime = await getRuntimeStatus();
  const decisionsMap = {};
  const mlSignalMap = {};
  await Promise.all(etfs.map(async (etf) => {
    const [sig] = await Promise.all([
      getLatestMlShadowSignal(etf.code)
    ]);
    // ★ authoritative decision 只来自 active run（⛔ 不再 db.getLatestDecision 取最新）
    decisionsMap[etf.code] = auth.available ? (auth.decision_map[etf.code] || null) : null;
    mlSignalMap[etf.code] = sig;
  }));

  const cards = [];
  for (const etf of etfs) {
    const decision = decisionsMap[etf.code];
    const actualPos = positions.find((p) => p.code === etf.code);
    const pos = actualPos || {
      current_position: 0, target_position: etf.target_position || 0, max_position: etf.max_position || 30
    };
    const accountPosition = inspectAccountPosition(actualPos);
    const stage = decision && decision.stage_summary
      ? decision.stage_summary
      : (decision ? `${decision.w_state}·${decision.d_state}·${decision.h_state}` : null);
    const reason = publishedDecisionReason(decision);
    const execution = currentExecution(decision, accountPosition, actualPos?.shares, actualPos?.split_revision);
    const cardMl = slimCardMlShadow(
      buildEtfMlShadow(paramBag, decision, mlSignalMap[etf.code])
    );
    // PR-UI-01：新契约 —— production（V3.6.1 唯一决策）与 gen1（反事实 canary）分层下发。
    // 前端新 UI 只消费这两个块；ml_shadow 保留一轮兼容但不再承载权限语义。
    const uiVm = buildEtfUiViewModel({
      code: etf.code,
      name: etf.name,
      sector: etf.sector,
      decision,
      position: pos,
      signal: mlSignalMap[etf.code],
      runtime,
      actionLabel: decision ? resolveActionLabel(decision.final_action, decision.action_label) : null
    });
    cards.push({
      code: etf.code,
      name: etf.name,
      sector: etf.sector,
      production: uiVm.production,
      current_execution: execution,
      gen1: uiVm.gen1,
      stage,
      decision_reason: reason,
      wait_reason: !execution && ['WAIT', 'HOLD'].includes(decision?.final_action) ? reason?.text ?? null : null,
      action: decision ? decision.final_action : null,
      action_label: decision
        ? resolveActionLabel(decision.final_action, decision.action_label)
        : null,
      opportunity_score: decision ? decision.opportunity_score : null,
      opportunity_grade: decision ? decision.opportunity_grade : null,
      risk_flag: decision ? decision.risk_flag : null,
      risk_override: decision ? decision.risk_override === true : false,
      current_position: accountPosition.current_position,
      target_position: decision ? decision.target_position : (pos.target_position || 0),
      target_min: decision ? decision.target_min : (pos.target_min != null ? pos.target_min : null),
      target_std: decision ? decision.target_std : (pos.target_std != null ? pos.target_std : (pos.target_position || 0)),
      target_max: decision ? decision.target_max : (pos.target_max != null ? pos.target_max : (pos.max_position || 0)),
      max_position: decision ? decision.max_position : (pos.max_position || 0),
      final_target: decision ? decision.final_target : null,
      position_gap: decision ? decision.position_gap : null,
      over_alloc_status: decision ? decision.over_alloc_status : null,
      core_position: decision ? decision.core_position : (pos.core_position != null ? pos.core_position : null),
      trade_position: decision ? decision.trade_position : (pos.trade_position != null ? pos.trade_position : null),
      suggest_position: decision ? decision.suggested_position : null,
      data_time: decision ? decision.decision_date : null,
      explain_chain: decision ? decision.explain_chain : null,
      shadow_targets: decision && decision.shadow_targets ? decision.shadow_targets : null,
      trend_stage: decision ? (decision.trend_stage_primary || decision.trend_stage) : null,
      trend_stage_overlay: decision ? decision.trend_stage_overlay : null,
      binding_constraint: decision ? decision.binding_constraint : null,
      engine_version: decision ? decision.engine_version : null,
      shadow_engine_version: decision ? decision.shadow_engine_version : null,
      target_delta: decision && decision.target_delta != null ? decision.target_delta
        : (decision && decision.shadow_targets && decision.shadow_targets.target_delta != null
          ? decision.shadow_targets.target_delta : null),
      aggressive_divergence: decision ? decision.aggressive_divergence === true : false,
      w_state: decision ? decision.w_state : null,
      main_rally_utilization: decision && decision.main_rally_utilization != null
        ? decision.main_rally_utilization : null,
      v3_allowed_max: decision && decision.shadow_targets && decision.shadow_targets.v3_raw != null
        ? decision.shadow_targets.v3_raw
        : (decision && decision.risk_adjusted_target != null ? decision.risk_adjusted_target : null),
      momentum_acceleration: decision ? decision.momentum_acceleration === true : false,
      v3_shadow_gap: decision && decision.shadow_targets && decision.final_target != null && decision.shadow_targets.v3_raw != null
        ? Math.round((decision.shadow_targets.v3_raw - decision.final_target) * 10) / 10
        : null,
      ml_shadow: cardMl
    });
  }

  // 三问：市场状态 / 最值得关注 / 最需防守
  // 动作码统一：decision.final_action 为英文 code（ADD/BUILD/HOLD/TACTICAL_REDUCE/STRATEGIC_REDUCE/EXIT/WAIT），展示走 action_label
  const offensiveActions = ['ADD', 'BUILD'];
  const formalMarket = formalMarketOverview(portSnapshot);
  const marketStatus = MARKET_REGIME_LABELS[formalMarket?.market_regime] ?? null;

  let mostWorth = null;
  let bestScore = -1;
  cards.forEach((c) => {
    if (!c.current_execution && offensiveActions.includes(c.action)) {
      if (c.opportunity_score != null && c.opportunity_score > bestScore) {
        bestScore = c.opportunity_score;
        mostWorth = c;
      }
    }
  });

  let mostDefend = null;
  cards.forEach((c) => {
    if (c.current_position > 0 && !c.current_execution && (c.risk_override || SELL_ACTIONS.has(c.action))) {
      if (!mostDefend) mostDefend = c;
    }
  });

  // 账户总览补字段
  let overallRisk = '正常';
  if (cards.some((c) => c.risk_override || c.risk_flag === 'RED')) overallRisk = '高风险';
  else if (cards.some((c) => c.risk_flag === 'YELLOW')) overallRisk = '注意';

  const book = bookFromRegisteredPositions(etfs, positions);
  const { total_asset, cash_balance, ...account } = await readAccountOverview(db, mutableSnapshots, positions, ledger);

  return {
    engine_mode,
    v3_mode,
    // PR-UI-01：系统级三层契约（production ACTIVE / gen1 CANARY / gen2 SHADOW）
    system_runtime: buildSystemRuntime(runtime),
    ml_shadow,
    // PR-UI-01 review-fix：legacy 块显式声明 deprecated —— 权限/阶段判定禁止使用下列字段
    legacy: buildLegacyNotice(),
    three_questions: {
      market_status: marketStatus,
      most_worth: mostWorth ? { code: mostWorth.code, name: mostWorth.name } : null,
      most_defend: mostDefend ? { code: mostDefend.code, name: mostDefend.name } : null
    },
    overview: {
      total_asset,
      cash_balance,
      ...account,
      tech_position: book.tech_position,
      gold_position: book.gold_position,
      cash_ratio: book.cash_ratio,
      ...(formalMarket ? {
        snapshot_date: formalMarket.snapshot_date,
        market_regime: formalMarket.market_regime,
        snapshot_market_regime: formalMarket.snapshot_market_regime
      } : {}),
      etf_total: book.etf_total,
      innovation_position: book.drug_position,
      overall_risk: overallRisk
    },
    cards,
    calendar_health: calendarHealth(),
    // ================= V3.6.5 Reader Migration：双轴 provenance（additive）=================
    // ⛔ 不改变任何既有业务字段语义；两轴分别标注，不得合成一句。
    authority: activeRead.buildAuthoritativeProvenance(auth),
    version_identity: auth.version_identity || null,
    mutable_axis: await mutableStateProvenance(positions)
  };
}

/** ETF 列表 */
async function getEtfList() {
  const etfs = await db.getEtfList();
  const positions = await db.query(COLLECTIONS.PORTFOLIO_POSITION, {});
  // ===== V3.6.5 Reader Migration =====
  // ① authoritative 轴：decision 只来自 active run（一次 pointer 读取 + run pinning）
  const auth = await resolveAuthoritative(etfs.map((e) => e.code));
  // ② 输入数据（indicator_snapshot）：非决策产物，沿用原语义
  const snapshotsArr = await Promise.all(etfs.map((etf) => db.getLatestSnapshot(etf.code)));
  const list = [];
  etfs.forEach((etf, i) => {
    const decision = auth.available ? (auth.decision_map[etf.code] || null) : null;
    const snapshot = snapshotsArr[i];
    const pos = positions.find((p) => p.code === etf.code);
    const accountPosition = inspectAccountPosition(pos);
    // 防守级：放量下跌/周线反转=高；放量滞涨/周线破坏=中；否则低
    let defense = null;
    if (snapshot) {
      if (snapshot.high_volume_decline || snapshot.w_state === 'W5') defense = '高';
      else if (snapshot.high_volume_stagnation || snapshot.w_state === 'W4') defense = '中';
      else defense = '低';
    }
    list.push({
      code: etf.code,
      name: etf.name,
      sector: etf.sector,
      stage: decision && decision.stage_summary
        ? decision.stage_summary
        : (decision ? `${decision.w_state}·${decision.h_state}` : null),
      action: decision ? decision.final_action : null,
      action_label: decision
        ? resolveActionLabel(decision.final_action, decision.action_label)
        : null,
      opportunity_score: decision ? decision.opportunity_score : null,
      opportunity_grade: decision ? decision.opportunity_grade : null,
      defense,
      current_position: accountPosition.current_position,
      target_position: pos ? pos.target_position || 0 : etf.target_position || 0,
      target_min: pos ? (pos.target_min != null ? pos.target_min : null) : null,
      target_std: pos ? (pos.target_std != null ? pos.target_std : (pos.target_position || 0)) : null,
      target_max: pos ? (pos.target_max != null ? pos.target_max : (pos.max_position || 0)) : null,
      final_target: decision ? decision.final_target : null,
      suggested_position: decision ? decision.suggested_position : null,
      decision_reason: publishedDecisionReason(decision),
      current_execution: currentExecution(decision, accountPosition, pos?.shares, pos?.split_revision),
      data_time: decision ? decision.decision_date : null
    });
  });
  const actionRank = { 'TACTICAL_REDUCE': 0, 'STRATEGIC_REDUCE': 1, 'EXIT': 2, 'ADD': 3, 'BUILD': 4, 'HOLD': 5, 'WAIT': 6 };
  list.sort((a, b) => {
    const ra = actionRank[a.current_execution ? a.current_execution.action : a.action] ?? 6;
    const rb = actionRank[b.current_execution ? b.current_execution.action : b.action] ?? 6;
    return ra - rb;
  });
  return {
    list,
    // V3.6.5 Reader Migration：additive 双轴 provenance
    authority: activeRead.buildAuthoritativeProvenance(auth),
    version_identity: auth.version_identity || null,
    mutable_axis: await mutableStateProvenance(positions)
  };
}

/** ETF 详情 */
async function getEtfDetail(code) {
  // ===== V3.6.5 Reader Migration =====
  // ① authoritative 轴：decision 来自 active run（一次 pointer 读取 + pinning）
  // ② 输入/可变轴：indicator_snapshot / fundamental / position 沿用原语义
  const [etf, snapshot, authOne, fundamental, riskEvents, pos] = await Promise.all([
    db.getEtf(code),
    db.getLatestSnapshot(code),
    resolveAuthoritativeDecision(code),
    db.getLatestFundamentalState(code),
    db.getActiveRiskEvents(code),
    db.getPosition(code)
  ]);
  const decision = authOne.available ? authOne.decision : null;
  if (!etf) return null;
  const accountPosition = inspectAccountPosition(pos);
  const {
    core_shares: _coreShares, trade_shares: _tradeShares, split_opening_ratio: _openingRatio, ...publicPosition
  } = pos || { target_position: etf.target_position || 0, max_position: etf.max_position || 30 };

  // 基本面雷达明细：模板指标 + 每个指标最新 series
  const fundamentalConfigAll = await db.query(COLLECTIONS.FUNDAMENTAL_CONFIG, { code }, {
    orderBy: [{ field: 'indicator', direction: 'asc' }]
  });
  const fundamentalConfig = fundamentalConfigAll.filter((c) => (Number(c.weight) || 0) > 0);
  const seriesRows = await Promise.all(fundamentalConfig.map((cfg) =>
    db.query(COLLECTIONS.FUNDAMENTAL_SERIES, { code, indicator: cfg.indicator }, {
      orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 40 // v365-reader-allow:input-data (基本面序列，非决策产物)
    })
  ));
  const fundamentalSeries = {};
  fundamentalConfig.forEach((cfg, i) => {
    const row = fund.pickLatestSeries(seriesRows[i], cfg);
    fundamentalSeries[cfg.indicator] = row ? {
      value: row.value, direction: row.direction, data_date: row.data_date,
      unit: row.unit || cfg.unit || '', note: row.note || '',
      citations: row.citations || [], source: row.source || ''
    } : null;
  });
  let holdingRows = [];
  try {
    holdingRows = await db.query(COLLECTIONS.ETF_HOLDINGS, { code }, { limit: 40 });
  } catch (e) { holdingRows = []; }
  let reportDate = '';
  holdingRows.forEach((r) => { if (!reportDate || r.report_date > reportDate) reportDate = r.report_date; });
  const holdings = holdingRows.filter((r) => r.report_date === reportDate).sort((a, b) => a.rank - b.rank).slice(0, 10);

  let paramBag = {};
  try {
    const { params } = await db.getParamConfig();
    paramBag = params || {};
  } catch (e) { /* ignore */ }
  const signal = await getLatestMlShadowSignal(code);
  const liveDecision = withChineseActionLabel(await attachLiveCooldown(decision));
  const ml_shadow = buildEtfMlShadow(paramBag, liveDecision, signal);
  // PR-UI-01：新契约 —— production / gen1 分层 + system_runtime（Vue 不再从 ml_shadow 组合权限语义）
  const runtime = await getRuntimeStatus();
  const uiVm = buildEtfUiViewModel({
    code,
    name: etf.name,
    sector: etf.sector,
    decision: liveDecision,
    position: pos,
    signal,
    runtime,
    actionLabel: liveDecision ? liveDecision.action_label : null
  });

  return {
    basic: etf,
    snapshot,
    // 冷静期实时化：决策快照里的 cooldown_days 是生成时的历史值，展示用「北京今天」重算的当前剩余
    decision: liveDecision ? { ...liveDecision, decision_reason: publishedDecisionReason(liveDecision) } : null,
    current_execution: currentExecution(liveDecision, accountPosition, pos?.shares, pos?.split_revision),
    ml_shadow,
    // PR-UI-01 review-fix：legacy 块显式声明 deprecated（权限/阶段判定只看上面三块）
    legacy: buildLegacyNotice(),
    production: uiVm.production,
    gen1: uiVm.gen1,
    system_runtime: buildSystemRuntime(runtime),
    fundamental,
    risk_events: riskEvents,
    position: {
      ...publicPosition,
      ...accountPosition,
      avg_cost: pos?.shares === 0 ? null : pos?.avg_cost ?? null
    },
    fundamental_config: fundamentalConfig,
    fundamental_series: fundamentalSeries,
    holdings,
    holdings_date: reportDate || null,
    // V3.6.5 Reader Migration：additive 双轴 provenance（⛔ 不改上面任何字段语义）
    authority: activeRead.buildAuthoritativeProvenance({
      status: authOne.status, available: authOne.available, reason: authOne.reason,
      active_run_id: authOne.active_run_id, active_revision: authOne.active_revision,
      expected_trade_date: authOne.expected_trade_date, run_status: null
    }),
    mutable_axis: await mutableStateProvenance(pos ? [pos] : [])
  };
}

/** K 线 */
async function getKline(code, period) {
  // Select the latest bounded window in storage, then restore chart order.
  // Ascending LIMIT selects the oldest bars once history exceeds the limit.
  if (period === 'weekly') {
    const rows = await db.query(COLLECTIONS.ETF_WEEKLY, { code }, {
      orderBy: [{ field: 'week_end_date', direction: 'desc' }], limit: 260
    });
    return rows.reverse().map((r) => ({
      date: r.week_end_date, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume
    }));
  }
  const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
    orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 320
  });
  return rows
    .filter((r) => r.close != null)
    .reverse()
    .map((r) => ({
      date: r.trade_date, open: r.open, high: r.high, low: r.low, close: r.close,
      volume: r.volume, amount: r.amount, premium_rate: r.premium_rate
    }));
}

/** 历史信号（与 getReview 同一套日期命令，避免只 from 或只 to 时内存过滤漏网） */
async function getDecisions(code, from, to, includeProvenance) {
  const result = await readProductionHistory(db,{code,from,to,limit:(from || to) ? 500 : 60});
  const rows = result.decisions.map(withChineseActionLabel);
  // Keep the legacy array contract. New clients request coverage metadata,
  // including failures and empty ranges; every returned row also carries its axis.
  return includeProvenance ? {rows,history:result.history} : rows;
}

/** 组合仓位 */
async function getPortfolio() {
  const etfs = await db.getEtfList();
  const positions = await db.query(COLLECTIONS.PORTFOLIO_POSITION, {});
  // ===== V3.6.5 Reader Migration：双轴 =====
  // ① authoritative 轴：run 产出的组合快照（market_regime / strategic_cash / deployable_cash / semi_position …）
  const auth = await resolveAuthoritative(etfs.map((e) => e.code));
  // ② mutable 轴：现金基准 + 成交和行情估值
  const ledger = await readAccountLedger(db).catch(() => null);
  const mutableSnapshots = await readAccountSnapshots(db).catch(() => null);
  const snapshot = projectCompatSnapshot(auth.available ? auth.portfolio : null, mutableSnapshots?.[0] || null);

  const book = bookFromRegisteredPositions(etfs, positions);
  const rows = positions.map((p) => {
    const etf = etfs.find((e) => e.code === p.code);
    const actual = inspectAccountPosition(p);
    const current = actual.current_position;
    const max = p.target_max ?? p.max_position ?? 0;
    const target = p.target_std ?? p.target_position ?? 0;
    return {
      code: p.code,
      name: etf ? etf.name : p.code,
      sector: etf?.sector || '',
      current_position: actual.current_position,
      core_position: actual.core_position,
      trade_position: actual.trade_position,
      split_status: actual.split_status,
      target_position: p.target_position || 0,
      max_position: p.max_position || 0,
      target_min: p.target_min != null ? p.target_min : null,
      target_std: p.target_std != null ? p.target_std : (p.target_position || 0),
      target_max: p.target_max != null ? p.target_max : (p.max_position || 0),
      max_strategic_position: p.max_strategic_position != null ? p.max_strategic_position : (p.max_position || 0),
      core_ratio_grade: p.core_ratio_grade || null,
      add_space: current == null ? null : Math.max(0, target - current),
      over_max: current == null ? null : current > max
    };
  });

  // 科技赛道上限从 param_config 读（缺省 65）
  const { params } = await db.getParamConfig();
  const techSectorMax = params.tech_sector_max != null ? params.tech_sector_max : 65;
  const { total_asset, cash_balance, ...account } = await readAccountOverview(db, mutableSnapshots, positions, ledger);

  return {
    summary: {
      total_asset,
      cash_balance,
      ...account,
      tech_position: book.tech_position,
      semi_position: book.semi_position,
      gold_position: book.gold_position,
      drug_position: book.drug_position,
      cash_ratio: book.cash_ratio,
      etf_total: book.etf_total,
      tech_total: book.tech_position,
      semi_total: book.semi_position,
      innovation_position: book.drug_position,
      tech_sector_max: techSectorMax,
      strategic_cash: snapshot?.strategic_cash ?? null,
      deployable_cash: snapshot?.deployable_cash ?? null,
      market_regime: formalMarketOverview(snapshot)?.market_regime ?? null
    },
    rows,
    tech_sector_max: techSectorMax,
    // V3.6.5 Reader Migration：additive 双轴 provenance
    authority: activeRead.buildAuthoritativeProvenance(auth),
    version_identity: auth.version_identity || null,
    mutable_axis: await mutableStateProvenance(positions)
  };
}

/** 历史复盘 */
async function getReview(from, to) {
  // S-001 修复（2026-08-22）：加 where 范围过滤 + limit，防公网全表扫描刷慢整库（GLM 深审）
  const _ = db.getCommand();
  const tradeWhere = {};
  if (from && to) {
    tradeWhere.trade_date = _.and(_.gte(from), _.lte(to));
  } else if (from) {
    tradeWhere.trade_date = _.gte(from);
  } else if (to) {
    tradeWhere.trade_date = _.lte(to);
  }
  const historical = await readProductionHistory(db,{from,to,limit:500});
  const decisions = historical.decisions;
  const trades = await db.query(COLLECTIONS.TRADE_LOG, tradeWhere, {
    orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 500
  });
  // 持仓要能看到筛选日前的快照/成交，不能跟复盘日期带绑死
  const [snapshots, heldTrades] = await Promise.all([
    db.query(COLLECTIONS.PORTFOLIO_SNAPSHOT, {}, {
      orderBy: [{ field: 'snapshot_date', direction: 'desc' }], limit: 200 // v365-reader-allow:mutable-axis (actual holding evidence; run portfolio targets must never substitute for actual holdings)
    }),
    (from || to)
      ? db.query(COLLECTIONS.TRADE_LOG, {}, {
        orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 500
      })
      : Promise.resolve(trades)
  ]);

  const review = computeReviewStats(decisions, heldTrades);

  // PR-UI-01 review-fix（P1-3 审计口径）：复盘里每条历史决策的 production.engine
  // 必须等于**该条 decision_result 自己的** engine_version，而不是「当前」生产引擎
  // —— 否则引擎升级到 v4 后回看今天的历史决策会显示 v4，破坏审计。
  // 当前生产引擎只在 system_runtime.production.engine 表达。

  const target = d => (d.final_target != null ? d.final_target : d.target_position);
  // PR-UI-01 review-fix：Review 行改为「production 块 + gen1 块」分层，
  // 使复盘页可直接渲染「生产决策 | Gen-1 反事实 | 实际操作」，不必再从旧字段拼装；
  // 旧平铺字段（final_action/final_target/suggested_position/engine）保留一轮兼容。
  const decisionsSafe = decisions.map((d) => {
    const held = actualHeldPosition(d.code, d.decision_date, snapshots, heldTrades);
    const eng = engineFromDecision(d);
    return {
      decision_date: d.decision_date, code: d.code, final_action: d.final_action,
      action_label: resolveActionLabel(d.final_action, d.action_label), opportunity_score: d.opportunity_score,
      opportunity_grade: d.opportunity_grade,
      final_target: target(d),
      target_position: target(d),
      suggested_position: d.suggested_position,
      position_gap: Number.isFinite(d.position_gap) ? d.position_gap : null,
      current_position: held,
      engine: eng.engine,
      run_id: d.run_id || null,
      history_provenance: d.history_provenance,
      // 生产（该条决策真实的产生者）唯一决策口径
      production: {
        engine: eng.engine,
        engine_source: eng.engine_source,
        action: d.final_action,
        action_label: resolveActionLabel(d.final_action, d.action_label),
        target: target(d),
        suggested: d.suggested_position,
        current_position: held
      },
      // Gen-1 反事实（独立于最终建议；不得作为 Review 的建议来源）
      gen1: buildReviewGen1(d)
    };
  });

  // 安全：登录复盘只展示登记动作与仓位，成交份额和金额由后台成交页展示。
  const tradesSafe = (heldTrades || []).map((t) => {
    const d = (decisions || []).find((x) => x.code === t.code && x.decision_date <= t.trade_date);
    return {
      trade_date: t.trade_date,
      code: t.code,
      action: t.action,
      position_after: t.position_after != null ? t.position_after : null,
      system_action: d ? d.final_action : null
    };
  }).sort((a, b) => String(b.trade_date).localeCompare(String(a.trade_date)));

  return {
    decisions: decisionsSafe,
    history: historical.history,
    deviations: review.deviations,
    stats: historical.history.status === 'OK' ? review.stats : null,
    stats_status: historical.history.status === 'OK' ? 'AVAILABLE' : 'INCOMPLETE_HISTORY',
    trades: tradesSafe
  };
}

/** 宏观数据（按指标分组的序列，供信息流宏观卡片展示） */
async function getMacro() {
  const rows = await db.query(COLLECTIONS.MACRO, {}, {
    orderBy: [{ field: 'report_date', direction: 'desc' }]
  });
  const byIndicator = {};
  rows.forEach((r) => {
    if (!byIndicator[r.indicator]) {
      byIndicator[r.indicator] = {
        indicator: r.indicator, name: r.name, unit: r.unit, note: r.note, series: []
      };
    }
    byIndicator[r.indicator].series.push({
      report_date: r.report_date, period_label: r.period_label, value: r.value
    });
  });
  return { indicators: Object.values(byIndicator) };
}

// 前台匿名 intel refresh 接口已迁移至后台管理端（POST /api/admin/intel/refresh，走鉴权 + intel-refresh.js 3 分钟冷却）

/** 信息流聚合：财报 + 新闻/快讯 + 传导信号 + 宏观，按时间倒序，含对决策的影响描述 */
async function getIntel(limit = 60) {
  const items = [];

  // 1. SEC 财报（20 家美股）
  const financials = await db.query(COLLECTIONS.GLOBAL_FINANCIAL, {}, { limit: 60 });
  for (const f of financials) {
    const cu = f.currency === 'EUR' ? '亿欧元' : (f.currency === 'TWD' ? '亿新台币' : '亿美元');
    const yoy = f.revenue_yoy != null ? (f.revenue_yoy > 0 ? '+' : '') + f.revenue_yoy + '%' : '—';
    items.push({
      type: 'financial', type_label: '财报',
      title: `${f.name}(${f.code}) ${f.form || ''} ${f.fp || ''} 财报`,
      time: (f.filed || f.period_end || '').slice(0, 10),
      detail: `营收 ${f.revenue != null ? (f.revenue / 1e8).toFixed(2) + cu : '—'}｜同比 ${yoy}｜毛利率 ${f.gross_margin != null ? f.gross_margin + '%' : '—'}`,
      impact: `${f.factor}：营收同比 ${yoy}，${f.revenue_yoy > 0 ? '对相关 ETF 基本面构成利好传导' : '景气偏弱'}${etfRelatedText(f.related) ? '（关联 ' + etfRelatedText(Array.isArray(f.related) ? f.related : [f.related]) + '）' : ''}`,
      related: Array.isArray(f.related) ? f.related : (f.related ? [f.related] : []),
      tone: f.revenue_yoy != null && f.revenue_yoy > 0 ? 'up' : 'down'
    });
  }

  // 2. 新闻 + 东财快讯
  const news = await db.query(COLLECTIONS.NEWS_FEED, {}, {
    orderBy: [{ field: 'publish_time', direction: 'desc' }], limit: 100
  });
  // 时间转北京时间字符串；容错脏数据（超大时间戳=微秒级误写、非法值）→ 回退空串，避免排序错乱
  const bjTime = (d) => {
    let dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) return String(d || '').slice(0, 19);
    // 防御：时间超出合理范围（早于 2000-01-01 或晚于当前+1年）→ 视为脏数据
    const ts = dt.getTime();
    if (ts < 946684800000 || ts > Date.now() + 366 * 24 * 3600 * 1000) {
      return '';
    }
    return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  };
  for (const n of news) {
    const isFast = n.source === 'eastmoney_fastnews';
    const srcLabel = n.source === 'clinicaltrials' ? '临床登记'
      : (n.source === 'openfda' ? 'FDA'
        : (n.source === 'eastmoney_search' ? '东财搜索'
          : (isFast ? '快讯' : '新闻')));
    const dirTxt = n.direction === 'positive' ? '利好' : (n.direction === 'negative' ? '利空' : '中性');
    items.push({
      type: isFast ? 'fastnews' : 'news', type_label: srcLabel,
      title: n.title,
      time: bjTime(n.publish_time),
      detail: n.summary || n.sec_name || '',
      impact: `${dirTxt}${n.code && n.code !== 'ALL' ? '（关联 ' + etfDisplayName(n.code) + '）' : ''}`,
      related: n.code && n.code !== 'ALL' ? [n.code] : [],
      tone: n.direction === 'positive' ? 'up' : (n.direction === 'negative' ? 'down' : 'neutral')
    });
  }

  // 3. 传导信号（LLM 从财报/新闻/海外走势提取）
  const signals = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES, {}, { limit: 300 });
  const conduction = signals.filter((s) => ['sec', 'global', 'deepseek', 'llm_week'].indexOf(s.source) >= 0);
  for (const s of conduction) {
    const dirTxt = s.direction === 'up' ? '利好↑' : (s.direction === 'down' ? '利空↓' : (s.value >= 4 ? '较强' : (s.value === 3 ? '中性' : '偏弱')));
    items.push({
      type: 'signal', type_label: '传导信号',
      title: `${etfDisplayName(s.code)} · ${s.indicator}`,
      time: s.data_date,
      detail: s.note || '',
      impact: `${dirTxt}｜来源 ${s.source}｜置信 ${s.confidence != null ? s.confidence : '—'}`,
      related: [s.code],
      tone: s.direction === 'up' ? 'up' : (s.direction === 'down' ? 'down' : 'neutral')
    });
  }

  // 4. 宏观数据
  const macros = await db.query(COLLECTIONS.MACRO, {}, { limit: 20 });
  for (const m of macros) {
    items.push({
      type: 'macro', type_label: '宏观',
      title: `${m.name}（${m.period_label || m.report_date}）`,
      time: m.report_date + '-01',
      detail: `值 ${m.value}${m.unit || ''}`,
      impact: m.note || '',
      related: [],
      tone: 'neutral'
    });
  }

  // P3.10：去重安全网——同一 title + related(ETF) 只保留最新一条，防止历史重复数据透出
  const dedupMap = {};
  for (const it of items) {
    const relKey = (it.related || []).sort().join(',');
    const key = `${it.title}|||${relKey}`;
    if (!dedupMap[key]) {
      dedupMap[key] = it;
    }
  }
  const deduped = Object.values(dedupMap);

  // 按时间倒序
  deduped.sort((a, b) => (a.time < b.time ? 1 : (a.time > b.time ? -1 : 0)));
  const sliced = deduped.slice(0, limit);
  return { items: sliced, total: deduped.length };
}

function toDateStr(v) {
  if (!v) return '';
  if (v instanceof Date) {
    const t = v.getTime();
    if (Number.isNaN(t)) return '';
    return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
  const s = String(v);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function etfDisplayName(code) {
  if (!code || code === 'ALL') return '';
  return ETF_NAMES[code] || code;
}

function etfRelatedText(codes) {
  const names = (codes || []).map(etfDisplayName).filter(Boolean);
  return names.length ? names.join('、') : '';
}

function sourceLabel(src) {
  const map = {
    deepseek: 'AI',
    llm_week: 'AI周评',
    sec: '财报传导',
    sec_hard: 'SEC硬数据',
    hk_income: '港股财报',
    manual_veto: '人工否决',
    chinaflashmarket: '闪存现货',
    fred: 'FRED',
    tencent: '腾讯',
    't-goldream': '黄金持仓',
    eastmoney: '东财',
    global: '海外'
  };
  return map[src] || src || '';
}

/**
 * 五只 ETF 基本面总览：F 状态 + 雷达格子 + AI 逐条判定。
 * 给前台「基本面」页一次拉齐，避免连打 5 次 etfDetail。
 */
async function getFundamentals() {
  const etfs = await db.getEtfList();
  const n = etfs.length;
  const packed = await Promise.all([
    db.query(COLLECTIONS.FUNDAMENTAL_STATE, {}, { limit: 40 }).catch(() => []),
    db.query(COLLECTIONS.FUNDAMENTAL_CONFIG, {}, { limit: 80 }).catch(() => []),
    ...etfs.map((e) => db.query(COLLECTIONS.FUNDAMENTAL_SERIES, { code: e.code }, {
      orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 80
    }).catch(() => [])),
    ...etfs.map((e) => db.query(COLLECTIONS.FUNDAMENTAL_EVIDENCE, { code: e.code }, { limit: 20 }).catch(() => []))
  ]);
  const states = packed[0] || [];
  const configs = packed[1] || [];
  const seriesPack = packed.slice(2, 2 + n);
  const evidencePack = packed.slice(2 + n);

  const stateByCode = {};
  (states || []).forEach((s) => {
    if (!s || !s.code) return;
    const prev = stateByCode[s.code];
    if (!prev) { stateByCode[s.code] = s; return; }
    const prevT = prev.updated_at ? new Date(prev.updated_at).getTime() : 0;
    const nextT = s.updated_at ? new Date(s.updated_at).getTime() : 0;
    if (nextT >= prevT) stateByCode[s.code] = s;
  });

  const list = etfs.map((etf, i) => {
    const state = stateByCode[etf.code] || null;
    const detail = (state && state.detail) || {};
    const cfgs = (configs || []).filter((c) => c.code === etf.code && (Number(c.weight) || 0) > 0);
    const seriesRows = seriesPack[i] || [];
    const indicators = cfgs.map((cfg) => {
      const rows = seriesRows.filter((r) => r.indicator === cfg.indicator);
      const row = fund.pickLatestSeries(rows, cfg);
      return {
        indicator: cfg.indicator,
        name: cfg.name || cfg.indicator,
        weight: cfg.weight,
        layer: cfg.layer || 'hard_data',
        metric_type: cfg.metric_type || 'quantitative',
        unit: (row && row.unit) || cfg.unit || '',
        value: row ? row.value : null,
        direction: row ? row.direction : null,
        data_date: row ? row.data_date : null,
        note: row ? (row.note || '') : '',
        citations: row ? (row.citations || []) : [],
        source: row ? (row.source || '') : '',
        source_label: sourceLabel(row ? row.source : '')
      };
    });

    const ev = (evidencePack[i] || [])
      .sort((a, b) => {
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
        if (tb !== ta) return tb - ta;
        return String(b.week_date || '').localeCompare(String(a.week_date || ''));
      })
      .slice(0, 12)
      .map((e) => ({
        indicator: e.indicator,
        title: e.title || '',
        stock_code: e.stock_code || '',
        stock_name: e.stock_name || '',
        grade: e.grade,
        confidence: e.confidence,
        source: e.source || '',
        source_label: sourceLabel(e.source),
        reason: e.reason || '',
        week_date: e.week_date || '',
        created_at: toDateStr(e.created_at)
      }));

    return {
      code: etf.code,
      name: etf.name,
      sector: etf.sector,
      f_state: state ? state.f_state : null,
      f_score: state ? state.f_score : null,
      updated_at: state ? toDateStr(state.updated_at) : '',
      detail: {
        final_signal: detail.final_signal,
        total_layer_weight: detail.total_layer_weight,
        positive: detail.positive,
        negative: detail.negative,
        layer_breakdown: detail.layer_breakdown || {}
      },
      indicators,
      ai_judgments: ev
    };
  });

  return { list };
}

/** 常量同步接口（D5）：后端单一事实源，供前端启动时拉取，消除前后端常量双写 */
async function getConstants(accountAllowed = false) {
  // 运行状态唯一真相：读 runDecisionEngine 落库的 runtime_status，不再凭硬编码 ENGINE_VERSION / VERSION.txt / shadow log
  let runtime = null;
  try {
    const rows = await db.query(COLLECTIONS.RUNTIME_STATUS, { key: 'runtime-status' }, { limit: 1 });
    runtime = rows[0] || null;
  } catch (e) { /* runtime_status 未建时兜底 */ }
  const authority=await resolvePointerProvenance(runtime);
  return {
    w_state_labels: W_STATE_LABELS,
    d_state_labels: D_STATE_LABELS,
    h_state_labels: H_STATE_LABELS,
    v_state_labels: V_STATE_LABELS,
    f_state_labels: F_STATE_LABELS,
    c_state_labels: C_STATE_LABELS,
    action_labels: ACTION_LABELS,
    risk_flag_labels: RISK_FLAG_LABELS,
    sectors: SECTORS,
    etf_names: ETF_NAMES,
    engine_version: (runtime && runtime.production_engine) || ENGINE_VERSION,
    runtime_status: accountAllowed ? runtime : project(runtime, [
      'production_engine', 'shadow_engine', 'decision_engine', 'stage_engine', 'trend_stage_enabled',
      'v3_6_1_enabled', 'v3_6_1_shadow', 'v3_shadow_enabled', 'last_run_at', 'release_version'
    ]),
    // V3.6.5 Reader Migration：additive provenance。
    // ⚠️ `runtime_status` 是按 key 取的单文档 ⇒ **不可能**读到 candidate/partial；
    //    此处只是把「当前 authoritative run 是谁」显式回显，供前端/审计对齐。
    authority,
    version_identity: authority.version_identity || null
  };
}

function calendarHealth(now = new Date()) {
  const calendar = loadRepoCalendar();
  const gate = resolveExpectedTradeDate(now, calendar);
  return { ...calendarExpiryStatus(now, calendar), calendar_version: gate.calendar_version,
    expected_trade_date: gate.expected_trade_date, blocked_reason: gate.fail_closed_code };
}

// Anonymous responses are allowlisted. A new candidate or ledger field does not
// become public when a writer adds it to an existing database row.
function project(row, fields) {
  return row == null ? null : Object.fromEntries(fields.filter((field) => Object.hasOwn(row, field))
    .map((field) => [field, row[field]]));
}

const publicBasicFields = ['code', 'name', 'sector', 'status', 'is_qdii'];
const publicSnapshotFields = [
  'code', 'calc_date', 'ma5', 'ma10', 'ma20', 'ma60', 'ma120', 'ma250', 'atr20',
  'vol20', 'sideway_days', 'sideway_range', 'ma20_slope', 'trend_context', 'consolidation_score',
  'breakout', 'breakout_nd', 'volume_ratio', 'volume_slope', 'w_state', 'd_state', 'h_state', 'v_state',
  'stage_summary', 'high_volume_stagnation', 'high_volume_decline', 'price_position',
  'premium_rate', 'change_5d', 'bias_20d', 'data_complete'
];

async function getPublicDashboard() {
  const etfs = await db.getEtfList();
  const dataset = await resolveAuthoritative(etfs.map(etf => etf.code));
  return {
    account_access: 'LOGIN_REQUIRED',
    overview: dataset.available ? formalMarketOverview(dataset.portfolio) : null,
    cards: etfs.map(etf => project(etf, publicBasicFields)),
    calendar_health: calendarHealth(),
    authority: activeRead.buildAuthoritativeProvenance(dataset),
    version_identity: dataset.version_identity || null
  };
}

async function getPublicEtfDetail(code) {
  const [basic, snapshot, fundamental] = await Promise.all([
    db.getEtf(code), db.getLatestSnapshot(code), db.getLatestFundamentalState(code)
  ]);
  return basic ? {
    account_access: 'LOGIN_REQUIRED',
    basic: project(basic, publicBasicFields),
    snapshot: project(snapshot, publicSnapshotFields),
    fundamental: project(fundamental, ['code', 'f_state', 'f_score', 'updated_at'])
  } : null;
}

function privateResponse(payload, statusCode = 200) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store', Vary: 'X-Admin-Token, Authorization' },
    isBase64Encoded: false,
    body: JSON.stringify(payload)
  };
}

function verifyBoardToken(event) {
  const digest = process.env.ETF_BOARD_TOKEN_SHA256;
  if (!/^[a-f0-9]{64}$/i.test(digest ?? '')) return false;

  const headers = Object.entries(event.headers || {})
    .filter(([name]) => name.toLowerCase() === 'authorization');
  const header = headers.length === 1 ? headers[0][1] : null;
  const match = typeof header === 'string' && /^Bearer (etf_board_[a-f0-9]{64})$/i.exec(header);
  if (!match) return false;

  const presented = createHash('sha256').update(match[1]).digest();
  return timingSafeEqual(presented, Buffer.from(digest, 'hex'));
}

async function boardRequest(event, method) {
  if (method !== 'GET') {
    const response = privateResponse(fail('看板接口仅支持 GET', 405), 405);
    response.headers.Allow = 'GET';
    return response;
  }
  if (!verifyBoardToken(event)) {
    const response = privateResponse(fail('看板凭据无效', 401), 401);
    response.headers['WWW-Authenticate'] = 'Bearer realm="ETF board"';
    return response;
  }

  const unavailable = () => privateResponse(fail('正式决策暂不可用', 503), 503);
  const dataset = await resolveAuthoritative();
  const { run_status: manifest, expected_trade_date: tradeDate, active_revision: revision } = dataset;
  const codes = manifest?.expected_codes;
  if (!dataset.available || !Number.isSafeInteger(revision) || revision <= 0 ||
      typeof tradeDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tradeDate) ||
      !validateRun(dataset, manifest, dataset.decisions, dataset.portfolio) ||
      codes.some(code => typeof code !== 'string' || !/^\d{6}$/.test(code))) return unavailable();

  const byCode = new Map(dataset.decisions.map(row => [row.code, row]));
  if (codes.some(code => {
    const row = byCode.get(code);
    return !row || typeof row.final_action !== 'string' || !Object.hasOwn(ACTION_LABELS, row.final_action) ||
      !Number.isFinite(row.final_target) || row.final_target < 0 || row.final_target > 100;
  })) return unavailable();

  const etfs = await Promise.all(codes.map(code => db.getEtf(code)));
  const { strategy_version, release_version } = dataset.version_identity || {};
  return privateResponse(ok({
    trade_date: tradeDate,
    revision,
    strategy_version: typeof strategy_version === 'string' ? strategy_version : null,
    release_version: typeof release_version === 'string' ? release_version : null,
    market_regime: formalMarketOverview(dataset.portfolio).market_regime,
    decisions: codes.map((code, index) => {
      const row = byCode.get(code);
      const name = etfs[index]?.name;
      return {
        code,
        name: typeof name === 'string' && name ? name : ETF_NAMES[code] || code,
        final_action: row.final_action,
        action_label: ACTION_LABELS[row.final_action],
        final_target_pct: row.final_target
      };
    })
  }));
}

async function accountRequest(path, method, event, query) {
  const deny = (message, status) => privateResponse(fail(message, status), status);
  if (method !== 'GET') return deny('账户读取仅支持 GET', 405);
  if (!await verifyAdminToken(db, getAdminToken(event))) return deny('未登录或登录已过期', 401);
  if (path === '/api/review') return privateResponse(ok(await getReview(query.from, query.to)));
  if (path === '/api/portfolio' || path === '/api/account/portfolio') return privateResponse(ok(await getPortfolio()));
  if (path === '/api/account/dashboard') return privateResponse(ok(await getDashboard()));
  if (path === '/api/account/constants') return privateResponse(ok(await getConstants(true)));
  if (path === '/api/account/etf/list') return privateResponse(ok(await getEtfList()));
  const history = path.match(/^\/api\/account\/etf\/([^/]+)\/decisions$/);
  if (history) {
    return privateResponse(ok(await getDecisions(history[1], query.from, query.to, query.include_provenance === '1')));
  }
  const detail = path.match(/^\/api\/account\/etf\/([^/]+)$/);
  if (detail) {
    const data = await getEtfDetail(detail[1]);
    return data ? privateResponse(ok(data)) : deny('ETF 不存在', 404);
  }
  return deny('账户接口不存在', 404);
}

/** 路由分发 */
exports.main = async (event = {}, context = {}) => {
  const method = (event.httpMethod || event.method || 'GET').toUpperCase();
  let path = event.path || event.url || '/';
  // 剥掉 HTTP 网关路径前缀（兼容 /apiGateway 或 /adminGateway 前缀透传）
  path = path.replace(/^\/(apiGateway|adminGateway)/, '') || '/';
  const query = event.queryStringParameters || event.query || {};
  const privateRead = path.startsWith('/api/account/') || path === '/api/review' || path === '/api/portfolio'
    || /^\/api\/etf\/[^/]+\/decisions$/.test(path);
  const boardRead = path === '/api/board/v1/decisions';
  try {
    if (boardRead) return await boardRequest(event, method);
    if (privateRead) {
      const accountPath = path.endsWith('/decisions') && path.startsWith('/api/etf/')
        ? path.replace('/api/etf/', '/api/account/etf/') : path;
      return await accountRequest(accountPath, method, event, query);
    }

    // GET /api/dashboard
    if (path === '/api/dashboard') return ok(await getPublicDashboard());

    // GET /api/etf/list
    if (path === '/api/etf/list') return ok({ account_access: 'LOGIN_REQUIRED',
      list: (await db.getEtfList()).map(etf => project(etf, publicBasicFields)) });

    // GET /api/etf/:code/kline
    const klineMatch = path.match(/^\/api\/etf\/([^/]+)\/kline$/);
    if (klineMatch) return ok(await getKline(klineMatch[1], query.period || 'daily'));

    // GET /api/etf/:code
    const detailMatch = path.match(/^\/api\/etf\/([^/]+)$/);
    if (detailMatch) {
      const detail = await getPublicEtfDetail(detailMatch[1]);
      return detail ? ok(detail) : fail('ETF 不存在', 404);
    }

    // 原 POST /api/intel/refresh 匿名接口已迁移至后台管理端（/api/admin/intel/refresh）

    // GET /api/fundamentals（五 ETF 基本面总览）
    if (path === '/api/fundamentals') return ok(await getFundamentals());

    // GET /api/intel（信息流聚合）
    if (path === '/api/intel') return ok(await getIntel(Number(query.limit) || 60));

    // GET /api/macro（宏观数据序列）
    if (path === '/api/macro') return ok(await getMacro());

    // GET /api/constants（常量同步，前后端单一事实源）
    if (path === '/api/constants') return ok(await getConstants());

    return fail(`未匹配路由: ${method} ${path}`, 404);
  } catch (e) {
    if (boardRead) return privateResponse(fail('正式决策暂不可用', 503), 503);
    if (privateRead) return privateResponse(fail('账户数据读取失败', 500), 500);
    return fail(String(e.message || e), 500);
  }
};
