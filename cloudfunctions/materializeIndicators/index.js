/**
 * 云函数：materializeIndicators —— 物化周线 + 指标快照
 * 触发：链式（fetchDailyData 完成后）+ 定时 dailyPipeline-0800 兜底
 * 流程：读 etf_daily + param_config → indicators.computeSnapshot → 写 etf_weekly + indicator_snapshot
 *       → 链式 runDecisionEngine
 */

'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const db = require('./common/utils/db');
const indicators = require('./common/utils/indicators');
const { readCoreDailySeries } = require('./common/utils/core-daily-input');
const { COLLECTIONS, DEFAULT_PARAMS } = require('./common/constants');
// V3.6.5 (B1 / P-4)：pipeline correlation 契约（**纯函数**；不改控制流、不加 retry、不改 timeout）
const pipelineCorrelation = require('./common/utils/pipeline-correlation.js');
// O-2 修复（2026-10-06）：交易日权威判定（canonical calendar，纯函数模块）
const cnTradingCalendar = require('./common/utils/cn-trading-calendar.js');

const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });

/** 合并运行时参数（param_config 覆盖默认值） */
function mergeParams(params) {
  const merged = { ...DEFAULT_PARAMS };
  Object.keys(params || {}).forEach((k) => { merged[k] = params[k]; });
  if (params && params.opportunity_weights) merged.opportunity_weights = params.opportunity_weights;
  return merged;
}

/** 读取 ETF 日线，保留源和定稿元数据供正式输入门检验。 */
async function getDailyBars(code) {
  const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
    orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 400
  });
  return rows;
}

/** 物化单只 ETF 的周线（P2-3：增量写入——最近 4 周全量刷新，历史周线仅补缺失，避免每次全量重写） */
async function materializeWeekly(code, dailyBars, params) {
  const weeklyBars = indicators.buildWeekly(dailyBars);
  const withInd = indicators.calcWeeklyIndicators(weeklyBars);

  // 查询已有周线（增量依据：历史周线数据固定，只有最近几周可能变化）
  // P1-3 修复（2026-08-22）：按 week_end_date 升序排序，确保 lastConfirmedState 是真正最新一根
  // （原查询无 orderBy，db 返回顺序不保证，防抖可能读到旧周状态）
  const existingRows = await db.query(COLLECTIONS.ETF_WEEKLY, { code }, {
    projection: { week_end_date: 1, w_state: 1 }, limit: 500,
    orderBy: [{ field: 'week_end_date', direction: 'asc' }]
  }).catch(() => []);
  const existingDates = new Set(existingRows.map((r) => r.week_end_date));
  // 上一根已确认的周线状态（用于最新周防抖）
  const lastConfirmedState = existingRows.length ? existingRows[existingRows.length - 1].w_state : null;

  let written = 0;
  for (let i = 0; i < withInd.length; i++) {
    const w = withInd[i];
    // 最近 4 周始终刷新（buildWeekly 短周合并可能改变最近周线）；更早的仅补缺失
    const isRecent = i >= withInd.length - 4;
    if (!isRecent && existingDates.has(w.week_end_date)) continue;
    // 每根周线用截至当周的数据独立计算 w_state（避免用当前 wState 覆盖全部历史）
    let weekWState = indicators.detectWState(withInd.slice(0, i + 1), params).state;
    // P2 W 状态确认期（防边界抖动）：最新一根周线需连续 2 根同状态才确认切换，
    // 否则沿用上一根已确认状态——避免「差一周数据结论就翻」（claude/grok 回测诊断）
    if (i === withInd.length - 1 && lastConfirmedState && lastConfirmedState !== weekWState) {
      const prevRaw = withInd.length >= 2
        ? indicators.detectWState(withInd.slice(0, withInd.length - 1), params).state
        : null;
      if (prevRaw !== weekWState) {
        weekWState = lastConfirmedState; // 未连续确认 → 保持原状态
      }
    }
    await db.upsert(COLLECTIONS.ETF_WEEKLY, {
      code,
      week_end_date: w.week_end_date,
      open: w.open, high: w.high, low: w.low, close: w.close, volume: w.volume,
      ma20w: w.ma20w, ma60w: w.ma60w,
      ma20w_slope: w.ma20w_slope, ma60w_slope: w.ma60w_slope,
      w_state: weekWState
    }, { code, week_end_date: w.week_end_date });
    written += 1;
  }
  return written;
}

exports.main = async (event = {}, context = {}) => {
  const startedAt = Date.now();
  const calendar = cnTradingCalendar.loadRepoCalendar();
  const authority = cnTradingCalendar.resolveExpectedTradeDate(new Date(startedAt), calendar);

  // ---- O-2 修复（2026-10-06）：trading-day / valid-calendar 前置闸门 ----
  // 边界（Owner §三.3）：必须在 indicator_snapshot 写入 / etf_weekly 写入 /
  // 链式 runDecisionEngine 调用**之前**生效；
  // INVALID / OUT_OF_COVERAGE / NON_TRADING_DAY ⇒ HARD STOP（不物化、不写周线、不链式）。
  // ⛔ 不得 fail-open：calendar 无效 / coverage 缺失 / 越界 / 非交易日 一律逐出。
  // 跳过语义：返回值**不得**被误读为成功物化（ok:true + skipped 显式给出理由）。
  // 逃生门：event.force === true（与 fetchDailyData / fetchRealtimeData 同形；
  // 上游链式 payload 为 { from: 'fetchDailyData' }，**不传递 force**）。
  const isForce = (event && event.force) === true;
  if (!isForce) {
    let gateDate = null;
    try {
      const bj = cnTradingCalendar.beijingParts(new Date());
      gateDate = bj ? bj.date : null;
    } catch (e) { gateDate = null; }
    const gate = cnTradingCalendar.evaluateTradingDay(
      gateDate, calendar
    );
    if (gate.trading_day !== true) {
      return {
        ok: true,
        skipped: 'non_trading_day',
        date: gateDate,
        reason: gate.reason,
        fail_closed_code: gate.fail_closed_code,
        calendar_version: gate.calendar_version,
        duration_ms: Date.now() - startedAt
      };
    }
  }

  if (authority.blocked) {
    return { ok: false, skipped: 'calendar_blocked', reason: authority.fail_closed_code };
  }

  try {
    // 1. 参数（含版本号）
    const { params, version } = await db.getParamConfig();
    const merged = mergeParams(params);

    // 2. ETF 列表
    const etfs = await db.getEtfList();
    const results = [];
    const inputs = await Promise.all(etfs.map(async (etf) => ({
      etf,
      input: readCoreDailySeries(await getDailyBars(etf.code), authority.expected_trade_date)
    })));
    const missing = inputs.filter(({ input }) => !input).map(({ etf }) => etf.code);
    if (missing.length || !inputs.length) {
      return { ok: false, skipped: 'CORE_DAILY_INPUT_UNQUALIFIED',
        expected_trade_date: authority.expected_trade_date, missing_codes: missing, chained: null };
    }

    for (const { etf, input } of inputs) {
      try {
        const dailyBars = input.bars;
        const latest = dailyBars.at(-1);
        const snapshot = indicators.computeSnapshot(dailyBars, merged, {
          code: etf.code,
          calc_date: latest.trade_date,
          premium_rate: latest.premium_rate ?? null,
          version
        });
        snapshot.core_daily_input = input.evidence;
        if (snapshot.data_complete !== true) {
          results.push({ code: etf.code, ok: false, reason: 'CORE_SNAPSHOT_INCOMPLETE' });
          continue;
        }

        await db.upsert(COLLECTIONS.INDICATOR_SNAPSHOT, snapshot, { code: etf.code, calc_date: snapshot.calc_date });

        const weeklyWritten = await materializeWeekly(etf.code, dailyBars, merged);

        results.push({
          code: etf.code,
          ok: true,
          calc_date: snapshot.calc_date,
          data_complete: snapshot.data_complete,
          w_state: snapshot.w_state,
          weekly_written: weeklyWritten
        });
      } catch (e) {
        results.push({ code: etf.code, ok: false, error: String(e.message || e) });
      }
    }

    if (results.some((row) => row.ok !== true)) {
      return { ok: false, skipped: 'CORE_SNAPSHOT_INCOMPLETE', results, chained: null };
    }

    // 3. 链式调用 runDecisionEngine
    // ---- V3.6.5 (B1 / P-4)：pipeline correlation 生成 + 透传（**纯 additive**）----
    // 边界（任务书 §4/§8/§16）：
    //   ✅ 只新增 pipeline_run_id 的生成 / 透传 / transport 状态记录
    //   ✅ `chained.error` 语义逐字保留（caller timeout 时仍保留原错误串）
    //   ⛔ 未新增 retry；⛔ 未修改 timeout；⛔ 未改变 callFunction 顺序；
    //   ⛔ 未改动 indicator contract；⛔ 未恢复 breakout_nd。
    const okCodes = results.filter((r) => r.ok === true).map((r) => String(r.code));
    const observedDates = results
      .filter((r) => r.ok === true && r.calc_date)
      .map((r) => String(r.calc_date)).sort();
    const identityDate = observedDates.length ? observedDates[observedDates.length - 1] : 'UNKNOWN_DATE';
    const pipelineIdentity = pipelineCorrelation.buildPipelineIdentity({
      expected_trade_date: identityDate,
      origin: pipelineCorrelation.ORIGIN.TIMER,
      entry_function: 'materializeIndicators',
      source_detail: 'materialize',
      attempt: 1
    });
    const pendingCall = pipelineCorrelation.buildCallRecord({
      identity: pipelineIdentity,
      origin: pipelineCorrelation.ORIGIN.TIMER,
      entry_function: 'materializeIndicators',
      caller_function: 'materializeIndicators',
      callee_function: 'runDecisionEngine',
      expected_trade_date: identityDate,
      started_at: new Date(startedAt).toISOString()
    });

    let chained = null;
    let transportStatus;
    try {
      chained = await app.callFunction({
        name: 'runDecisionEngine',
        // ⚠️ `from` 字段语义**逐字保留**（既有下游/日志依赖）；pipeline_* 为新增透传字段。
        data: pipelineCorrelation.buildForwardPayload({
          identity: pipelineIdentity,
          caller_function: 'materializeIndicators',
          origin: pipelineCorrelation.ORIGIN.TIMER,
          entry_function: 'materializeIndicators',
          expected_trade_date: identityDate
        })
      });
      transportStatus = pipelineCorrelation.TRANSPORT_STATUS.CALL_RETURNED;
    } catch (e) {
      // ⚠️ 保留原 `error` 字段（既有语义）；transport 状态**另行**结构化记录。
      chained = { error: String(e.message || e) };
      transportStatus = pipelineCorrelation.classifyTransportFailure
        ? pipelineCorrelation.classifyTransportFailure(String(e.message || e))
        : pipelineCorrelation.TRANSPORT_STATUS.CALL_ERROR;
    }

    // transport 与 business **分开**记录（⛔ 不得由 transport 反推 business）
    const settled = pipelineCorrelation.settleTransport(pendingCall, {
      transport_status: transportStatus,
      completed_at: new Date().toISOString(),
      error_code: chained && chained.error ? 'CHAINED_CALL_FAILED' : null,
      error_message: chained && chained.error ? String(chained.error) : null
    });
    // 下游自证（best-effort）：只在**已成功返回**且下游确实回传了同一 pipeline_run_id 时建立关联。
    // timeout 场景下 caller 拿不到它 ⇒ business_status 保持 NOT_OBSERVED，后续按 pipeline_run_id 回查。
    const calleePipelineRunId = (chained && chained.pipeline && chained.pipeline.pipeline_run_id)
      ? String(chained.pipeline.pipeline_run_id) : null;

    return {
      ok: true, version, duration_ms: Date.now() - startedAt, results, chained,
      pipeline: {
        pipeline_run_id: pipelineIdentity.pipeline_run_id,
        pipeline_attempt: pipelineIdentity.attempt,
        identity_date_basis: 'observed_calc_date（⚠️ 仅作**身份成分**；⛔ 不作 expected_trade_date 权威）',
        identity_date_observed: identityDate,
        ok_codes: okCodes,
        transport_status: settled.transport_status,
        business_status: calleePipelineRunId
          ? ((chained && chained.ok === true) ? pipelineCorrelation.BUSINESS_STATUS.COMPLETE
            : pipelineCorrelation.BUSINESS_STATUS.RUNNING)
          : pipelineCorrelation.BUSINESS_STATUS.NOT_OBSERVED,
        callee_pipeline_run_id: calleePipelineRunId,
        obs_001_shape: calleePipelineRunId
          ? pipelineCorrelation.isObs001Shape(pipelineCorrelation.reconcile({
            callRecord: settled,
            businessObservation: {
              pipeline_run_id: calleePipelineRunId,
              business_status: (chained && chained.ok === true)
                ? pipelineCorrelation.BUSINESS_STATUS.COMPLETE
                : pipelineCorrelation.BUSINESS_STATUS.RUNNING
            }
          })) === true
          : false
      }
    };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
};
