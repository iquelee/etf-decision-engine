/**
 * 云函数：runDecisionEngine —— 决策引擎（评分 + 仓位引擎 + 硬规则 → 落库）
 * 触发：链式（materializeIndicators 完成后）+ 定时兜底 + 后台手动
 * 流程：读 indicator_snapshot/risk_events/fundamental_state/portfolio_position/trade_log
 *       → 慢变量核心仓解析 + 冷静期 → decision.runDecision
 *       → 写 decision_result + fundamental_state + portfolio_snapshot + portfolio_position
 */

'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const fs = require('fs');
const path = require('path');
const db = require('./common/utils/db');
const decision = require('./common/utils/decision');
const decisionV3 = require('./common/utils/decision-v3.js')();
const { extractPositionState, readPublishedPositionState } = require('./common/utils/run-position-state');
const { deriveMarketEnvironmentForPortfolio } = require('./common/utils/market-env-v3.js');
const {
  diagnoseRegimeDivergence,
  diagnoseIndexStateGate
} = require('./common/utils/market-env-diagnostics.js');
const {
  mergeShadowOutputs, buildV3Portfolio, appendSlowBreakHistory,
  applyV361ParamBundle, resolveShadowEngineVersion
} = require('./common/utils/v3-shadow.js');
const { effectiveTechCap } = require('./common/utils/correlation.js');
// V3.6.1 R1：只读诊断模块（纯函数，不参与任何决策分支）
const { computeCashDiagnostics } = require('./common/utils/portfolio-cash.js');
const { diagnoseV3PortfolioMode } = require('./common/utils/portfolio-mode.js');
// V3.6.1 R1（缺陷 #2）：SlowBreak 链必须用**唯一** Swing 实现（返回 4 字段，含 lowerLow）。
// ⛔ `trend-stage.js` 里那份只返回 2 字段的副本是冻结工件（Gen-1 pipeline lock，role=trend_stage_implementation），
//    不得改动；`decision-v3.js` 中同名变量是死代码（未上锁但受 V361 lock，同样不动）。
//    因此生产 SlowBreak 链改从 swing-structure 取数。
const { swingHighLow } = require('./common/utils/swing-structure.js');
// V3.6.1 R1（缺陷 #1）：同一 trade_date 幂等（受锁文件不改，改走调用侧重放）
const {
  planRunInput: planTrendStageRunInput,
  finalizeState: finalizeTrendStageState
} = require('./common/utils/trade-date-idempotence.js');
const { buildShadowDailyEntry, summarizeEntry } = require('./common/utils/shadow-v3-log.js');
const indicators = require('./common/utils/indicators');
// >>> v365-orch-zone: lifecycle_writer
const { readCoreDailySeries, dailyBarValues, dailySha, replayRecordId } = require('./common/utils/core-daily-input');
// <<< v365-orch-zone: lifecycle_writer
const { replayAverageCost } = require('./common/utils/pnl');
// >>> v365-orch-zone: account_state
const { inspectAccountPosition } = require('./common/account-position');
// <<< v365-orch-zone: account_state
const { snapshotHoldingsMv, resolveCashYuan, liveTotalAsset } = require('./common/utils/live-asset');
const { indicatorSignal, layerOf, syncFundamentalConfigs, pickLatestSeries } = require('./common/utils/fundamental');
const { computeCooldownDays } = require('./common/utils/cooldown');
// WP-G1（G1-01/02/03）：Gen-1 Authority 状态机 + Safety Core Permission + Canary 反事实链
const { resolveAuthority, authorityAllows } = require('./common/utils/gen1-authority');
const { evaluateGen1Permission } = require('./common/utils/gen1-safety-permission');
const {
  buildCanaryCounterfactual, sectorOccupation,
  counterfactualSectorRemaining, stepCounterfactualLedger
} = require('./common/utils/gen1-canary');
const { applyGen1Overlay, verifyProductionNoop } = require('./common/utils/gen1-overlay');
// WP-G1-GE-02：守卫封印（Key 2/3）+ baseline-authoritative 选择器（休眠）
const {
  readProductionSeals, GUARDED_CONTRACT_VERSION, GUARDED_THRESHOLD_VERSION, ARTIFACT_PATHS
} = require('./common/utils/gen1-guarded-seal');

// ---- D2-G1 / D2-G2：Guarded Effective 封印绑定的**运行期可观测源** ----
// ⛔ 只提供「确实观测到」的绑定值；缺项一律**不注入** ⇒ evaluateGuardedSeal 判为 UNVERIFIABLE（fail-closed）。
/**
 * `source_sha256` = C1（`src/common/utils/gen1-*.js`，17 文件）聚合值。
 * 算法 = `scripts/gen-gen1-source-sha.js`（POSIX 路径升序；逐条 update(rel)+0x00+update(hex(sha256lf))+\n 后整体取 sha256）。
 * ⭐ 可独立复现本常量：`node scripts/gen-gen1-source-sha.js`。
 */
const GUARDED_SOURCE_SHA256 = '06356740e80f2808288807cc35e08d9830800e42cb67cf95b5b9b1850bb619e3';

/** sidecar 候选路径（与 gen1-guarded-seal::candidatesFor 同序：env → 随包副本 → 仓库根；基准为 rde 自身 __dirname）。 */
function modelObservationCandidates() {
  const out = [];
  const envPath = process.env.GEN1_MODEL_SHA_PATH;
  if (envPath) out.push(envPath);
  out.push(path.join(__dirname, path.basename(ARTIFACT_PATHS.modelObservation)));
  out.push(path.join(__dirname, '..', '..', ARTIFACT_PATHS.modelObservation));
  return out;
}

/** 运行期实读 sidecar 的 `model_sha256`；任何异常/缺失 ⇒ null（⛔ 绝不回退为猜测值）。 */
function readModelObservationSha256() {
  for (const p of modelObservationCandidates()) {
    try {
      if (!p || !fs.existsSync(p)) continue;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      const v = parsed && parsed.model_sha256 != null ? String(parsed.model_sha256).trim() : '';
      if (v) return v;
    } catch (e) { /* 解析/读取失败不视为「已找到」：继续尝试，最终 fail-closed */ }
  }
  return null;
}

/** 组装运行期绑定：只含**已观测到**的项（缺项保持缺省）。 */
function observedGuardedBindings() {
  const bindings = {};
  const modelSha = readModelObservationSha256();
  if (modelSha) bindings.model_sha256 = modelSha;
  if (GUARDED_SOURCE_SHA256) bindings.source_sha256 = GUARDED_SOURCE_SHA256;
  return bindings;
}
const { selectGuardedResult, buildGuardedAudit, SELECTOR_SOURCE } = require('./common/utils/gen1-guarded-selector');
// WP-G1-GE-03（设计 Gate §0.3）：P3-only guardedShadowEligible 派生（唯一输入 = permission 信封）
const { deriveGuardedShadowEligibility, claimGuardedShadowResult } = require('./common/utils/gen1-shadow-eligibility');
const { evaluateDomainPermission } = require('./common/utils/gen1-domain-permission');
const { readHealthState, healthStateToGate, defaultHealthState } = require('./common/utils/gen1-health-state');
const { resolveExecution } = require('./common/utils/gen1-execution-boundary');
const {
  COLLECTIONS, DEFAULT_PARAMS, TECH_SECTORS, SEMI_SECTORS,
  GRADE_SCORES, METRIC_TYPES, METRIC_LAYERS, LAYER_WEIGHTS,
  CASH_REGIME, COOLDOWN_DAYS, F_TO_CORE_GRADE, CORE_CONFIRM_PERIODS, TRADE_CONFIRM_PERIODS
} = require('./common/constants');

// ---- V3.6.5 (B1) run 完整性接线 ----
// 组成：pipeline correlation（P-4）+ RunContext required-input gate（P-1）+ Run Finality（P-3）
//       + candidate-first 发布（P-3 单指针 CAS）。
// ⚠️ 启用与否由 `merged.v365_integrity_mode` 决定：缺省 'ENFORCE'（V3.6.5 的语义就是 fail-closed）；
//    设为 'LEGACY' 可退回 V3.6.4 的旧行为（用于对照回放，不用于生产）。
const runIntegrity = require('./common/utils/v365-run-integrity.js');
const publishStore = require('./common/utils/v365-publish-store.js');

const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });

function mergeParams(params) {
  const merged = { ...DEFAULT_PARAMS };
  Object.keys(params || {}).forEach((k) => { merged[k] = params[k]; });
  if (params && params.opportunity_weights) merged.opportunity_weights = params.opportunity_weights;
  // 点号 key → snake_case 映射（R3-3：仅作旧数据兼容；snake_case key 已存在时优先 snake_case，避免旧值覆盖新值）
  const dotMap = {
    'cooldown.days': 'cooldown_days',
    'add.breakout.max_pct': 'add_breakout_max_pct',
    'over_alloc.threshold': 'over_alloc_thresholds',
    'cash.regime': 'cash_regime',
    'core.ratio': 'core_ratio',
    'factor.opportunity': 'factor_opportunity',
    'risk.factor': 'risk_factor'
  };
  Object.keys(dotMap).forEach((dotKey) => {
    const snakeKey = dotMap[dotKey];
    if (params && params[dotKey] != null && params[snakeKey] === undefined) {
      merged[snakeKey] = params[dotKey];
    }
  });
  return merged;
}

/** 数字截断到 [-2, 2]（连续信号分范围） */
function clampSignal(v) { return Math.max(-2, Math.min(2, v)); }

/**
 * 量化指标信号分：优先用数值变化幅度（pct_change / 5，5% 变化=满信号），无 prev 时退回 up/down 离散值。
 */
function quantSignal(row) {
  const value = Number(row.value);
  const prev = row.prev != null ? Number(row.prev) : null;
  if (value != null && !Number.isNaN(value) && prev != null && !Number.isNaN(prev) && prev !== 0) {
    const pct = ((value - prev) / Math.abs(prev)) * 100;
    return clampSignal(pct / 5);
  }
  if (row.direction === 'up') return 1;
  if (row.direction === 'down') return -1;
  return 0;
}

/**
 * 计算基本面状态（V2.1 三层结构：hard_data 50% / earnings 30% / events 20%）。
 * 每层内按指标 weight + confidence 加权聚合层内信号分，量化指标用数值变化幅度（quantSignal）。
 * 三层加权：finalSignal = Σ(layerSignal × LAYER_WEIGHTS[layer]) ÷ Σ(参与层的权重)。
 * @returns {Promise<{f_state:string, f_score:number, detail:object, updated_at:Date}>}
 */
// >>> v365-orch-zone: lifecycle_writer
async function computeFundamentalState(code, inputRows) {
// <<< v365-orch-zone: lifecycle_writer
  const configs = await db.query(COLLECTIONS.FUNDAMENTAL_CONFIG, { code });
  const layers = {};
  let positive = 0;
  let negative = 0;

  for (const cfg of configs) {
    const rows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES, { code, indicator: cfg.indicator }, {
      orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 40
    });
    const row = pickLatestSeries(rows, cfg);
    if (!row) continue;
    const weight = Number(cfg.weight) || 0;
    if (weight <= 0) continue;
    // >>> v365-orch-zone: lifecycle_writer
    if (inputRows) inputRows.push({
      indicator: cfg.indicator, weight: cfg.weight, layer: cfg.layer, metric_type: cfg.metric_type,
      source_id: row._id, source: row.source, data_date: row.data_date, updated_at: row.updated_at,
      value: row.value, prev: row.prev, direction: row.direction, confidence: row.confidence,
      unit: row.unit, source_revision: row.version
    });
    // <<< v365-orch-zone: lifecycle_writer

    const signal = indicatorSignal(row, cfg);
    const confRaw = Number(row.confidence);
    const conf = (confRaw >= 0 && confRaw <= 1) ? confRaw : 0.7;

    const layer = layerOf(cfg);
    if (!layers[layer]) layers[layer] = { weighted: 0, weight: 0, count: 0 };
    layers[layer].weighted += signal * conf * weight;
    layers[layer].weight += weight;
    layers[layer].count += 1;
    if (signal > 0) positive += 1;
    else if (signal < 0) negative += 1;
  }

  // 三层加权
  const layerBreakdown = {};
  let finalSignal = 0;
  let totalLayerWeight = 0;
  for (const [layer, info] of Object.entries(layers)) {
    const layerWeight = LAYER_WEIGHTS[layer] != null ? LAYER_WEIGHTS[layer] : 0;
    const layerSignal = info.weight > 0 ? info.weighted / info.weight : 0;
    layerBreakdown[layer] = {
      signal: Math.round(layerSignal * 100) / 100,
      weight: layerWeight,
      count: info.count
    };
    finalSignal += layerSignal * layerWeight;
    totalLayerWeight += layerWeight;
  }
  if (totalLayerWeight > 0) finalSignal = finalSignal / totalLayerWeight;

  let f_state = 'F3';
  let f_score = 15;
  if (totalLayerWeight > 0) {
    // D4：数据覆盖度惩罚——缺层的 ETF 信号按覆盖度向中性收缩（如黄金只有 hard_data=50，信号折半），
    // 避免「只有一层数据却和三层满的 ETF 用同阈值判 F1/F5 极端」。
    const coverage = Math.min(1, totalLayerWeight / 100);
    const adjustedSignal = finalSignal * coverage;
    if (adjustedSignal >= 1.0) { f_state = 'F1'; f_score = 25; }
    else if (adjustedSignal >= 0.4) { f_state = 'F2'; f_score = 20; }
    else if (adjustedSignal <= -1.0) { f_state = 'F5'; f_score = 5; }
    else if (adjustedSignal <= -0.4) { f_state = 'F4'; f_score = 10; }
    else { f_state = 'F3'; f_score = 15; }
  }
  return {
    f_state, f_score,
    detail: {
      final_signal: Math.round(finalSignal * 100) / 100,
      total_layer_weight: totalLayerWeight,
      positive, negative,
      layer_breakdown: layerBreakdown
    },
    updated_at: new Date()
  };
}

/** 风险汇总（激活中的事件） */
async function getRiskSummary(code) {
  const events = await db.getActiveRiskEvents(code);
  let riskFlag = 'NORMAL';
  let riskOverride = false;
  events.forEach((ev) => {
    if (ev.risk_override === true) riskOverride = true;
    if (ev.risk_flag === 'RED') riskFlag = 'RED';
    else if (ev.risk_flag === 'YELLOW' && riskFlag === 'NORMAL') riskFlag = 'YELLOW';
  });
  return { risk_flag: riskFlag, risk_override: riskOverride, events };
}

/** 海外信号物化：读 global_quote，对每个标的算 MA20 趋势 / 5日动量 / 20日位置 */
// >>> v365-orch-zone: lifecycle_writer
async function computeGlobalSignals(inputBySymbol) {
// <<< v365-orch-zone: lifecycle_writer
  const rows = await db.query(COLLECTIONS.GLOBAL_QUOTE, {});
  if (rows.length === 0) return [];
  const bySymbol = {};
  rows.forEach((r) => {
    if (!bySymbol[r.symbol]) bySymbol[r.symbol] = { name: r.name, related: r.related, factor: r.factor, bars: [] };
    bySymbol[r.symbol].bars.push(r);
  });
  const signals = [];
  for (const [symbol, g] of Object.entries(bySymbol)) {
    const bars = g.bars.sort((a, b) => (a.trade_date < b.trade_date ? -1 : 1));
    const last = bars[bars.length - 1];
    const closes = bars.map((b) => b.close).filter((v) => v != null && !Number.isNaN(v));
    const ma20 = closes.length >= 20 ? closes.slice(-20).reduce((s, v) => s + v, 0) / 20 : null;
    const c5 = closes.length >= 6 ? closes[closes.length - 6] : null;
    const momentum5d = c5 != null && c5 !== 0 ? ((last.close - c5) / c5) * 100 : null;
    const win = closes.slice(-20);
    const hi = win.length ? Math.max(...win) : null;
    const lo = win.length ? Math.min(...win) : null;
    const position20d = (hi != null && lo != null && hi - lo > 0) ? (last.close - lo) / (hi - lo) : null;
    // >>> v365-orch-zone: lifecycle_writer
    if (inputBySymbol) inputBySymbol[symbol] = {
      latest: { trade_date: last.trade_date, source_market_date: last.source_market_date,
        source: last.source, updated_at: last.updated_at, close: last.close },
      close_window: bars.filter((b) => b.close != null && !Number.isNaN(b.close)).slice(-20)
        .map((b) => [b.trade_date, b.source_market_date ?? null, b.close])
    };
    // <<< v365-orch-zone: lifecycle_writer
    signals.push({
      symbol,
      name: g.name,
      related: g.related,
      factor: g.factor,
      close: last.close,
      trend_20d: ma20 != null ? (last.close >= ma20 ? '上' : '下') : null,
      momentum_5d: momentum5d != null ? Math.round(momentum5d * 100) / 100 : null,
      position_20d: position20d != null ? Math.round(position20d * 100) / 100 : null,
      data_date: last.trade_date
    });
  }
  return signals;
}

/** 市场环境推导（V2.1）：由宽基指数周线趋势推导，不再由仓位反推。
 *  沪深300/科创50/创业板指三个指数周线 W 状态打分：W1/W2=强(2)、W3=中(1)、W4/W5=弱(0)，求和(0~6)；
 *  再纳入纳指(usNDX) trend_20d 作为全球风险偏好一票（上 +1 / 下 −1），总分 0~7。
 *  ≥6 aggressive / 4~5 structural / 2~3 range / 1 defensive / ≤0 crisis；无数据兜底 range。 */
// >>> v365-orch-zone: lifecycle_writer
async function deriveMarketRegime(globalSignals, marketInputs) {
  const envRows = await db.query(COLLECTIONS.MARKET_ENV, {});
  if (marketInputs) marketInputs.legacy_regime = envRows;
// <<< v365-orch-zone: lifecycle_writer
  if (!envRows || envRows.length === 0) return 'range'; // 首日未抓，中性兜底，不编造
  let score = 0;
  let scored = 0;
  for (const row of envRows) {
    const bars = row.weekly_bars || [];
    if (bars.length < 20) continue;
    const w = indicators.detectWState(bars, {}).state;
    scored += 1;
    if (w === 'W1' || w === 'W2') score += 2;
    else if (w === 'W3') score += 1;
    // W4/W5 → 0
  }
  // 海外风险偏好：纳指趋势作为额外一票
  const gs = globalSignals || await computeGlobalSignals();
  const ndx = gs.find((s) => s.symbol === 'usNDX');
  if (ndx && ndx.trend_20d === '上') score += 1;
  else if (ndx && ndx.trend_20d === '下') score -= 1;

  if (scored === 0) return 'range';
  if (score >= 6) return 'aggressive';
  if (score >= 4) return 'structural';
  if (score >= 2) return 'range';
  if (score >= 1) return 'defensive';
  return 'crisis';
}

/** 近 N 日 K 线（V3 SlowBreak / 相关性 TechCap） */
async function loadRecentDailyBars(code, limit = 80) {
  const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
    orderBy: [{ field: 'trade_date', direction: 'desc' }], limit
  });
  return rows.sort((a, b) => (a.trade_date < b.trade_date ? -1 : 1));
}

async function loadBarsCache(etfList) {
  const cache = {};
  await Promise.all(etfList.map(async (etf) => {
    cache[etf.code] = await loadRecentDailyBars(etf.code);
  }));
  return cache;
}

/**
 * 组合汇总：科技/半导体/黄金/创新药仓位 + 现金拆分 + 组合环境 + 海外信号。
 * @param {string} marketRegime 市场环境（由 deriveMarketRegime 推导）
 * @param {Array<object>} globalSignals 海外信号（computeGlobalSignals 结果）
 * @param {object} [params] 运行参数（**仅**用于组合轨只读诊断；不改变任何计算）
 *
 * V3.6.1 R1（缺陷 #3 / #8）：
 *   - 新增 `cash_ratio_raw` / `leverage_excess` / `overbooked`：真实现金与隐性杠杆硬诊断。
 *     `cash_ratio` 仍为 clamp 后的值，既有消费点（UI / sizing 现金底）行为不变。
 *   - 新增 `portfolio_mode_*` 只读诊断：把「本应为组合轨」与「实际生效轨」并列摆出。
 *   - ⚠️ 本函数**刻意不返回** `multi_etf` / `etf_count`：在 Replay 报告（CURRENT_PATH vs
 *     FORCED_PORTFOLIO_PATH）通过并单独 PR 晋升之前，不允许新 flag 驱动生产结果。
 */
async function getPortfolioSummary(etfs, positions, marketRegime, globalSignals, params) {
  let techPosition = 0;
  let semiPosition = 0;
  let goldPosition = 0;
  let drugPosition = 0;
  positions.forEach((p) => {
    const etf = etfs.find((e) => e.code === p.code);
    if (!etf) return;
    const sector = etf.sector || '';
    if (TECH_SECTORS.indexOf(sector) >= 0) techPosition += p.current_position || 0;
    if (SEMI_SECTORS.indexOf(sector) >= 0) semiPosition += p.current_position || 0;
    if (sector === 'gold') goldPosition += p.current_position || 0;
    if (sector === 'biotech') drugPosition += p.current_position || 0;
  });
  const totalPosition = positions.reduce((s, p) => s + (p.current_position || 0), 0);
  const cash = computeCashDiagnostics(totalPosition);
  const cashRatio = cash.cash_ratio;
  const regime = marketRegime || 'range';
  const cashRange = CASH_REGIME[regime] || [20, 35];
  const strategicCash = Math.min(cashRange[0], cashRatio);
  const deployableCash = Math.max(0, cashRatio - strategicCash);
  const summary = {
    tech_position: techPosition,
    semi_position: semiPosition,
    gold_position: goldPosition,
    drug_position: drugPosition,
    cash_ratio: cashRatio,
    strategic_cash: strategicCash,
    deployable_cash: deployableCash,
    market_regime: regime,
    total_position: totalPosition,
    global_signals: globalSignals || [],
    // —— V3.6.1 R1 真实现金 / 隐性杠杆诊断（只读，不接任何决策分支）——
    cash_ratio_raw: cash.cash_ratio_raw,
    leverage_excess: cash.leverage_excess,
    overbooked: cash.overbooked
  };
  // 注意：summary 上**没有** multi_etf / etf_count —— 这正是缺陷 #3 的事实本身。
  // 诊断把它显式暴露，而不是偷偷补字段让生产行为发生变化。
  const modeDiag = diagnoseV3PortfolioMode(
    summary, params, Array.isArray(etfs) ? etfs.length : null
  );
  return { ...summary, ...modeDiag };
}

/**
 * 慢变量：核心仓 + 交易仓比例等级解析（两档确认周期）。
 * - 核心仓等级：连续 CORE_CONFIRM_PERIODS（20）个交易日同等级才确认调整（慢，管底仓）
 * - 交易仓等级：连续 TRADE_CONFIRM_PERIODS（10）个交易日同等级才确认调整（快，管灵活仓）
 * - F5 证伪：两者即时清零，不走慢变量
 * @returns {Promise<{core_ratio_grade, pending_grade, pending_since, core_ratio_changed_at, trade_ratio_grade, trade_pending_grade, trade_pending_since, trade_changed_at, changed}>}
 */
async function resolveCoreRatioGrade(pos, fState, today) {
  const targetGrade = F_TO_CORE_GRADE[fState] || 'C';
  // —— 核心仓（20 日确认）——
  let coreGrade = pos.core_ratio_grade || 'B';
  let pendingGrade = pos.pending_grade || null;
  let pendingSince = pos.pending_since || null;
  let changedAt = pos.core_ratio_changed_at || null;
  // —— 交易仓（10 日确认）——
  let tradeGrade = pos.trade_ratio_grade || 'B';
  let tradePendingGrade = pos.trade_pending_grade || null;
  let tradePendingSince = pos.trade_pending_since || null;
  let tradeChangedAt = pos.trade_changed_at || null;
  let changed = false;

  if (fState === 'F5') {
    // 证伪是强信号，核心仓与交易仓直接清零，不走慢变量
    if (coreGrade !== 'F5' || pendingGrade || tradeGrade !== 'F5' || tradePendingGrade) {
      coreGrade = 'F5';
      pendingGrade = null;
      pendingSince = null;
      tradeGrade = 'F5';
      tradePendingGrade = null;
      tradePendingSince = null;
      changedAt = today;
      tradeChangedAt = today;
      changed = true;
    }
  } else {
    // 核心仓解析
    if (targetGrade === coreGrade) {
      if (pendingGrade) { pendingGrade = null; pendingSince = null; changed = true; }
    } else if (pendingGrade === targetGrade) {
      const days = await countTradingDaysBetween(pos.code, pendingSince, today);
      if (pendingSince && days >= CORE_CONFIRM_PERIODS) {
        coreGrade = targetGrade;
        pendingGrade = null;
        pendingSince = null;
        changedAt = today;
        changed = true;
      }
    } else {
      pendingGrade = targetGrade;
      pendingSince = today;
      changed = true;
    }
    // 交易仓解析（独立确认周期，更快参与）
    if (targetGrade === tradeGrade) {
      if (tradePendingGrade) { tradePendingGrade = null; tradePendingSince = null; changed = true; }
    } else if (tradePendingGrade === targetGrade) {
      const days = await countTradingDaysBetween(pos.code, tradePendingSince, today);
      if (tradePendingSince && days >= TRADE_CONFIRM_PERIODS) {
        tradeGrade = targetGrade;
        tradePendingGrade = null;
        tradePendingSince = null;
        tradeChangedAt = today;
        changed = true;
      }
    } else {
      tradePendingGrade = targetGrade;
      tradePendingSince = today;
      changed = true;
    }
  }

  return {
    core_ratio_grade: coreGrade,
    pending_grade: pendingGrade,
    pending_since: pendingSince,
    core_ratio_changed_at: changedAt,
    trade_ratio_grade: tradeGrade,
    trade_pending_grade: tradePendingGrade,
    trade_pending_since: tradePendingSince,
    trade_changed_at: tradeChangedAt,
    changed
  };
}

/** 数 fromDate(不含) 到 toDate(含) 之间的交易日数（基于 ETF_DAILY） */
async function countTradingDaysBetween(code, fromDate, toDate) {
  if (!code || !fromDate || !toDate) return 0;
  const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
    orderBy: [{ field: 'trade_date', direction: 'asc' }]
  });
  if (rows.length === 0) return 0;
  let count = 0;
  for (const r of rows) {
    if (r.trade_date > fromDate && r.trade_date <= toDate) count += 1;
  }
  return count;
}

/** 加仓冷静期：公共模块 common/utils/cooldown.js（runDecisionEngine 与 apiGateway 共用）
 *  V3.1 A4：冷静期长度看**上次买入当时的 add_mode**，不看今天探针模式
 *  （突破后第 3 日即使今天像横盘，仍按 5 日暂停）。
 */

/**
 * 自动浮盈计算（2026-08-22）：从 TRADE_LOG 成交记录用「加权平均成本法」还原持仓，
 * 乘以最新收盘价 → 每只浮盈 + 总浮盈。供前台「总览-浮盈」卡片（无需手动录入）。
 * 注意：sell 记录中 shares 为卖出份额，扣减持仓；加权成本在卖出时保持不变（平均成本法）。
 * @param {Array} etfs ETF 基础信息列表
 * @returns {Promise<{total_pnl:number|null, perEtf:object, total_value:number|null}>}
 *          total_pnl=null 表示无成交记录无法计算（调用方回退用户录入值）
 */
async function computeAutoPnl(etfs) {
  // 不分页截断：db.query 无 limit 时自动翻页拉全。平均成本法必须按时间正序。
  const raw = await db.query(COLLECTIONS.TRADE_LOG, {}, {
    orderBy: [{ field: 'trade_date', direction: 'asc' }]
  }).catch(() => []);
  if (!raw || !raw.length) return { total_pnl: null, perEtf: {}, total_value: null };
  const holdings = replayAverageCost(raw);

  // 取每只最新收盘价（最近一条 ETF_DAILY）
  const perEtf = {};
  let totalPnl = 0;
  let totalValue = 0;
  let hasAny = false;
  for (const etf of etfs) {
    const h = holdings[etf.code];
    if (!h || h.shares <= 0) { perEtf[etf.code] = { shares: 0, avg_cost: 0, value: 0, pnl: 0 }; continue; }
    const daily = await db.query(COLLECTIONS.ETF_DAILY, { code: etf.code }, {
      orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 1
    }).catch(() => []);
    const lastClose = daily.length ? Number(daily[0].close) : null;
    if (!lastClose || lastClose <= 0) { perEtf[etf.code] = { shares: h.shares, avg_cost: Math.round(h.avgCost * 100) / 100, value: 0, pnl: 0 }; continue; }
    const value = h.shares * lastClose;
    const cost = h.shares * h.avgCost;
    const pnl = value - cost;
    perEtf[etf.code] = {
      shares: Math.round(h.shares * 100) / 100,
      avg_cost: Math.round(h.avgCost * 100) / 100,
      value: Math.round(value * 100) / 100,
      pnl: Math.round(pnl * 100) / 100
    };
    totalPnl += pnl;
    totalValue += value;
    hasAny = true;
  }
  if (!hasAny) return { total_pnl: null, perEtf, total_value: null };
  return { total_pnl: Math.round(totalPnl * 100) / 100, perEtf, total_value: Math.round(totalValue * 100) / 100 };
}

// Allocation and adaptive cooldown use these three legacy-derived inputs.
// They do not require executing the legacy action state machine.
function prepareAllocationProbe(etf, snapshot, positions, params, { fundamental, risk, portfolio }) {
  const crowding = decision.computeCrowding({ etf, snapshot, params });
  const scores = {
    trend: decision.scoreTrend(snapshot.w_state || 'W3'),
    volume: decision.scoreVolume(snapshot.h_state || 'H3', snapshot.v_state || 'V3', snapshot),
    fundamental: decision.scoreFundamental(fundamental.f_state || 'F3'),
    crowding: decision.scoreCrowding(crowding.c_state || 'C1'),
    risk: decision.scoreRisk(risk.risk_flag, risk.risk_override === true)
  };
  scores.total = Object.values(scores).reduce((sum, points) => sum + points, 0);
  const opportunityScore = decision.calcOpportunityScore(scores, params.opportunity_weights, risk.risk_override === true);
  const ctx = {
    etf, snapshot, positions, params, fundamental, risk, portfolio, crowding, scores, opportunityScore,
    cooldownDays: 0, sectorRemainingLimit: null, consolidationGrade: decision.gradeConsolidation(snapshot)
  };
  return {
    opportunity_score: opportunityScore,
    add_mode: decision.determineAddMode(ctx),
    final_target: decision.generateTargetPosition(ctx).finalTarget
  };
}

exports.main = async (event = {}, context = {}) => {
  const startedAt = Date.now();
  try {
    const { params, version } = await db.getParamConfig();
    const merged = applyV361ParamBundle(mergeParams(params));
    try { await syncFundamentalConfigs(db, COLLECTIONS.FUNDAMENTAL_CONFIG); } catch (e) { /* 模板同步失败不阻断决策 */ }

    const etfs = await db.getEtfList();
    const positions = await db.query(COLLECTIONS.PORTFOLIO_POSITION, {});
    // >>> v365-orch-zone: lifecycle_writer
    const preserveInputs = merged.v365_integrity_mode !== 'LEGACY';
    const globalInputs = preserveInputs ? {} : null;
    const marketInputs = preserveInputs ? {} : null;
    const globalSignals = await computeGlobalSignals(globalInputs);
    const marketRegime = await deriveMarketRegime(globalSignals, marketInputs);
    // <<< v365-orch-zone: lifecycle_writer
    const portfolio = await getPortfolioSummary(etfs, positions, marketRegime, globalSignals, merged);
    if (merged.v365_integrity_mode !== 'LEGACY' && merged.trend_stage_enabled !== true) {
      throw new Error('Formal policy requires the V3 trend-stage engine');
    }
    const trendStageEnabled = merged.trend_stage_enabled === true;
    // V3.6.1 Shadow：总闸开启且 shadow 标记时强制并行；否则沿用 v3_shadow_enabled
    const shadowEnabled = merged.v3_6_1_enabled === true && merged.v3_6_1_shadow === true
      ? true
      : (merged.v3_shadow_enabled !== false);
    const runV3Path = trendStageEnabled || shadowEnabled;
    const shadowEngineVer = resolveShadowEngineVersion(merged);

    // ================= V3.6.5 (B1) run 完整性接线：初始化 =================
    // ⚠️ 缺省 ENFORCE —— V3.6.5 的语义本身就是 fail-closed（无法证明可安全发布 ⇒ 不发布）。
    //    'LEGACY' 仅用于**对照回放**（证明 normal path 决策零变化），不作为生产取值。
    const v365Mode = merged.v365_integrity_mode === 'LEGACY' ? 'LEGACY' : 'ENFORCE';
    const v365Inbound = runIntegrity.readInbound(event);
    const v365Store = v365Mode === 'ENFORCE' ? publishStore.createCloudbaseStore({ db }) : null;
    const v365PinnedPointer = v365Store ? await v365Store.getPointer(publishStore.POINTER_SCOPE_PRODUCTION) : null;
    const publishedPositionState = await readPublishedPositionState(v365Store, v365PinnedPointer);
    // >>> v365-orch-zone: lifecycle_writer
    const v365Calendar = runIntegrity.loadRepoCalendar();
    const v365ExpectedAuthority = runIntegrity.resolveExpectedTradeDate(new Date(startedAt), v365Calendar);
    const v365DailyInputs = new Map();
    const v365ExpectedDate = v365ExpectedAuthority.expected_trade_date;
    if (v365Mode === 'ENFORCE' && v365ExpectedDate) {
      await Promise.all(etfs.map(async ({ code }) => {
        const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
          orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 400
        });
        v365DailyInputs.set(String(code), readCoreDailySeries(rows, v365ExpectedDate));
      }));
    }
    // <<< v365-orch-zone: lifecycle_writer
    // engine_run_id = P-3 的 candidate 身份。
    // ⛔ 与 pipeline_run_id（整条任务链身份）**语义不同**；生成时显式携带日期 + 单调批次，
    //    且**不以 wall-clock 作为唯一身份**（used 只用于同日内区分批次）。
    const v365EngineRunIdBase = (v365Inbound.present ? v365Inbound.pipeline_run_id + '::' : '')
      + 'engine:' + new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      + ':b' + String(startedAt);
    // >>> v365-orch-zone: lifecycle_writer
    const v365CandidateCodes = [];
    /** R2-c：收集 ENFORCE 下已写入的候选**文档**（供 `publishCandidateFirst` 复用 —— 它会做 `calc_date` 归一，
     *  ⛔ 若只让它回读，读回的文档缺 `calc_date` ⇒ 会被 mixed-date gate 判失败 ⇒ 永不能提升）。 */
    const v365CandidateDocs = [];
    const v365ReplayByCode = {};
    /** R2-d：history 写入失败时记录（⛔ 不得静默；由 telemetry 暴露） */
    let v365HistoryWriteError = null;

    /**
     * decision_result 写入路由。
     * ENFORCE ⇒ 写 candidate 集合（**尚不构成 authoritative**，需经 finality + CAS 提升）；
     * LEGACY  ⇒ 保持 V3.6.4 原行为（直写 decision_result）。
     */
    async function v365WriteDecision(doc, code) {
      if (v365Mode !== 'ENFORCE') {
        return db.upsert(COLLECTIONS.DECISION_RESULT, doc, { code, decision_date: doc.decision_date });
      }
      const input = v365DailyInputs.get(String(code));
      doc = { ...doc, core_daily_input: input.evidence };
      v365CandidateDocs.push(doc);   // R2-c：留档（供 publishCandidateFirst 写入 + calc_date 归一）
      await v365Store.putCandidate(
        runIntegrity.V365_COLLECTIONS.CANDIDATE_DECISION, v365EngineRunIdBase, String(code), doc);
      v365CandidateCodes.push(String(code));
      return { created: true, deferred: true };
    }

    /** 组合快照写入路由（同 decision_result 的语义）。 */
    async function v365WritePortfolio(doc, snapDate) {
      if (v365Mode !== 'ENFORCE') {
        return db.upsert(COLLECTIONS.PORTFOLIO_SNAPSHOT, doc, { snapshot_date: snapDate });
      }
      await v365Store.putCandidate(
        runIntegrity.V365_COLLECTIONS.CANDIDATE_PORTFOLIO, v365EngineRunIdBase, 'portfolio', doc);
      return { created: true, deferred: true };
    }
    // <<< v365-orch-zone: lifecycle_writer

    const results = [];
    const shadowItems = [];
    let latestDate = '';

    // —— 阶段一：预读所有 ETF 数据 + 预计算机会分（供科技赛道按机会分排序分配额度）——
    const prepared = [];
    for (const etf of etfs) {
      try {
        const snapshot = await db.getLatestSnapshot(etf.code);
        if (!snapshot) { prepared.push({ etf, snapshot: null }); continue; }
        latestDate = snapshot.calc_date;
        const today = latestDate;

        // >>> v365-orch-zone: lifecycle_writer
        const fundamentalInputs = preserveInputs ? [] : null;
        const fundamental = await computeFundamentalState(etf.code, fundamentalInputs);
        // <<< v365-orch-zone: lifecycle_writer
        const risk = await getRiskSummary(etf.code);
        const registered = positions.find((p) => p.code === etf.code) || {
          code: etf.code, current_position: 0, target_std: etf.target_position || 0,
          target_max: etf.max_position || 30, max_strategic_position: etf.max_position || 30
        };
        const position = { ...registered, ...publishedPositionState.get(String(etf.code)) };

        // 慢变量：解析核心仓等级（连续 20 个交易日同等级才调整）
        const coreResolved = await resolveCoreRatioGrade(position, fundamental.f_state, today);
        // 注入慢变量确认后的核心仓等级
        const posWithCore = { ...position, core_ratio_grade: coreResolved.core_ratio_grade, trade_ratio_grade: coreResolved.trade_ratio_grade };

        // 预计算机会分（不落库，仅用于赛道分配排序）+ 探针 add_mode（B6 冷静期自适应用）
        const probe = prepareAllocationProbe(etf, snapshot, posWithCore, merged, { fundamental, risk, portfolio });

        prepared.push({
          // >>> v365-orch-zone: lifecycle_writer
          etf, snapshot, today, fundamental, risk, position, coreResolved, posWithCore, fundamentalInputs,
          // <<< v365-orch-zone: lifecycle_writer
          opportunityScore: probe.opportunity_score,
          probeAddMode: probe.add_mode,
          probeTarget: probe.final_target
        });
      } catch (e) {
        prepared.push({ etf, error: String(e.message || e) });
      }
    }

    // ================= V3.6.5 (B1)：RunContext required-input gate =================
    // 语义（任务书 §5/§6）：
    //   required ETF snapshot 必须 5/5 且 `calc_date == expected_trade_date`；
    //   「5 只全体一致落后一天」必须 BLOCK（CASE_C）—— 旧 `max(calc_date)` 方案在此**结构性假绿**
    //   （cross-sectional 不齐项 = 0，健康度仍 OK）。
    // ⛔ BLOCK 时：不得产生新的 authoritative portfolio；
    // ⛔ 不得回退用 `observed_latest_date` 顶替 `expected_trade_date` 重算一套"看起来完整"的结果。
    const v365Codes = etfs.map((e) => String(e.code));
    const v365Snapshots = {};
    prepared.forEach((p) => {
      if (p && p.etf && p.etf.code != null) {
        v365Snapshots[String(p.etf.code)] = p.snapshot ? { calc_date: p.snapshot.calc_date } : null;
      }
    });
    // expected_trade_date 权威源 = repo-versioned 官方交易日历 artifact（SSE + SZSE 公告封版）
    const v365Envelope = runIntegrity.buildRunContext({
      run_id: v365EngineRunIdBase,
      expected_codes: v365Codes,
      snapshots: v365Snapshots,
      expected_trade_date: v365ExpectedAuthority.expected_trade_date,
      expected_trade_date_authority: {
        status: v365ExpectedAuthority.status,
        calendar_version: v365ExpectedAuthority.calendar_version,
        calendar_coverage: v365ExpectedAuthority.calendar_coverage,
        resolution_reason: v365ExpectedAuthority.resolution_reason
      },
      market_env_date: null,
      // ⚠️ P-2 结论：`global_signals` 的 legacy `trade_date`/`data_date` 是**抓取日**，不是市场日
      //    ⇒ 这里只认新增的 `source_market_date`（provider 原始时间戳派生）；取不到即 null（optional 退化）。
      global_signals: (globalSignals || []).map((g) => ({
        symbol: g.symbol,
        as_of_date: g.source_market_date || null,
        date_origin: g.source_market_date ? 'provider_timestamp' : 'UNKNOWN'
      })),
      fundamentals: {},
      config_version: merged.config_version || null
    });
    // >>> v365-orch-zone: lifecycle_writer
    let v365Gate = runIntegrity.decideRunGate(v365Envelope);
    if (v365Mode === 'ENFORCE' && v365Gate.publishable) {
      const invalid = prepared.filter((row) => {
        const input = v365DailyInputs.get(String(row.etf.code));
        const evidence = row.snapshot?.core_daily_input;
        return row.snapshot?.data_complete !== true || !input || !evidence
          || !Object.entries(input.evidence).every(([key, value]) => evidence[key] === value);
      }).map((row) => String(row.etf.code));
      if (invalid.length || !v365Codes.length) {
        v365Gate = { ...v365Gate, status: runIntegrity.RUN_GATE.BLOCKED, publishable: false,
          reason: 'CORE_DAILY_INPUT_UNQUALIFIED', active_pointer_must_remain: true };
      }
    }
    if (v365Mode === 'ENFORCE' && v365Gate.status === runIntegrity.RUN_GATE.BLOCKED) {
      // fail-closed：本次 run **不写任何** authoritative 数据（decision_result / portfolio_snapshot /
      // portfolio_position 全部不写），上一笔 ACTIVE 保持不变。
      console.error(`[V365][BLOCKED] ${v365Gate.reason}`
        + ` expected=${v365Envelope.expected_trade_date} observed=${v365Envelope.observed_latest_date}`
        + ` case=${v365Gate.date_alignment_case}`);
      return {
        ok: false,
        version,
        decision_date: v365Envelope.observed_latest_date || null,
        duration_ms: Date.now() - startedAt,
        production_engine: resolveShadowEngineVersion(merged),
        blocked_reason: v365ExpectedAuthority.fail_closed_code || v365Gate.reason,
        active_run_id_unchanged: true,
        publishable: false,
        v365: runIntegrity.buildRunTelemetry({
          envelope: v365Envelope,
          gate: v365Gate,
          finality: null,
          engine_run_id: v365EngineRunIdBase,
          pipeline: {
            pipeline_run_id: v365Inbound.pipeline_run_id,
            attempt: v365Inbound.attempt,
            origin: v365Inbound.origin,
            transport_status: runIntegrity.TRANSPORT_STATUS.CALL_RETURNED,
            business_status: runIntegrity.BUSINESS_STATUS.FAILED
          }
        })
      };
    }

    // <<< v365-orch-zone: lifecycle_writer
    let v3MarketEnv = null;
    let barsCache = null;
    const techMax = merged.tech_sector_max != null ? merged.tech_sector_max : DEFAULT_PARAMS.tech_sector_max;
    if (runV3Path) {
      const breadthSource = merged.v3_breadth_source === 'portfolio' ? 'portfolio' : 'index';
      // >>> v365-orch-zone: lifecycle_writer
      const observedMarketDb = marketInputs ? { query: async (collection, filter) => {
        const rows = await db.query(collection, filter);
        marketInputs[collection] = rows;
        return rows;
      } } : db;
      v3MarketEnv = await deriveMarketEnvironmentForPortfolio(
        observedMarketDb, indicators, prepared, globalSignals, { breadthSource }
      );
      // <<< v365-orch-zone: lifecycle_writer
      portfolio.market_score = v3MarketEnv.market_score;
      portfolio.portfolio_breadth_proxy = v3MarketEnv.portfolio_breadth_proxy;
      portfolio.v3_breadth_source = v3MarketEnv.breadth_source;
      if (trendStageEnabled) {
        portfolio.market_regime = v3MarketEnv.market_regime;
        portfolio.market_factor = v3MarketEnv.market_factor;
      }
      try {
        // >>> v365-orch-zone: lifecycle_writer
        barsCache = v365Mode === 'ENFORCE'
          ? Object.fromEntries([...v365DailyInputs].map(([code, input]) => [code, input.bars.slice(-80)]))
          : await loadBarsCache(etfs);
        // <<< v365-orch-zone: lifecycle_writer
        const techCapInfo = effectiveTechCap(techMax, barsCache);
        portfolio.effective_tech_cap = techCapInfo.effective_cap;
        portfolio.correlation_discount = techCapInfo.discount;
        portfolio.tech_correlation = techCapInfo;
      } catch (e) { /* 相关性折扣失败不阻断 */ }
    }

    // —— 阶段二：非科技 ETF 先处理；科技 ETF 按边际机会分配，依次分配赛道剩余额度 ——
    // B9 边际机会分配（2026-08-22）：排序 = 机会分 × 目标缺口（gap）——高分且剩余空间大的优先，
    // 避免"高分但已满仓"标的独占 65% 额度、后续低仓高分标的加不上（ChatGPT 组合层建议）
    const isTech = (p) => p.etf && p.snapshot && TECH_SECTORS.indexOf(p.etf.sector) >= 0;
    const marginalScore = (p) => {
      const score = p.opportunityScore || 0;
      const current = p.position ? (p.position.current_position || 0) : 0;
      const target = p.probeTarget != null ? p.probeTarget : (p.position ? (p.position.target_position || current) : current);
      const gap = Math.max(0, target - current); // 剩余空间
      return score * (1 + gap / 30); // 机会分 × (1 + 归一化缺口)，缺口大者加成
    };
    const ordered = [
      ...prepared.filter((p) => !isTech(p)),
      ...prepared.filter(isTech).sort((a, b) => marginalScore(b) - marginalScore(a))
    ];
    const effectiveTechMax = portfolio.effective_tech_cap != null ? portfolio.effective_tech_cap : techMax;
    let sectorUsed = portfolio.tech_position != null ? portfolio.tech_position : 0;

    // ---- WP-G1 G1-01/G1-02：Gen-1 权限状态机 + 当日信号 ----
    // 权限一律 fail-closed：未知/非法取值不得获得高于 ADVISORY 的权限；
    // production_write / auto_execution 恒 false（见 gen1-authority）。
    const gen1Authority = resolveAuthority(merged);
    // ---- WP-G1-GE-02 + D2-G1/D2-G2：Guarded Effective 封印读取（Key 2 Freeze Seal + Key 3 Evidence Seal）----
    // fail-closed：读不到 / 解析失败 / 状态非 APPROVED(PASS) / 绑定缺失或不一致 → 一律 false。
    // 生产制品当前为 PENDING（见 ml/manifests/GEN1_GUARDED_EFFECTIVE_*.json）→ 本值恒 false；
    // 但 binding 的 source_sha256 / model_sha256 已由 D2-G1 / D2-G2 补上**可观测源**：
    //   · source_sha256 = C1 聚合（`scripts/gen-gen1-source-sha.js` 的可复现输出，见模块顶部常量）
    //   · model_sha256  = 随包 sidecar GEN1_MODEL_SHA.json 运行期实读（缺失 → 不注入）
    // ⛔ 观测不到者一律**不注入**（保持缺省 → UNVERIFIABLE），绝不「假设通过」。
    // ⛔ 不引入运行时网络 / DB / 子进程调用。
    const guardedSeal = readProductionSeals(Object.assign({
      contract_version: GUARDED_CONTRACT_VERSION,
      threshold_version: GUARDED_THRESHOLD_VERSION
    }, observedGuardedBindings()));
    // WP-G1-GE-02 复审 P1：本计数器语义 = **真实采纳次数**（selector 采用 guarded 结果），
    // **不是**「资格成立次数」（effective_guarded === true）。两者是**不同**的事：
    // 封印全部满足但 selector 仍处 BASELINE 时，「有资格」成立而「被采纳」为 0。
    // GE-02 selector 恒 BASELINE ⇒ 本计数器**结构性恒为 0**。
    // GE-03 若需统计 shadow 重跑 / eligibility 触发次数，必须**另开**字段
    // （如 gen1_guarded_shadow_invocations / gen1_guarded_eligible_count），不得复用本计数器。
    let guardedEffectiveInvocations = 0;
    let guardedEffectiveActive = false;
    // GE-03（§0.3）：本轮满足 guardedShadowEligible 的次数。
    // ⛔ 与「真实采纳次数」（gen1_guarded_effective_invocations）及 Evidence 独立事件**无关**。
    let guardedShadowEligibleCount = 0;
    // GE-03（§0.2）：本轮**实际完成**Guarded Shadow V3 rerun 的次数。
    // 三个计数器互不推导（§0.2.1 / §3.3）：
    //   eligible_count  = 资格成立次数（能不能算）
    //   shadow_invocations（本对象）= 实际完成 shadow rerun 次数
    //   effective_invocations = 真实采纳且落库成功次数（§0.2.1 正常态恒 0）
    // ⛔ 本对象**不读、不写** `guardedEffectiveInvocations`（D5）。
    let guardedShadowInvocations = 0;
    const gen1SignalByCode = {};
    try {
      const sigRows = await db.query(COLLECTIONS.ML_SHADOW_SIGNAL, { date: latestDate });
      for (const s of (sigRows || [])) gen1SignalByCode[String(s.code)] = s;
    } catch (e) {
      // 信号缺失不阻断生产决策；Safety 会按「不可用」fail-closed 处理
    }
    // canary 重算所需的 V3.6.1 上下文（仅 authority>=CANARY 时才真正调用）
    // G1.1-05 / WP-G1.2 G1.2-03 / G1.3-01：Canary 组合平价 —— 科技额度按**组合总仓位**顺序累计，
    // 种子 = portfolio.tech_position（与生产 sectorUsed 完全同构），保证聚合不破 tech cap。
    // G1.3-01：**所有**科技 ETF 都推进本账本（非 Candidate 按 baseline 推进）。
    let canarySectorUsed = portfolio.tech_position != null ? portfolio.tech_position : 0;
    // G1.3-07：本轮真正执行了几次 Gen-1 反事实重算（S4 rerun）—— 用于对外状态字段
    let canaryInvocationCount = 0;
    // G1.3-11：Σ 反事实**战略目标**（信息性；**不受** cap 约束，见步进函数注释）
    let counterfactualTargetSum = 0;
    // G1.2-01/02：健康状态唯一真相 = 持久化 latch（三态读取，异常一律 fail-closed）
    let gen1GlobalGate;
    let gen1HealthState;
    try {
      gen1HealthState = await readHealthState(db, COLLECTIONS);
    } catch (e) {
      // 防御性兜底：readHealthState 内部已 fail-closed，此处同样不得返回 OK
      gen1HealthState = Object.assign(defaultHealthState(), {
        read_status: 'READ_ERROR', read_reason_code: 'HEALTH_STATE_READ_ERROR'
      });
    }
    gen1GlobalGate = healthStateToGate(gen1HealthState);
    const gen1GlobalHealth = gen1GlobalGate.latched_health;
    if (gen1GlobalGate.gate_status !== 'ACTIVE') {
      console.warn(`[GEN1-HEALTH] gate_status=${gen1GlobalGate.gate_status}`
        + ` reason=${gen1GlobalGate.read_reason_code} → allow_advisory=${gen1GlobalGate.allow_advisory}`
        + ` allow_canary=${gen1GlobalGate.allow_canary}`);
    }
    // G1-09：执行边界（恒 false；配置试图开启时产生审计记录）
    const gen1Execution = resolveExecution(merged);
    if (gen1Execution.audit) {
      console.warn(`[SECURITY] ${gen1Execution.audit.code}: ${gen1Execution.audit.message}`);
    }

    const nextPositionState = [];
    for (const p of ordered) {
      try {
        if (p.error) { results.push({ code: p.etf.code, ok: false, error: p.error }); continue; }
        if (!p.snapshot) { results.push({ code: p.etf.code, ok: false, reason: '无指标快照' }); continue; }
        const etf = p.etf;
        const today = p.today;

        // 科技 ETF：组合层分配的赛道剩余额度（防止多只同时加仓叠加突破 65% 上限）
        let sectorRemainingLimit = null;
        if (TECH_SECTORS.indexOf(etf.sector) >= 0) {
          const current = p.position.current_position || 0;
          sectorRemainingLimit = Math.max(0, effectiveTechMax - (sectorUsed - current));
        }

        // 加仓冷静期（B6：按探针的 add_mode 自适应——普通横盘 2 日 / 突破加仓 5 日）
        const probeAddMode = p.probeAddMode || '无';
        const cooldownDays = await computeCooldownDays(db, etf.code, today, merged, probeAddMode);

        // 数据完整性强制 WAIT：快照数据不完整（如抓取半包/上游缺失）时不出决策，避免用旧/残缺数据误导
        if (p.snapshot.data_complete === false) {
          const waitResult = decision.buildWaitResult(etf, p.snapshot, '数据不完整（data_complete=false），待数据补齐后重算');
          // V3.6.5 (B1)：经发布路由器写（ENFORCE ⇒ candidate；LEGACY ⇒ 旧行为）
          await v365WriteDecision(waitResult, etf.code);
          results.push({
            code: etf.code, ok: true, action: 'WAIT',
            opportunity_score: waitResult.opportunity_score,
            opportunity_grade: waitResult.opportunity_grade,
            final_target: waitResult.final_target,
            position_gap: waitResult.position_gap,
            reason: '数据不完整强制等待'
          });
          continue;
        }

        const shadowContext = { fundamental: p.fundamental, risk: p.risk, portfolio, cooldownDays, sectorRemainingLimit };
        let v38Result = null;
        let v38Status = 'DISABLED';
        if (!trendStageEnabled) {
          v38Result = decision.runDecision(etf, p.snapshot, p.posWithCore, merged, shadowContext);
          v38Status = 'AVAILABLE';
        } else if (shadowEnabled) {
          try {
            v38Result = decision.runDecision(etf, p.snapshot, p.posWithCore, merged, shadowContext);
            v38Status = 'AVAILABLE';
          } catch (error) {
            console.warn('[V38_SHADOW_FAILED]', etf.code, error.name);
            v38Result = null;
            v38Status = 'FAILED';
          }
        }

        let result = v38Result;
        let v3SlowBreakHistory = p.position.slow_break_history || [];
        // WP-G1.2 G1.2-03：Canary A/B 必须「输入完全相同，只有 advisoryStageOverride 不同」。
        // 这里在生产调用发生的那一刻把**全部**上下文冻结下来，供 canary 重算逐字段复用。
        let canaryCtx = null;

        if (runV3Path) {
          const etfBars = barsCache ? barsCache[etf.code] : null;
          const v3Portfolio = buildV3Portfolio(portfolio, v3MarketEnv);
          const v3TrendStagePersisted = p.position.trend_stage_state || {};
          const v3ShockState = p.position.shock_state || null;
          // V3.6.1 R1（缺陷 #1）：同一 trade_date 无论运行多少次，只能贡献一个交易日。
          // 受冻结锁限制，trend-stage.js（Gen-1 pipeline lock）与 decision-v3.js（V361 lock）
          // 都不得改动 ⇒ 在**未上锁的调用侧**做「按交易日幂等重放」：
          //   今日已评估过 ⇒ 把「当日起点计数器」交给引擎，重放出与当日首次运行逐字段一致的结果。
          // 变量名保持 v3TrendStageState：它必须**恰好等于**交给引擎/传给 canary 的那份状态
          // （Gen-1 census 守卫要求 canary 与生产输入同源）。
          const stagePlan = planTrendStageRunInput(v3TrendStagePersisted, p.snapshot.calc_date);
          const v3TrendStageState = stagePlan.engine_state;
          // WP-G1：缓存 canary 重算上下文（避免重复 build）
          // 注意：canary 必须与生产**输入完全相同**，故两者都使用同一个 v3TrendStageState。
          canaryCtx = {
            portfolio: v3Portfolio,
            bars: etfBars,
            trendStageState: v3TrendStageState,
            shockState: v3ShockState,
            slowBreakScores: v3SlowBreakHistory,   // ★ 生产当次实参（append 之前）
            sectorRemainingLimit
          };
          const v3Result = decisionV3.runDecision(etf, p.snapshot, p.posWithCore, merged, {
            fundamental: p.fundamental,
            risk: p.risk,
            portfolio: v3Portfolio,
            cooldownDays,
            sectorRemainingLimit,
            trendStageState: v3TrendStageState,
            shockState: v3ShockState,
            recentSlowBreakScores: v3SlowBreakHistory,
            riskEvents: p.risk.events || [],
            bars: etfBars
          });
          result = mergeShadowOutputs(v38Result, v3Result, merged, trendStageEnabled);
          const swing = etfBars ? swingHighLow(etfBars) : null;
          v3SlowBreakHistory = appendSlowBreakHistory(v3SlowBreakHistory, v3Result.slow_break_score, swing);
          // 落库时带上交易日锚点（last_evaluated_trade_date / day_start_state），
          // 使同一天反复运行幂等（见 trade-date-idempotence.js）。
          p.position.trend_stage_state = finalizeTrendStageState(
            v3Result.trend_stage_state, p.snapshot.calc_date, stagePlan
          );
          p.position.shock_state = v3Result.shock_state;
          p.position.slow_break_history = v3SlowBreakHistory;
        }

        // 更新科技赛道已用额度（本 ETF 本次的新增部分）
        // P1 回测结论：按「建议执行仓」占用（suggested_position - current）而非 final_target，
        // 避免多只科技 ETF 同时有信号时额度被目标仓占满、后续高分标的加不上（回测：被拦信号 12→0）
        // WP-G1.2：占用算法收敛为唯一的 sectorOccupation()，生产与 Canary 共用同一函数。
        if (TECH_SECTORS.indexOf(etf.sector) >= 0) {
          const current = p.position.current_position || 0;
          sectorUsed += sectorOccupation(current, result.suggested_position, result.final_target);
        }

        // 注入阶段通俗概括（来自 indicator_snapshot，供前端直接展示）
        if (p.snapshot.stage_summary) result.stage_summary = p.snapshot.stage_summary;

        // ---- WP-G1 G1-02/G1-03：Safety Core Permission（source=SAFETY_CORE）+ Canary 反事实 ----
        // 硬边界：以下字段**绝不**改写 result.final_target / final_action（生产仍为 V3.6.1）。
        const gen1Signal = gen1SignalByCode[String(etf.code)] || null;
        const baselineTarget = result.final_target;
        const baselineAction = result.final_action;
        const baselineStage = result.v361_baseline_stage || result.trend_stage_primary
          || p.snapshot.trend_stage_primary || p.snapshot.stage || null;
        // G1-06：域许可（有约束力；OUT_OF_DOMAIN → 禁止 Canary）
        const gen1Domain = evaluateDomainPermission(etf.sector, etf.code);
        // G1-05：数据健康（沿用 runGen1ShadowEod 计算的当日结果；缺失 → fail-closed）
        const gen1DataHealth = gen1Signal && gen1Signal.data_health_status
          ? { status: gen1Signal.data_health_status, reason_code: gen1Signal.data_health_reason_code || null }
          : null;
        // G1-07 / G1.2-01：运行时熔断门 —— **唯一真相**是持久化 latch（gen1GlobalGate）。
        // 绝不再用 gen1Signal.gen1_health_status 重新推导权限（那会造成「信号快照 ≫ 实时 latch」的越权）。
        const gen1SignalHealthSnapshot = gen1Signal ? (gen1Signal.gen1_health_status || null) : null;
        const gen1Gate = gen1GlobalGate;
        const gen1Params = gen1Gate.allow_gen1_timing
          ? merged
          : Object.assign({}, merged, { ml_shadow_observe: false }); // 强制 OFF → Safety 一律 BLOCK
        const gen1Permission = evaluateGen1Permission({
          params: gen1Params,
          signal: gen1Signal,
          baseline: { trend_stage_primary: baselineStage, v361_baseline_target: baselineTarget },
          risk: p.risk,
          fundamental: p.fundamental,
          snapshot: { structural_break: p.snapshot.structural_break, hard_break: p.snapshot.hard_break },
          today,
          dataHealth: gen1DataHealth,
          domainPermission: gen1Domain,
          healthGate: gen1Gate,
          signalHealthSnapshot: gen1SignalHealthSnapshot,
          // WP-G1-GE-02：Key 2/3（缺失 ⇒ effective_guarded 恒 false）
          guardedSeal
        });
        result.gen1_canary_source = 'V361_RERUN_S4';

        // ---- GE-03（设计 Gate §0.3）：P3-only guardedShadowEligible 派生 ----
        // 唯一来源 = 上面的 permission 信封（⇒ 零改动 evaluator、天然同源）。
        // ⛔ 不属于 effective_guarded 的组成项（8 项表达式不增减）；
        // ⛔ 绝不传给 Guarded Selector（其入参语义是**采纳资格**）；
        // ⛔ 不得据以推导 gen1_adopted；⛔ 不得增加 gen1_guarded_effective_invocations。
        const shadowEligibility = deriveGuardedShadowEligibility(gen1Permission);
        if (shadowEligibility.eligible) guardedShadowEligibleCount += 1;

        // ---- WP-G1-GE-02：Guarded 选择器（dormant）→ GE-03 下移 ----
        // ⚠️ GE-03：本块**下移**至"Canary 反事实（S4 rerun）"之后 —— 因为拓扑 ④（guarded V3 重跑）
        //   必须先于 ⑥（显式选择器）；而 §2.1 要求 shadow rerun **共享**既有 Canary 的 S4 rerun
        //   结果。选择器本身仍是纯函数、语义不变。见下方
        //   `const guardedSelection = selectGuardedResult({ guarded: guardedShadowResult, ... })`。
        // Canary 反事实：authority < CANARY（默认 ADVISORY）时不重算 → 生产零成本/零风险。
        // G1.2-03：必须继承生产调用的**完整** Safety context（含 slowBreak、trendStage、shock、bars、portfolio）。
        // G1.3-01：**完整组合反事实** —— 所有科技 ETF 共享同一 canary 账本与 cap（cap 优先）。
        const isTechEtf = TECH_SECTORS.indexOf(etf.sector) >= 0;
        const currentPos = p.position.current_position || 0;
        const canarySectorRemaining = counterfactualSectorRemaining({
          isTech: isTechEtf, sectorUsed: canarySectorUsed, currentPosition: currentPos,
          effectiveTechMax
        });
        let canarySuggestedPosition = null;
        // GE-03：本次 Canary 重算**实际执行的那一次 S4 rerun** 的完整结果。
        // §2.1：Guarded Shadow 与既有 Canary rerun 的 V3 输入逐项相同 ⇒ **共享**该结果，
        // ⛔ 不得为 shadow 再算第二遍（不得复制 / 改写 V3）。
        let canaryS4Rerun = null;
        const canary = buildCanaryCounterfactual({
          permission: gen1Permission,
          baseline: { stage: baselineStage, target: baselineTarget, action: baselineAction },
          recomputeCanaryTarget: (stage) => {
            if (!canaryCtx) return { target: baselineTarget, action: baselineAction };
            const c = decisionV3.runDecision(etf, p.snapshot, p.posWithCore, merged, {
              fundamental: p.fundamental, risk: p.risk, portfolio: canaryCtx.portfolio,
              cooldownDays,
              sectorRemainingLimit: canarySectorRemaining,
              trendStageState: canaryCtx.trendStageState,
              shockState: canaryCtx.shockState,
              recentSlowBreakScores: canaryCtx.slowBreakScores,
              riskEvents: p.risk.events || [], bars: canaryCtx.bars,
              advisoryStageOverride: stage
            });
            canarySuggestedPosition = c.suggested_position != null ? c.suggested_position : null;
            // GE-03：把这一次 S4 rerun 的结果留给 Guarded Shadow 共享（同一 immutable V3）
            // stage 取回调实参（= canary 的 advisoryStageOverride，当前恒为 'S4'），
            // ⛔ 不写死字面量，保证 shadow 与 canary 永远指向**同一次**重跑。
            canaryS4Rerun = { target: c.final_target, action: c.final_action, stage: stage };
            return { target: c.final_target, action: c.final_action, suggested_position: canarySuggestedPosition };
          }
        });
        canary.gen1_canary_sector_remaining = canarySectorRemaining;

        // G1.3-01：账本单步推进 —— **每个科技 ETF 都推进**（非 Candidate 按 baseline 推进）。
        // 这是复审 P0 的修复点：上一版只推进 gen1_canary_effective=true 的 ETF，
        // 导致「baseline 自加仓但无 Gen-1」的科技 ETF 漏记，后续 Candidate 获得虚假额度。
        const cfStep = stepCounterfactualLedger({
          isTech: isTechEtf,
          sectorUsed: canarySectorUsed,
          currentPosition: currentPos,
          effectiveTechMax,
          baselineTarget,
          baselineSuggested: result.suggested_position,
          canaryEffective: canary.gen1_canary_effective === true,
          canaryTarget: canary.gen1_canary_target,
          canarySuggested: canarySuggestedPosition,
          sectorRemainingLimit: canarySectorRemaining
        });
        canarySectorUsed = cfStep.nextSectorUsed;
        canary.gen1_counterfactual_target = cfStep.counterfactualTarget;
        canary.gen1_counterfactual_delta = cfStep.counterfactualDelta;
        canary.gen1_counterfactual_suggested_position = cfStep.counterfactualSuggestedPosition;
        canary.gen1_counterfactual_clamped = cfStep.clamped;
        canary.gen1_counterfactual_baseline_floor_breached = cfStep.baselineFloorBreached;
        canary.gen1_counterfactual_sector_remaining = cfStep.sectorRemainingLimit;
        canary.gen1_counterfactual_stage_changed = canary.gen1_canary_effective === true;
        if (isTechEtf) counterfactualTargetSum += cfStep.counterfactualTarget;
        if (canary.gen1_canary_effective === true) canaryInvocationCount += 1;
        if (cfStep.baselineFloorBreached) {
          console.warn(`[GEN1-CF] ${etf.code} 反事实目标 ${cfStep.counterfactualTarget}`
            + ` 低于 baseline ${baselineTarget}（共享 tech cap 优先，组合约束所致，非模型降级）`);
        }
        // ---- WP-G1-GE-02：Guarded 选择器（dormant）+ GE-03 Guarded Shadow result ----
        // 章程 §4 拓扑：① baseline V3 → ② Gen-1 合成门 → ③ effective_guarded →
        //   ④ guarded V3 重跑（GE-03）→ ⑤ V3 自算 → ⑥ 显式选择器 → ⑦ 唯一落库。
        // GE-02 只落地 ③ 与 ⑥ 的**休眠版**（guarded 结果为 null、选择器无条件返回 baseline）。
        // GE-03 补上 ④：把 guarded shadow result 交给**同一个**选择器。
        //   ⛔ 传入的是 **shadow 结果对象**，**不是** shadow 资格（设计 Gate §0.3 禁令 ③）；
        //   `effectiveGuarded` 入参语义仍是**采纳资格**（P3 恒 false ⇒ 权威来源仍为 BASELINE）。
        // §2.1 同形关系：shadow 的 S4 rerun 与既有 Canary rerun 的 V3 输入**逐项相同**
        //   （同一个 immutable V3 / 同一 stage=S4 / 同一 canaryCtx / 同一 sectorRemainingLimit）
        //   ⇒ 必须**共享同一 rerun result**，⛔ 不得重复计算两次。
        // 仅在 shadow eligibility 成立、且该次 S4 rerun 确实执行过时才认领（否则保持 null）。
        // ⛔ 不在此重算：`claimGuardedShadowResult` 只**认领**上面已算出的那一次 S4 rerun
        //   （`eligibility.eligible !== true` 或 rerun 未执行 ⇒ null，双向 fail-closed）。
        const guardedShadowResult = claimGuardedShadowResult(shadowEligibility, canaryS4Rerun);
        // GE-03（§0.2）：只有**真的认领到**那一次 S4 rerun 结果，才算一次 shadow invocation。
        // ⛔ 与 gen1_guarded_effective_invocations（真实采纳）无关；
        // ⛔ eligible 成立但 rerun 未执行 ⇒ **不**计数（与 §0.2.1 “eligible 增、invocation 不增”一致）。
        if (guardedShadowResult != null) guardedShadowInvocations += 1;
        const guardedSelection = selectGuardedResult({
          baseline: { target: baselineTarget, action: baselineAction, stage: baselineStage },
          guarded: guardedShadowResult,
          effectiveGuarded: gen1Permission.effective_guarded === true
        });
        const guardedAudit = buildGuardedAudit({
          permission: gen1Permission,
          signal: gen1Signal,
          code: etf.code,
          baseline: { target: baselineTarget, action: baselineAction, stage: baselineStage },
          selection: guardedSelection
        });
        if (guardedSelection.authoritative_source !== 'BASELINE') {
          throw new Error('[SECURITY] GE-02 selector 必须 baseline-authoritative');
        }
        if (guardedAudit.gen1_adopted === true) {
          throw new Error('[SECURITY] GE-02 不得采纳 Gen-1 候选（dormant）');
        }
        if (gen1Permission.effective_guarded === true) {
          guardedEffectiveActive = true;
          console.warn(`[GEN1-GUARDED] ${etf.code} effective_guarded=true`
            + ` selector=${guardedSelection.authoritative_source}`
            + '（GE-02 selector 休眠 ⇒ 仍按 baseline 落库；本处**不**计入采纳次数）');
        }
        // WP-G1-GE-02 复审 P1：**只有真实采纳**才 +1（selector 采用 guarded 结果且已通过
        // 上方两条 dormant 断言）。GE-02 中 `gen1_adopted` 被硬断言为 false ⇒ 本分支**不可达**，
        // 因此 `guardedEffectiveInvocations` 结构性恒为 0 —— 即使将来两把 Seal 全部满足，
        // 只要 selector 仍是 BASELINE，就不会产生「adopted=false 但 invocations=1」的审计矛盾。
        // ⛔ GE-03 的 shadow 通道**不**触碰本计数器（§0.2 / Q1 硬裁定）。
        // 采用 guarded 结果后，还须等 decision_result 成功落库才算一次真实采纳（GE-03 落实）。
        if (guardedSelection.authoritative_source === SELECTOR_SOURCE.GUARDED
          && guardedAudit.gen1_adopted === true) {
          guardedEffectiveInvocations += 1;
        }

        // G1-11 No-op 不变量：overlay 前后 final_target / final_action 必须逐字段一致
        // WP-G1-GE-02：第 4 参只带**审计字段**，硬还原与运行期断言原样保留（不得削弱）
        const noopBefore = { final_target: result.final_target, final_action: result.final_action };
        Object.assign(result, applyGen1Overlay(result, gen1Permission, canary, guardedAudit));
        const noopCheck = verifyProductionNoop(noopBefore, result);
        if (!noopCheck.ok) {
          throw new Error(`Gen-1 overlay violated production No-op: ${noopCheck.diffs.join(', ')}`);
        }

        // V3.6.5 (B1)：经发布路由器写（ENFORCE ⇒ candidate；LEGACY ⇒ 旧行为）
        if (p.position.split_revision > 0) result.account_split_revision = p.position.split_revision;
        // >>> v365-orch-zone: lifecycle_writer
        if (v365Mode === 'ENFORCE') {
          v365ReplayByCode[etf.code] = JSON.parse(JSON.stringify({
            etf, snapshot: p.snapshot, registered_position: p.position, sizing_position: p.posWithCore,
            fundamental: p.fundamental, fundamental_sources: p.fundamentalInputs, risk: p.risk,
            portfolio, cooldown_days: cooldownDays,
            sector_remaining_limit: sectorRemainingLimit,
            v361_context: canaryCtx ? { ...canaryCtx, bars: undefined } : null
          }));
          if (trendStageEnabled && v38Result) {
            result = { ...result, v38_execution: {
              suggested_position: v38Result.suggested_position ?? null,
              position_gap: v38Result.position_gap ?? null,
              binding_constraint: v38Result.binding_constraint ?? null,
              reason: v38Result.wait_reason ?? null,
              explain_chain: v38Result.explain_chain ?? []
            } };
          }
        }
        result.v38_shadow_status = v38Status;
        await v365WriteDecision(result, etf.code);
        // <<< v365-orch-zone: lifecycle_writer

        // 回写 fundamental_state（每次重算都 upsert，保证后台基本面录入即时生效）
        await db.upsert(COLLECTIONS.FUNDAMENTAL_STATE, {
          code: etf.code, f_state: p.fundamental.f_state, f_score: p.fundamental.f_score,
          detail: p.fundamental.detail || {}, updated_at: new Date()
        }, { code: etf.code });

        // >>> v365-orch-zone: account_state
        // Store the decision and slow state without writing account-owned fields.
        const positionStateWrite = {
          code: etf.code,
          suggested_core: result.core_position,
          suggested_trade: result.trade_position,
          core_ratio_grade: p.coreResolved.core_ratio_grade,
          pending_grade: p.coreResolved.pending_grade,
          pending_since: p.coreResolved.pending_since,
          core_ratio_changed_at: p.coreResolved.core_ratio_changed_at,
          trade_ratio_grade: p.coreResolved.trade_ratio_grade,
          trade_pending_grade: p.coreResolved.trade_pending_grade,
          trade_pending_since: p.coreResolved.trade_pending_since,
          trade_changed_at: p.coreResolved.trade_changed_at,
          trend_stage_state: p.position.trend_stage_state || null,
          shock_state: p.position.shock_state || null,
          slow_break_history: p.position.slow_break_history || []
        };
        if (v365Mode === 'LEGACY') {
          await db.upsert(COLLECTIONS.PORTFOLIO_POSITION, { ...positionStateWrite, updated_at: new Date() }, { code: etf.code });
        } else {
          nextPositionState.push({ code: String(etf.code), state: extractPositionState(positionStateWrite) });
        }
        // <<< v365-orch-zone: account_state

        if (runV3Path && v38Result && result.shadow_targets) {
          shadowItems.push({
            code: etf.code,
            decision: result,
            w_state: p.snapshot.w_state
          });
        }

        results.push({
          code: etf.code, ok: true, action: result.final_action,
          opportunity_score: result.opportunity_score,
          opportunity_grade: result.opportunity_grade,
          final_target: result.final_target,
          suggested_position: result.suggested_position,
          position_gap: result.position_gap
        });
      } catch (e) {
        results.push({ code: p.etf.code, ok: false, error: String(e.message || e) });
      }
    }

    // ================= V3.6.5 (B1)：Run Finality 分类 =================
    // 语义（任务书 §7）：COMPLETE / PARTIAL / FAILED + expected/success/failed/missing/publishable。
    // ⛔ 任何 PARTIAL / FAILED 均**不得**成为新的 authoritative run。
    // ⚠️ 关键：这里用**声明的 expected_codes**（5 只）而不是"实际写成功的条数"，
    //    否则"没跑到就退出"会被误判为 COMPLETE（这正是旧实现把 PARTIAL 当成功的机制）。
    const v365Finality = runIntegrity.computeFinality({
      expected_codes: v365Codes,
      results: results.reduce((acc, r) => {
        if (r && r.code != null) acc[String(r.code)] = { ok: r.ok === true };
        return acc;
      }, {})
    });

    // ---- WP-G1.3 G1.3-06/11：反事实组合账本终局断言 ----
    // 两个并行账本：productionSectorUsed（生产）vs canarySectorUsed（完整组合反事实）。
    // ★ 本账本是 **execution / intended ledger**：占用按**建议执行仓**计
    //   （occupation = max(0, min(suggested, target) - current)，与生产完全一致），
    //   因此被约束的是「建议执行到的仓位」，**不是** Σ final_target（后者可远超 cap，
    //   例：4 只各 current 10 / target 30 / suggested 15 → 账本 60 ≤ 65 而 Σ target = 105）。
    // 精确不变量：
    //   ① counterfactual_intended_tech_position <= max(起始科技仓位, cap)  —— 绝不制造**新的**超额；
    //   ② 起始仓位 <= cap（正常情况）→ <= cap（复审要求的断言）。
    // 违反即为实现缺陷：如实上报并 fail-closed（不把本轮反事实标为 active），绝不静默吞掉。
    const productionTechPosition = Math.round(sectorUsed * 1e6) / 1e6;
    const counterfactualTechPosition = Math.round(canarySectorUsed * 1e6) / 1e6;
    const techPositionSeed = portfolio.tech_position != null ? portfolio.tech_position : 0;
    const counterfactualLedgerOk = counterfactualTechPosition
      <= Math.max(techPositionSeed, effectiveTechMax) + 1e-9;
    if (!counterfactualLedgerOk) {
      console.error(`[SECURITY] GEN1_COUNTERFACTUAL_LEDGER_OVERFLOW:`
        + ` counterfactual_tech_position=${counterfactualTechPosition}`
        + ` > max(seed=${techPositionSeed}, cap=${effectiveTechMax})`);
    }
    // G1.3-07：对外状态字段（替代旧 canary_enabled 硬编码）
    const cfAuthorized = authorityAllows(gen1Authority.gen1_authority, 'CANARY_OVERRIDE');
    const cfHealthAllowed = gen1GlobalGate.allow_canary === true;
    const cfActive = cfAuthorized && cfHealthAllowed && counterfactualLedgerOk;

    // ---- WP-G1-GE-02：Guarded Effective 运行期门 + 聚合（**dormant**）----
    // 与 gen1-safety-permission 的合成**同源同规则**（health 必须显式 OK + ACTIVE），
    // 此处只做进程级上报，不构成第二套判据。
    const guardedHealthObserved = gen1GlobalGate.latched_health != null
      ? gen1GlobalGate.latched_health : null;
    const guardedEffectiveAuthorized = gen1Authority.guarded_effective_authorized === true;
    const guardedEffectiveEvidenceAllowed = guardedSeal.evidence_seal_pass === true;
    // WP-G1-GE-02 复审 P0-1：gate_status **缺失/空串/null 一律不视为 ACTIVE**（fail-closed），
    // 与 gen1-safety-permission 的 `healthGateActive` 同规则。此处只上报，不构成第二套判据。
    const guardedEffectiveHealthAllowed = String(guardedHealthObserved || '').toUpperCase() === 'OK'
      && String(gen1GlobalGate.gate_status || '').toUpperCase() === 'ACTIVE';

    // 写组合快照：snapshot_date 统一用「今天」（北京时间，组合快照时刻），
    // 与 decision_result.decision_date（数据最新日）语义分离，避免快照日期分裂。
    // total_asset = 持股市值 + 现金（现金粘在元上，不随行情改）
    const snapshotDate = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const recentSnaps = await db.query(COLLECTIONS.PORTFOLIO_SNAPSHOT, {}, {
      orderBy: [{ field: 'snapshot_date', direction: 'desc' }], limit: 30
    });
    const lastWithAsset = recentSnaps.find((s) => s.total_asset != null);
    const lastWithCash = recentSnaps.find((s) => s.cash_balance != null && !Number.isNaN(Number(s.cash_balance)));

    // 自动浮盈（2026-08-22）：TRADE_LOG 平均成本法 → 最新价市值 → 浮盈（优先于用户录入）
    const autoPnl = await computeAutoPnl(etfs);
    const userPnl = lastWithAsset && lastWithAsset.total_pnl != null ? lastWithAsset.total_pnl : null;
    const resolvedPnl = autoPnl.total_pnl != null ? autoPnl.total_pnl : userPnl;
    const seedSnap = lastWithCash || lastWithAsset;
    const cashYuan = seedSnap
      ? resolveCashYuan({
        cashBalance: lastWithCash ? lastWithCash.cash_balance : seedSnap.cash_balance,
        seedTotalAsset: lastWithAsset && lastWithAsset.total_asset != null ? lastWithAsset.total_asset : seedSnap.total_asset,
        lastHoldingsMv: snapshotHoldingsMv(seedSnap),
        currentHoldingsMv: autoPnl.total_value,
        cashDelta: 0
      })
      : null;
    const liveAsset = liveTotalAsset(autoPnl.total_value, cashYuan);
    const resolvedAsset = liveAsset != null ? liveAsset
      : (lastWithAsset && lastWithAsset.total_asset != null ? lastWithAsset.total_asset : null);

    // R3-5：决策后的「建议执行仓位」（intended_*）——按各 ETF 建议仓（suggested_position，退 final_target）
    // 与当前仓位并列，供多信号日额度占用的可解释性（grok P1-5）
    // 注意：sector 在 etf_basic 不在 portfolio_position，需从 etfs 构建映射
    const sectorMap = {};
    etfs.forEach((e) => { sectorMap[e.code] = e.sector || ''; });
    const intendedPositions = positions.map((p) => {
      const r = results.find((x) => x.code === p.code && x.ok);
      const suggested = r && r.suggested_position != null ? r.suggested_position
        : (r && r.final_target != null ? r.final_target : (p.current_position || 0));
      return { ...p, sector: sectorMap[p.code] || '', suggested_position: Math.round(suggested * 10) / 10 };
    });
    const intendedTech = intendedPositions.reduce((s, p) => {
      return TECH_SECTORS.indexOf(p.sector || '') >= 0 ? s + (p.suggested_position || 0) : s;
    }, 0);
    const intendedSemi = intendedPositions.reduce((s, p) => {
      return SEMI_SECTORS.indexOf(p.sector || '') >= 0 ? s + (p.suggested_position || 0) : s;
    }, 0);

    // 快照仓位字段用「更新后的最新 positions」重算：
    // 引擎先在各 ETF 循环内更新 portfolio_position，再写快照；而 portfolio 是运行开始时按旧 positions 计算的，
    // 直接写会与用户最新登记的当前仓位不一致（如科技仓位只算到部分 ETF）。重新读取后汇总，保证快照=实时仓位。
    const freshPositions = await db.query(COLLECTIONS.PORTFOLIO_POSITION, {});
    const freshPortfolio = await getPortfolioSummary(etfs, freshPositions, marketRegime, globalSignals, merged);
    // >>> v365-orch-zone: account_state
    const freshByCode = new Map(freshPositions.map((row) => [row.code, row]));
    // <<< v365-orch-zone: account_state

    // ---- V3.6.1 R1 只读诊断（缺陷 #7）：Market Regime 单一真相 ----
    // 事实：决策路径用 v3MarketEnv.market_regime（V3 环境引擎，runV3Path 时写回 portfolio），
    //       而本快照写入的是 freshPortfolio.market_regime = deriveMarketRegime()（V2.1 指数周线打分）。
    // 两条路径来源不同 ⇒ 同一天会有两个「市场环境」。本轮只并列诊断，不改变写入值。
    const regimeDiagnostics = (() => {
      const snapshotRegime = freshPortfolio.market_regime;
      const decisionRegime = (trendStageEnabled && v3MarketEnv && v3MarketEnv.market_regime)
        ? v3MarketEnv.market_regime
        : (portfolio ? portfolio.market_regime : null);
      const diff = diagnoseRegimeDivergence({
        decision_regime: decisionRegime,
        snapshot_regime: snapshotRegime,
        decision_source: trendStageEnabled ? 'deriveMarketEnvironmentForPortfolio' : 'deriveMarketRegime',
        snapshot_source: 'deriveMarketRegime'
      });
      const gate = diagnoseIndexStateGate(
        v3MarketEnv && v3MarketEnv.index_w_states ? v3MarketEnv.index_w_states : []
      );
      return {
        decision_market_regime: diff.decision_regime,
        market_regime_divergent: diff.divergent,
        market_regime_sources: `${diff.decision_source}|${diff.snapshot_source}`,
        w5_majority_gate_reachable: gate.w5_majority_gate_reachable,
        index_state_count: gate.index_state_count
      };
    })();

    const v365SnapshotDoc = {
      snapshot_date: snapshotDate,
      total_asset: resolvedAsset,
      cash_balance: cashYuan != null ? cashYuan : (seedSnap && seedSnap.cash_balance != null ? seedSnap.cash_balance : null),
      holdings_mv: autoPnl.total_value != null ? autoPnl.total_value : (seedSnap && seedSnap.holdings_mv != null ? seedSnap.holdings_mv : null),
      asset_source: liveAsset != null ? 'live' : (resolvedAsset != null ? 'manual' : null),
      total_pnl: resolvedPnl,
      auto_pnl: autoPnl.total_pnl != null ? autoPnl.total_pnl : null, // 自动计算值（用户可对比）
      tech_position: freshPortfolio.tech_position,
      semi_position: freshPortfolio.semi_position,
      gold_position: freshPortfolio.gold_position,
      drug_position: freshPortfolio.drug_position,
      cash_ratio: freshPortfolio.cash_ratio,
      strategic_cash: freshPortfolio.strategic_cash,
      deployable_cash: freshPortfolio.deployable_cash,
      market_regime: freshPortfolio.market_regime,
      // V3.6.1 R1 只读诊断（缺陷 #7）：decision vs snapshot regime 并列。
      // 本轮不改变 market_regime 的写入值（避免静默改变生产展示状态）。
      ...regimeDiagnostics,
      // V3.6.1 R1 只读诊断（缺陷 #3）：组合轨「本应/实际」并列。
      // ⚠️ 这些字段**不参与**决策：isV3PortfolioMode 只读 multi_etf / etf_count。
      portfolio_detected_etf_count: freshPortfolio.portfolio_detected_etf_count,
      portfolio_mode_expected: freshPortfolio.portfolio_mode_expected,
      portfolio_mode_effective: freshPortfolio.portfolio_mode_effective,
      portfolio_mode_suspected_mismatch: freshPortfolio.portfolio_mode_suspected_mismatch,
      market_score: v3MarketEnv ? v3MarketEnv.market_score : (freshPortfolio.market_score || null),
      portfolio_breadth_proxy: v3MarketEnv ? v3MarketEnv.portfolio_breadth_proxy : null,
      v3_breadth_source: v3MarketEnv ? v3MarketEnv.breadth_source : null,
      trend_stage_enabled: trendStageEnabled,
      v3_shadow_enabled: shadowEnabled,
      v3_6_1_enabled: merged.v3_6_1_enabled === true,
      v3_6_1_shadow: merged.v3_6_1_shadow === true,
      production_engine: trendStageEnabled ? shadowEngineVer : 'v3.8',
      shadow_engine: (trendStageEnabled ? (shadowEnabled ? 'v3.8' : null) : (runV3Path ? shadowEngineVer : null)),
      config_version: merged.config_version || null,
      ml_shadow_observe: merged.ml_shadow_observe === true,
      ml_fast_path_enabled: false,
      ml_challenger_model_id: merged.ml_challenger_model_id || 'HVT-A-ET-20260830',
      intended_tech_position: Math.round(intendedTech * 10) / 10,
      intended_semi_position: Math.round(intendedSemi * 10) / 10,
      // >>> v365-orch-zone: account_state
      positions: intendedPositions.map((p) => {
        const pnlInfo = autoPnl.perEtf[p.code] || {};
        const row = freshByCode.get(p.code);
        const actual = inspectAccountPosition(row);
        const shares = actual.current_position !== null && Number.isFinite(row?.shares) ? row.shares : null;
        const valued = shares > 0 && shares === pnlInfo.shares && pnlInfo.value > 0;
        return {
          code: p.code,
          position: actual.current_position,
          suggested_position: p.suggested_position,
          value: shares === 0 ? 0 : valued ? pnlInfo.value : null,
          shares,
          avg_cost: shares > 0 && shares === pnlInfo.shares && pnlInfo.avg_cost > 0 ? pnlInfo.avg_cost : null,
          pnl: shares === 0 ? 0 : valued ? pnlInfo.pnl : null,
          core: actual.core_position,
          trade: actual.trade_position
        };
      })
      // <<< v365-orch-zone: account_state
    };

    // >>> v365-orch-zone: lifecycle_writer
    // ================= V3.6.5 (B1)：fail-closed 发布门 =================
    // 语义（任务书 §8/§9）：candidate 先写；只有 **COMPLETE 且校验通过**才允许成为 authoritative。
    // ⛔ 不得出现「前三票写成功、后两票失败，最终前台看到半个 portfolio」。
    // ⚠️ ENFORCE：先写 candidate；authoritative 切换需经**单指针 CAS 提升**。
    //    ✅ 平台级 CAS 并发证据**已取得**（`docs/V365_PLATFORM_CAS_EVIDENCE.md`；
    //       `CAS_EVIDENCE.platform_single_document_cas_verified === true`）⇒ `promotionAllowed() === true`。
    //    ⚠️ 但 RDE 侧**尚未接线**提升调用（OD-3 属 WP-RH2/R2-c）⇒ 当前实际仍是 "candidate 已写、指针未切"。
    // Authoritative run objects share the calendar-resolved trade date. The
    // legacy snapshot keeps its wall-clock date; never mutate that object or
    // substitute observed/max input dates for the calendar authority.
    const v365PublishPortfolioDoc = v365Mode === 'ENFORCE'
      ? { ...v365SnapshotDoc, snapshot_date: v365Envelope.expected_trade_date }
      : v365SnapshotDoc;
    const v365PortfolioPublish = (v365Finality.status === runIntegrity.RUN_STATUS.COMPLETE)
      ? await v365WritePortfolio(v365PublishPortfolioDoc, v365PublishPortfolioDoc.snapshot_date)
      : {
        created: false, skipped: true,
        reason: 'run_not_complete:' + v365Finality.status
      };

    // ================= R2-c（OD-3 A）：接线 publishCandidateFirst =================
    // 复用**已被测试覆盖**的编排函数（⛔ 不复制协议）：
    //   candidate → manifest → 回读 → 分类 → 校验 → **CAS 提升**
    // ⚠️ 必须传**决策文档本体**（`decisions`）：函数写入时做 `calc_date` 归一；
    //    ⛔ 若只让它回读，读回的文档缺 `calc_date` ⇒ 被 mixed-date gate 判失败 ⇒ 永不能提升。
    let v365PublishResult = null;
    let v365HistoryRow = null;
    if (v365Mode === 'ENFORCE') {
      const v365Scope = publishStore.POINTER_SCOPE_PRODUCTION;
      // revision = **逻辑单调时钟**（promotion **前** pointer.revision + 1）⇒ 过 NON_MONOTONIC_REVISION 门
      const v365Revision = (v365PinnedPointer && Number.isFinite(Number(v365PinnedPointer.revision))
        ? Number(v365PinnedPointer.revision) : 0) + 1;
      let v365BuildSource = null;
      try { v365BuildSource = JSON.parse(fs.readFileSync(path.join(__dirname,'RELEASE_SOURCE.json'),'utf8')); }
      catch (e) { /* source-only packages report unknown commit, never a guessed one */ }
      // DEFAULT_PARAMS is the strategy allowlist. Admin sessions and passwords share param_config.
      const strategyParams = Object.fromEntries(
        Object.keys(DEFAULT_PARAMS)
          .filter((key) => Object.prototype.hasOwnProperty.call(merged, key))
          .map((key) => [key, merged[key]])
      );
      const replay = JSON.stringify({
        schema: 1, basis: 'CORE_STRATEGY_INPUTS', strategy_revision: decisionV3.strategyRevision, captured_at: new Date(startedAt).toISOString(),
        expected_trade_date: v365ExpectedDate, config_version: version, strategy_params: strategyParams,
        global_signals: globalSignals, global_source_windows: globalInputs,
        market: v3MarketEnv, market_sources: marketInputs,
        series_columns: ['trade_date', 'source', 'open', 'high', 'low', 'close', 'volume'],
        series: Object.fromEntries([...v365DailyInputs].map(([code, input]) => [code, input.bars.map(dailyBarValues)])),
        engine_position_state: {
          version: 1,
          parent_run_id: v365PinnedPointer ? v365PinnedPointer.run_id : null,
          rows: nextPositionState
        },
        decisions: v365ReplayByCode
      });
      const v365Manifest = {
        run_id: v365EngineRunIdBase,
        revision: v365Revision,
        expected_trade_date: v365Envelope.expected_trade_date,
        expected_codes: v365Codes.slice(),
        core_daily_inputs: Object.fromEntries([...v365DailyInputs].map(([code, input]) => [code, input.evidence])),
        input_hash: 'engine:' + v365EngineRunIdBase,
        input_hash_basis: 'LEGACY_RUN_IDENTITY',
        input_context_sha256: v365Envelope.input_hash,
        core_replay_ref: replayRecordId(v365EngineRunIdBase),
        core_replay_sha256: dailySha(replay),
        strategy_revision: decisionV3.strategyRevision,
        engine_version: runIntegrity.ENGINE_VERSION,
        strategy_version: trendStageEnabled ? resolveShadowEngineVersion(merged) : 'v3.8',
        source_commit: v365BuildSource && !v365BuildSource.source_dirty && /^[a-f0-9]{40}$/.test(v365BuildSource.source_commit || '') ? v365BuildSource.source_commit : null,
        status: 'CALCULATING',
        created_at: new Date().toISOString()
      };
      try {
        v365PublishResult = await runIntegrity.publishCandidateFirst({
          store: v365Store,
          scope: v365Scope,
          manifest: v365Manifest,
          expected_codes: v365Codes.slice(),
          decisions: v365CandidateDocs,
          replay_json: replay,
          portfolio: v365Finality.publishable ? v365PublishPortfolioDoc : null,
          expected_pointer: v365PinnedPointer,
          allowPromotion: v365Finality.publishable && runIntegrity.promotionAllowed()
        });
      } catch (e) {
        v365PublishResult = { promoted: false, cas_reason: null, publish_error: String(e.message || e) };
      }

      // ================= R2-d（OD-2 时序）：run_history **单次写入** =================
      // ⛔ 时序硬约束（WP-RH2 §8 条不变量）：
      //    candidate → manifest/finality → **CAS promotion attempt** → **本次写入**；
      //    ⛔ 严格禁止 `run_history append → CAS promotion`（否则 CAS 失败会留下"从未成为 active"的伪历史）。
      // ✅ CAS **rejected 也留痕**（`promoted:false` + `cas_reason`）—— OD-2 Reason ③ 明确要求。
      // ✅ `promoted_at` **仅**在真实 promotion 成功时写入。
      // ⛔ 严格 append-only：同 run_id 已存在 ⇒ **不更新**（retry 幂等；`uk_run_id` 兜底 fail-closed）。
      const v365Plan = (v365PublishResult && v365PublishResult.plan) || {};
      const v365Now = new Date().toISOString();
      v365HistoryRow = {
        run_id: v365Manifest.run_id,
        scope: v365Scope,
        expected_trade_date: v365Manifest.expected_trade_date,
        revision: v365Manifest.revision,
        status: (v365PublishResult && v365PublishResult.finality
          && v365PublishResult.finality.status) || v365Finality.status,
        engine_version: runIntegrity.ENGINE_VERSION,
        input_hash: v365Manifest.input_hash,
        input_context_sha256: v365Manifest.input_context_sha256,
        core_replay_sha256: v365Manifest.core_replay_sha256,
        source_commit: v365Manifest.source_commit,
        expected_codes: v365Manifest.expected_codes,
        decision_count: v365CandidateDocs.length,
        portfolio_present: v365SnapshotDoc != null,
        // ✅ 来自 promotion **前**的实际 active pointer（由 planPointerPromotion 依 current 计算）
        supersedes_run_id: v365Plan.supersedes_run_id != null ? v365Plan.supersedes_run_id : null,
        // ✅ RH3：**同一交易日** supersede 标记（R4「必须显式可追溯」）—— 取自 promotion 前的 plan，
        //    ⛔ 非事后推断；与 `supersedes_run_id` **同源** ⇒ 二者不可互相矛盾。
        same_trade_date_supersede: v365Plan.same_trade_date_supersede === true,
        // ✅ RH3：由 pointer 提升**前**的 active run（`next_pointer.promoted_from_run_id` 同源）
        promoted_from_pointer_run_id: (v365Plan.next_pointer
          && v365Plan.next_pointer.promoted_from_run_id != null)
          ? v365Plan.next_pointer.promoted_from_run_id : null,
        promoted: v365PublishResult ? v365PublishResult.promoted === true : false,
        promoted_at: (v365PublishResult && v365PublishResult.promoted === true) ? v365Now : null,
        promoted_from_run_id: v365PublishResult && v365PublishResult.previous_run_id != null
          ? v365PublishResult.previous_run_id : null,
        // ✅ RH3：CAS 写后独立回读一致性（CAS-7）。⛔ 仅提升成功时有意义，否则 null。
        read_after_write_consistent: (v365PublishResult && v365PublishResult.promoted === true)
          ? (v365PublishResult.read_after_write_consistent === true) : null,
        cas_reason: v365PublishResult && v365PublishResult.cas_reason != null
          ? v365PublishResult.cas_reason : null,
        created_at: v365Now
      };
      try {
        const v365HistoryColl = runIntegrity.V365_COLLECTIONS.RUN_HISTORY;
        const v365Dup = await db.query(v365HistoryColl, { run_id: v365HistoryRow.run_id }, { limit: 1 })
          .catch(() => []);
        if (!v365Dup || !v365Dup.length) {
          await db.getCollection(v365HistoryColl).add(v365HistoryRow);
        }
      } catch (e) {
        // fail-open：history 写失败**不得**影响已完成的 promotion（指针已切，回滚反而会让读者 fail-closed）
        // ⚠️ 该失败必须可见 ⇒ 记入 runtimeStatus 的 v365_history_write_error（telemetry zone）
        v365HistoryWriteError = String(e.message || e);
      }
    }

    // <<< v365-orch-zone: lifecycle_writer
    let shadowLog = null;
    if (shadowEnabled && shadowItems.length) {
      shadowLog = buildShadowDailyEntry({
        snapDate: latestDate || snapshotDate,
        trendStageEnabled,
        shadowEnabled,
        items: shadowItems,
        meta: {
          v3_6_1_enabled: merged.v3_6_1_enabled === true,
          v3_6_1_shadow: merged.v3_6_1_shadow === true,
          // 三个版本概念严格区分（杜绝 shadow log 各说一套）：
          //   production_engine = 生产引擎；shadow_engine = 影子引擎；decision_engine = V3 决策引擎
          production_engine: trendStageEnabled ? shadowEngineVer : 'v3.8',
          shadow_engine: (trendStageEnabled ? (shadowEnabled ? 'v3.8' : null) : (runV3Path ? shadowEngineVer : null)),
          decision_engine: shadowEngineVer,
          config_version: merged.config_version || null,
          stage_engine: merged.v3_6_persistence ? 'v3.6' : (merged.v3_5_enabled ? 'v3.5' : 'v3'),
          s5_downside: merged.v3_6_1_s5_downside === true,
          post_s5_recovery: merged.v3_6_2_post_s5_s4_grace === true
            || merged.v3_6_3_adaptive_post_s5_grace === true
        }
      });
      try {
        await db.upsert(COLLECTIONS.SHADOW_V3_LOG, { ...shadowLog, run_id: v365EngineRunIdBase }, { snap_date: shadowLog.snap_date });
      } catch (error) {
        console.warn('[V38_SHADOW_LOG_FAILED]', error.name);
      }
    }

    // V4.0 ML Gen-1：仅观察元数据。Fast Path 硬关，不得改 final_target。
    const mlShadowObserve = merged.ml_shadow_observe === true;
    const mlFastPathEnabled = merged.ml_fast_path_enabled === true;
    const mlModelId = merged.ml_challenger_model_id || 'HVT-A-ET-20260830';
    const productionEngine = trendStageEnabled ? shadowEngineVer : 'v3.8';
    const shadowEngine = (trendStageEnabled ? (shadowEnabled ? 'v3.8' : null) : (runV3Path ? shadowEngineVer : null));
    // ---- GE-03（§0.2.1）shadow 计数器不变量（正常态）----
    //   eligible_count >= shadow_invocations >= 0
    // 结构保证：shadow_invocations 只在 eligibility 成立**且**该次 S4 rerun 确实执行时 +1
    //   ⇒ 每一次 invocation 必然先贡献 1 次 eligibility；
    // ⛔ 反向不成立（允许 eligible 增而 invocation 不增：rerun 未执行 / fail-closed）。
    // ⛔ 本断言**不涉及** gen1_guarded_effective_invocations（采纳口径，不得与 shadow 计数混用）。
    if (!(guardedShadowInvocations >= 0 && guardedShadowEligibleCount >= guardedShadowInvocations)) {
      throw new Error('[GEN1-SHADOW] shadow 计数不变量被破坏：'
        + ` eligible_count=${guardedShadowEligibleCount} / shadow_invocations=${guardedShadowInvocations}`);
    }
    const mlMeta = {
      enabled: mlShadowObserve,          // Shadow 观察开
      effective: false,                  // 明确：无生产写权限（即使误开 fast_path）
      observe: mlShadowObserve,
      fast_path_enabled: false,          // 强制 OFF
      model_id: mlModelId,
      bundle_id: merged.ml_shadow_bundle_id || 'shadow-bundle-v1',
      gen1_frozen: merged.ml_gen1_frozen !== false,
      engine_version: productionEngine,  // 与生产引擎同源，不再硬编码
      // WP-G1：权限状态机 + Safety Core 许可来源 + Canary 通路状态（默认 path ready / off）
      gen1_authority: gen1Authority.gen1_authority,
      gen1_authority_label: gen1Authority.label,
      permission_source: 'SAFETY_CORE',
      production_write: false,
      auto_execution: false,
      // G1.3-07：不再用含混的 canary_enabled / fast_path_enabled 表达反事实通路，拆成四个显式字段
      counterfactual_canary_authorized: cfAuthorized,
      counterfactual_canary_health_allowed: cfHealthAllowed,
      counterfactual_canary_active: cfActive,
      counterfactual_canary_invocations: canaryInvocationCount,
      production_fast_path_enabled: false,
      canary_path_ready: true,        // 代码层能力就绪（与权限状态解耦）
    // G1.3-06：两条并行账本终局（cap 约束下的组合反事实）
    // G1.3-11：命名精确化 —— `intended` 才是准确名称（账本按**建议执行仓**占用，
    //   不是 Σ final_target）。旧名 gen1_counterfactual_tech_position 保留为等价别名（向后兼容）。
    gen1_production_tech_position: productionTechPosition,
    gen1_counterfactual_intended_tech_position: counterfactualTechPosition,
    gen1_counterfactual_tech_position: counterfactualTechPosition,
    gen1_counterfactual_tech_seed: techPositionSeed,
    gen1_counterfactual_tech_cap: effectiveTechMax,
    gen1_counterfactual_ledger_ok: counterfactualLedgerOk,
    // 信息性：Σ 反事实战略目标（**不受 cap 约束**，不得用作 cap 合规证据）
    gen1_counterfactual_target_sum: Math.round(counterfactualTargetSum * 1e6) / 1e6,
    // WP-G1-GE-02：Guarded Effective（dormant）—— 审计字段；**不含**任何生产写权限语义
    gen1_guarded_effective_authorized: guardedEffectiveAuthorized,
    gen1_guarded_effective_evidence_allowed: guardedEffectiveEvidenceAllowed,
    gen1_guarded_effective_health_allowed: guardedEffectiveHealthAllowed,
    gen1_guarded_effective_active: guardedEffectiveActive,
    gen1_guarded_effective_invocations: guardedEffectiveInvocations,
    gen1_guarded_shadow_eligible_count: guardedShadowEligibleCount,
    gen1_guarded_shadow_invocations: guardedShadowInvocations,
    gen1_guarded_freeze_seal_status: guardedSeal.freeze_seal_status,
    gen1_guarded_freeze_seal_reason_code: guardedSeal.freeze_seal_reason_code,
    gen1_guarded_evidence_seal_status: guardedSeal.evidence_seal_status,
    gen1_guarded_evidence_seal_reason_code: guardedSeal.evidence_seal_reason_code,
    gen1_guarded_evidence_independent_events: guardedSeal.evidence_independent_events,
    gen1_guarded_selector_source: 'BASELINE',
    gen1_guarded_contract_version: guardedSeal.contract_version,
      note: mlFastPathEnabled
        ? 'ml_fast_path_enabled ignored while Gen-1 in SHADOW; production stays V3.6.1'
        : 'ML observing only — no authority to change production decisions'
    };

    // 运行状态单一真相：前后端 / shadow log 统一读这个对象，禁止再凭 VERSION.txt / 硬编码各说一套。
    // >>> v365-orch-zone: telemetry
    // ---- OD-6 批2：派生字段（⛔ 不改旧字段值；旧字段另标 DEPRECATED）----
    // `promotion_allowed` 由 `CAS_EVIDENCE` 派生（平台 CAS 已 CLOSED ⇒ true）；
    // `promotion_skipped_reason` 改为**派生**：无跳过时 `null` ⇒ 与 `promotion_allowed` 不再自相矛盾。
    const v365PromotionAllowed = runIntegrity.promotionAllowed();
    const v365PromotionSkippedReason = v365PromotionAllowed
      ? null
      : 'ATOMIC_PROMOTION_BLOCKED:platform_cas_unverified';
    // `authoritative_publish_status`：**反映真相**（发布与否取决于指针是否提升，⛔ 不由 mode 推断）。
    // ✅ R2-c（OD-3 接线）已落地 ⇒ 读取**真实提升结果**：
    //    `null`            = 非 ENFORCE（LEGACY 直写路径，无 candidate/promotion 语义）
    //    'PROMOTED'        = CAS 提升成功（含 ALREADY_ACTIVE 幂等）⇒ 该 run 即 authoritative
    //    'NOT_PROMOTED'    = 已尝试/未尝试，但指针未切 ⇒ 仍 **非** authoritative
    //    'PROMOTION_FAILED'= 提升过程抛错（指针状态不确定，⛔ 不得当作已发布）
    const v365AuthoritativePublishStatus = v365Mode !== 'ENFORCE'
      ? null
      : (v365PublishResult == null ? 'NOT_PROMOTED'
        : (v365PublishResult.publish_error != null ? 'PROMOTION_FAILED'
          : (v365PublishResult.promoted === true ? 'PROMOTED' : 'NOT_PROMOTED')));

    const runtimeStatus = {
      key: 'runtime-status',
      production_engine: productionEngine,
      shadow_engine: shadowEngine,
      decision_engine: shadowEngineVer,
      stage_engine: merged.v3_6_persistence ? 'v3.6' : (merged.v3_5_enabled ? 'v3.5' : 'v3'),
      ml_model_id: mlModelId,
      // WP-G1-GE-02（章程 §6.3）：`ml_effective` 降级为 legacy/summary alias，
      // **单向**派生自 gen1_guarded_effective_active；严禁反向派生。
      // GE-02 及线上现状下该值恒为 false（与旧硬编码 false 逐字节一致）。
      ml_effective: guardedEffectiveActive,
      ml_advisory_enabled: merged.ml_advisory_enabled !== false,
      // G1-09：自动执行永久硬关 —— 即使数据库 ml_execution_enabled=true 亦不得开启
      ml_execution_enabled: gen1Execution.execution_enabled,
      gen1_execution_label: gen1Execution.label,
      gen1_broker_wired: gen1Execution.broker_wired,
      gen1_execution_audit: gen1Execution.audit || null,
      // G1-01：Gen-1 权限状态机（单一真相；production_write / auto_execution 恒 false）
      gen1_authority: gen1Authority.gen1_authority,
      gen1_authority_label: gen1Authority.label,
      gen1_production_write: false,
      gen1_auto_execution: false,
      gen1_safety_source: 'SAFETY_CORE',
      // G1-07 / WP-G1.2 G1.2-01/02：运行时健康状态 + 熔断门（唯一真相 = 持久化 latch）
      gen1_health_status: gen1GlobalHealth,
      gen1_health_label: gen1GlobalGate.label,
      gen1_health_source: gen1GlobalGate.source || 'GEN1_HEALTH_STATE_LATCH',
      gen1_health_gate_status: gen1GlobalGate.gate_status || 'ACTIVE',
      gen1_health_read_reason_code: gen1GlobalGate.read_reason_code || null,
      gen1_health_manual_review_required: gen1GlobalGate.manual_review_required === true,
      gen1_health_economic_status: gen1GlobalGate.economic_health || 'PENDING',
      gen1_allow_advisory: gen1GlobalGate.allow_advisory,
      gen1_allow_canary: gen1GlobalGate.allow_canary,
      // G1.3-06/07：反事实通路状态（拆成显式字段，替代含混的 canary_enabled）
      gen1_counterfactual_canary_authorized: cfAuthorized,
      gen1_counterfactual_canary_health_allowed: cfHealthAllowed,
      gen1_counterfactual_canary_active: cfActive,
      gen1_counterfactual_canary_invocations: canaryInvocationCount,
      gen1_production_fast_path_enabled: false,
      // G1.3-06/11：两条并行账本终局 —— intended 为精确名称（账本按建议执行仓占用）
      gen1_production_tech_position: productionTechPosition,
      gen1_counterfactual_intended_tech_position: counterfactualTechPosition,
      gen1_counterfactual_tech_position: counterfactualTechPosition,
      gen1_counterfactual_tech_seed: techPositionSeed,
      gen1_counterfactual_tech_cap: effectiveTechMax,
      gen1_counterfactual_ledger_ok: counterfactualLedgerOk,
      gen1_counterfactual_target_sum: Math.round(counterfactualTargetSum * 1e6) / 1e6,
      // WP-G1-GE-02：Guarded Effective 运行状态（章程 §6.2 五字段 + 封印可观测字段）
      // ⚠️ 这些字段**不代表**生产写权限；`gen1_production_write` / `gen1_auto_execution` 仍恒 false。
      gen1_guarded_effective_authorized: guardedEffectiveAuthorized,
      gen1_guarded_effective_evidence_allowed: guardedEffectiveEvidenceAllowed,
      gen1_guarded_effective_health_allowed: guardedEffectiveHealthAllowed,
      gen1_guarded_effective_active: guardedEffectiveActive,
      // 本轮真实采纳次数（GE-02 selector 休眠 ⇒ 恒 0；跨轮累计口径待 GE-03 落库）
      gen1_guarded_effective_invocations: guardedEffectiveInvocations,
      // GE-03：本轮 shadow eligibility 计数（⛔ 不是采纳次数 / 不是 evidence 事件）
      gen1_guarded_shadow_eligible_count: guardedShadowEligibleCount,
      // GE-03（§0.2.1）不变量：eligible_count >= shadow_invocations >= 0（下方有运行期硬断言）
      gen1_guarded_shadow_invocations: guardedShadowInvocations,
      gen1_guarded_freeze_seal_status: guardedSeal.freeze_seal_status,
      gen1_guarded_freeze_seal_reason_code: guardedSeal.freeze_seal_reason_code,
      gen1_guarded_evidence_seal_status: guardedSeal.evidence_seal_status,
      gen1_guarded_evidence_seal_reason_code: guardedSeal.evidence_seal_reason_code,
      gen1_guarded_evidence_independent_events: guardedSeal.evidence_independent_events,
      gen1_guarded_selector_source: 'BASELINE',
      gen1_guarded_contract_version: guardedSeal.contract_version,
      ml_gen1_frozen: merged.ml_gen1_frozen !== false,
      ml_shadow_observe: mlShadowObserve,
      trend_stage_enabled: trendStageEnabled,
      v3_6_1_enabled: merged.v3_6_1_enabled === true,
      v3_6_1_shadow: merged.v3_6_1_shadow === true,
      v3_shadow_enabled: shadowEnabled,
      config_version: merged.config_version || null,
      // ---- V3.6.5 (B1) run 完整性 telemetry（**只读字段**，不参与任何决策计算）----
      v365_mode: v365Mode,
      v365_run_integrity: runIntegrity.buildRunTelemetry({
        envelope: v365Envelope,
        gate: v365Gate,
        finality: v365Finality,
        engine_run_id: v365EngineRunIdBase,
        pipeline: {
          pipeline_run_id: v365Inbound.pipeline_run_id,
          attempt: v365Inbound.attempt,
          origin: v365Inbound.origin,
          transport_status: runIntegrity.TRANSPORT_STATUS.CALL_RETURNED,
          business_status: v365Finality.status === runIntegrity.RUN_STATUS.COMPLETE
            ? runIntegrity.BUSINESS_STATUS.COMPLETE
            : runIntegrity.BUSINESS_STATUS.PARTIAL
        }
      }),
      v365_finality_status: v365Finality.status,
      // ⚠️ DEPRECATED（OD-6 批2）：按 `mode !== 'ENFORCE'` 推断"已发布" —— **推理链错误**
      //    （发布与否取决于**指针是否提升**）。⛔ 值**未改**（保历史兼容）；请改用下行派生字段。
      v365_authoritative_published: v365Mode !== 'ENFORCE',
      /** 派生：反映真相（null=LEGACY / PROMOTED / NOT_PROMOTED / PROMOTION_FAILED） */
      v365_authoritative_publish_status: v365AuthoritativePublishStatus,
      /** R2-c：CAS 提升是否**被尝试**（区分"未尝试"与"尝试被拒"） */
      v365_promotion_attempted: v365Mode === 'ENFORCE' && v365PublishResult != null
        ? v365PublishResult.promotion_attempted === true : null,
      /** R2-c：结构化 CAS 拒因（STALE_EXPECTED_POINTER / NON_MONOTONIC_REVISION / …）；无拒因 ⇒ null */
      v365_cas_reason: v365Mode === 'ENFORCE' && v365PublishResult != null
        && v365PublishResult.cas_reason != null ? String(v365PublishResult.cas_reason) : null,
      /** R2-d：**唯一** history row 的写入结果（'ok' / 'failed' / null=非 ENFORCE） */
      v365_history_status: v365Mode !== 'ENFORCE' ? null
        : (v365HistoryRow == null ? 'not_written'
          : (v365HistoryWriteError == null ? 'ok' : 'failed')),
      /** R2-d：history 写失败原因（⛔ 不得静默 —— 失败必须可见；成功 ⇒ null） */
      v365_history_write_error: v365HistoryWriteError,
      decision_date: snapshotDate,
      updated_at: new Date().toISOString()
    };
    await db.upsert(COLLECTIONS.RUNTIME_STATUS, runtimeStatus, { key: 'runtime-status' });
    // <<< v365-orch-zone: telemetry

    // >>> v365-orch-zone: telemetry
    return {
      ok: true,
      version,
      decision_date: snapshotDate,
      duration_ms: Date.now() - startedAt,
      production_engine: productionEngine,
      shadow_engine: shadowEngine,
      // ---- V3.6.5 (B1)：run 完整性对外声明（新增；既有字段语义未变）----
      // ⚠️ 诚实边界：ENFORCE 下 candidate 已写，authoritative 是否发布取决于**指针是否提升**。
      //    ✅ 平台 CAS 证据已 CLOSED ⇒ `promotionAllowed() === true`（不再被平台条件阻塞）。
      //    ⚠️ RDE 侧提升调用**尚未接线**（OD-3 / WP-RH2 R2-c）⇒ 当前为 "CANDIDATE_ONLY_NOT_PROMOTED"。
      //    ⚠️ 下方 `v365_authoritative_published` / `authoritative_published` 为 **DEPRECATED**：
      //       它们按 `mode !== 'ENFORCE'` 推断"已发布"，**推理链错误**（发布与否取决于指针）；
      //       ⛔ 值**未改**（保历史兼容）；请改用 `authoritative_publish_status`（派生）。
      v365: {
        mode: v365Mode,
        engine_version: runIntegrity.ENGINE_VERSION,
        input_contract_version: runIntegrity.INPUT_CONTRACT_VERSION,
        run_integrity: runIntegrity.buildRunTelemetry({
          envelope: v365Envelope,
          gate: v365Gate,
          finality: v365Finality,
          engine_run_id: v365EngineRunIdBase,
          pipeline: {
            pipeline_run_id: v365Inbound.pipeline_run_id,
            attempt: v365Inbound.attempt,
            origin: v365Inbound.origin,
            transport_status: runIntegrity.TRANSPORT_STATUS.CALL_RETURNED,
            business_status: v365Finality.status === runIntegrity.RUN_STATUS.COMPLETE
              ? runIntegrity.BUSINESS_STATUS.COMPLETE
              : runIntegrity.BUSINESS_STATUS.PARTIAL
          }
        }),
        expected_count: v365Finality.expected_count,
        success_count: v365Finality.success_count,
        failed_count: v365Finality.failed_count,
        failed_codes: v365Finality.failed_codes,
        missing_codes: v365Finality.missing_codes,
        publishable: v365Finality.publishable && v365Gate.publishable,
        // ⚠️ DEPRECATED（OD-6 批2）：同上，按 mode 推断发布状态 —— 推理链错误。⛔ 值**未改**。
        authoritative_published: v365Mode !== 'ENFORCE',
        /** 派生：反映真相 */
        authoritative_publish_status: v365AuthoritativePublishStatus,
        candidate_codes: v365CandidateCodes.slice(),
        portfolio_publish: v365PortfolioPublish,
        promotion_allowed: v365PromotionAllowed,
        // ✅ OD-6 批2：改为**派生**（无跳过时 null）⇒ 与 promotion_allowed 不再自相矛盾
        promotion_skipped_reason: v365PromotionSkippedReason,
        // R2-c/R2-d：提升结果 + history 写入可见性（⛔ 不得静默）
        promotion_attempted: v365PublishResult ? v365PublishResult.promotion_attempted === true : false,
        promoted: v365PublishResult ? v365PublishResult.promoted === true : false,
        cas_reason: v365PublishResult && v365PublishResult.cas_reason != null
          ? v365PublishResult.cas_reason : null,
        run_history: v365HistoryRow ? {
          run_id: v365HistoryRow.run_id,
          revision: v365HistoryRow.revision,
          supersedes_run_id: v365HistoryRow.supersedes_run_id,
          promoted: v365HistoryRow.promoted,
          promoted_at: v365HistoryRow.promoted_at
        } : null,
        history_write_error: v365HistoryWriteError
      },
      config_version: merged.config_version || null,
      v3_6_1_enabled: merged.v3_6_1_enabled === true,
      v3_6_1_shadow: merged.v3_6_1_shadow === true,
      ml_shadow: mlMeta,
      // WP-G1-GE-02：legacy alias ← gen1_guarded_effective_active（单向派生，见章程 §6.3）
      ml_effective: guardedEffectiveActive,
      results,
      shadow_log: shadowLog ? {
        snap_date: shadowLog.snap_date,
        diverge_count: shadowLog.diverge_count,
        aggressive_divergence_count: shadowLog.aggressive_divergence_count,
        summary: summarizeEntry(shadowLog)
      } : null
    };
    // <<< v365-orch-zone: telemetry
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
};
