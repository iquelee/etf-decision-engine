/**
 * 云函数：fetchDailyData —— 收盘后抓日线 OHLCV/折溢价 + FRED 宏观
 * 触发：定时 22:00、定稿缺口补采、后台派发
 * 流程：校验交易日 → 抓取日线 → 写 etf_daily 和 fetch_log → 定稿齐备后物化指标
 *
 * WP-G1-DATA-01（方案 B+）：新增**独立 Benchmark Lane**。
 *   - production lane：Main5（来自 etf_basic / getEtfList）→ 决策 Universe，抓日线 + 折溢价
 *   - benchmark lane ：GEN1_BENCHMARK_CODES → Gen-1 rs_20d 基准，只写 etf_daily、不抓折溢价、
 *                      **绝不进入 etf_basic / getEtfList / 决策 Universe**
 *   两条 Lane 分别做幂等判定（任一缺失都不得 skip），失败语义见 daily-fetch-plan.js。
 *
 * WP-G1-DATA-02：执行层收口。
 *   ① 真按 `plan.production.to_fetch` / `plan.benchmark.to_fetch` 执行 —— 已就绪的标的
 *      **不再重复抓**（生产数据已完整时，不得因瞬时抓取失败把 overall 打成 FAIL）；
 *   ② 落库前的**当日 bar 定稿闸门**：盘中（未到 DAILY_BAR_FINALIZATION_CUTOFF）即使
 *      `force=true` 也只回补历史，**不写当天未定稿 bar**；收盘后写入并打 `is_final: true`；
 *   ③ 就绪判定改用 `isFinalizedDailyBar`（当日 bar 必须带 `is_final` 标记），
 *      因此盘中误写入的当日 bar 不会被当成正式 EOD，会在收盘后被自动覆盖。
 */

'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const db = require('./common/utils/db');
const datasource = require('./common/utils/datasource');
const { SINA_IDENTITY_SOURCE, tagCoreDailySeries, readCoreDailySeries } = require('./common/utils/core-daily-input');
const { beijingParts } = require('./common/utils/cn-trading-calendar');
const { V365_COLLECTIONS } = require('./common/utils/v365-contracts');
const {
  beijingNow, beijingDateStr, isStructurallyValidDailyBar, isFinalizedDailyBar, isBarWritable,
  DAILY_BAR_FINALIZATION_CUTOFF
} = require('./common/utils/fetch-guard');
const { COLLECTIONS, MARKET_INDEXES, GLOBAL_TICKERS, GEN1_BENCHMARK_CODES } = require('./common/constants');
const {
  ROLE, STATE, planDailyFetch, summarizeDailyFetchResults, finalizedCodesOnDate
} = require('./common/utils/daily-fetch-plan');

const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });
const recoveryTrigger = 'dailyFetch-retry';
const DAILY_PROVIDER_RETRY_WINDOW_MS = 12_000;
const DAILY_PROVIDER_RETRY_CUTOFF_MS = 50_000;

/** 写抓取日志 */
async function logFetch(source, status, itemCount, error, taskName, durationMs, details = {}) {
  try {
    await db.getCollection(COLLECTIONS.FETCH_LOG).add({
      source, fetch_time: new Date(), status, item_count: itemCount || 0,
      error: error || '', task_name: taskName || 'fetchDailyData', duration_ms: durationMs || 0, ...details
    });
  } catch (e) { /* 日志失败不阻断主流程 */ }
}

/** 读取「指定交易日」已落库的 etf_daily 行（两条 Lane 共用同一份快照做幂等判定）。 */
async function dailyRowsOn(dateStr) {
  return db.query(COLLECTIONS.ETF_DAILY, { trade_date: dateStr }, { limit: 500 });
}

/**
 * 幂等检查（单 Lane 兼容 API）：codes 是否都已有**当日定稿**日线。
 * 定稿判定见 `isFinalizedDailyBar` —— 当日 bar 必须带落库时的 `is_final` 标记
 * （有成交量不等于已收盘定稿）。
 *
 * ⚠️ 主流程**不再**直接使用它 —— 生产 ETF 与 Benchmark 必须分别判定并按
 * `plan.*.to_fetch` 执行（见 `planDailyFetch`）。
 */
async function isAlreadyFetched(codes) {
  const today = beijingDateStr(beijingNow());
  const rows = await dailyRowsOn(today);
  const list = (codes || []).map(String);
  if (list.length === 0) return false;
  return finalizedCodesOnDate(rows, list, today, isFinalizedDailyBar).length === list.length;
}

/**
 * 抓取并落库单个标的的日线 —— **生产 ETF 与 Benchmark 共用同一实现**（禁止复制粘贴）。
 *
 * ★ WP-G1-DATA-02 定稿闸门：只写 `isBarWritable` 通过的 bar。
 *   盘中（未到 `DAILY_BAR_FINALIZATION_CUTOFF`）即使是 `force` 回补，
 *   也只写历史 bar，**丢掉当天未定稿的那根**；收盘后写当日 bar 并打 `is_final: true`。
 *
 * @param {string} code
 * @param {object} [opts]
 * @param {string}  [opts.role]          ROLE.PRODUCTION_ETF | ROLE.BENCHMARK（仅审计，不落库）
 * @param {boolean} [opts.fetchPremium]  是否抓折溢价/IOPV（Benchmark 不需要，默认 true）
 * @param {number}  [opts.limit]         抓取条数（默认 260；Benchmark 用 320 覆盖完整滚动窗口）
 * @returns {Promise<{code, role, bars, source, ok, state, latest_date, skipped_unfinalized}>}
 */
async function fetchAndPersistDaily(code, opts) {
  const o = opts || {};
  const role = o.role || ROLE.PRODUCTION_ETF;
  const fetchPremium = o.fetchPremium !== false;
  const limit = Number(o.limit) > 0 ? Number(o.limit) : 260;

  const now = o.clock || beijingNow();
  const today = beijingDateStr(now);
  const isCore = role === ROLE.PRODUCTION_ETF;
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const canWriteToday = isBarWritable({ trade_date: today }, { today, nowMinutes });
  const { bars, source, skipped_unfinalized = 0, provider_failures = [] } = await datasource.fetchDaily(code, limit, isCore
    ? { adjustedOnly: true, expectedDate: canWriteToday ? today : undefined, deadline: o.providerDeadline,
      barThrough: canWriteToday ? today : new Date(now.getTime() - 86400000).toISOString().slice(0, 10) }
    : undefined);

  // ★ 定稿闸门：盘中丢弃「今天」这根未定稿 bar；历史 bar 照常回补
  const eligible = bars.filter((bar) => isBarWritable(bar, { today, nowMinutes }));
  if (isCore && (eligible.length < 20
    || (canWriteToday && eligible.at(-1)?.trade_date !== today))) {
    throw new Error(`缺少合格的前复权定稿日线 code=${code}`);
  }
  const writable = isCore ? tagCoreDailySeries(eligible) : eligible;
  const skippedUnfinalized = skipped_unfinalized + bars.length - eligible.length;

  // 分批并发 upsert（幂等，key = code + trade_date）
  const chunks = [];
  for (let i = 0; i < writable.length; i += 20) chunks.push(writable.slice(i, i + 20));
  for (const chunk of chunks) {
    await Promise.all(chunk.map((bar) => {
      const doc = Object.assign({ code }, bar);
      if (role === ROLE.PRODUCTION_ETF) { doc.premium_rate = null; doc.iopv = null; }
      // A qualified Sina window is fetched after the cutoff. Its past rows can replace intraday placeholders too.
      if (String(bar.trade_date).slice(0, 10) === today || source === SINA_IDENTITY_SOURCE) doc.is_final = true;
      return db.upsert(COLLECTIONS.ETF_DAILY, doc, { code, trade_date: bar.trade_date });
    }));
  }
  const latestDate = writable.length ? writable[writable.length - 1].trade_date : null;

  // 折溢价/IOPV（仅生产 ETF；失败不阻断，缺数标 null 不编造）
  if (fetchPremium && latestDate) {
    try {
      const prem = await datasource.fetchPremiumIopv(code);
      if (prem && (prem.premium_rate != null || prem.iopv != null)) {
        const doc = await db.query(COLLECTIONS.ETF_DAILY, { code, trade_date: latestDate }, { limit: 1 });
        if (doc.length > 0) {
          await db.updateById(COLLECTIONS.ETF_DAILY, doc[0]._id,
            { premium_rate: prem.premium_rate, iopv: prem.iopv });
        }
      }
    } catch (e) { /* 折溢价缺失不阻断 */ }
  }

  return {
    code,
    role,
    bars: writable.length,
    source,
    ok: true,
    state: STATE.FETCHED_OK,
    latest_date: latestDate,
    skipped_unfinalized: skippedUnfinalized,
    ...(isCore ? { provider_failures } : {})
  };
}

/** 已就绪（本轮不抓）的占位结果。 */
function readyExistingResult(code, role, today) {
  return {
    code, role, bars: 0, source: null, ok: true,
    state: STATE.READY_EXISTING, latest_date: today, skipped_unfinalized: 0
  };
}

async function fetchOneCoreCode(code, options) {
  try {
    return await fetchAndPersistDaily(code, options);
  } catch (error) {
    return { code, role: ROLE.PRODUCTION_ETF, bars: 0, source: null, ok: false,
      state: STATE.FETCH_FAILED, latest_date: null, retryable: error.retryableDailyProvider === true,
      error: error.code === 'CORE_DAILY_PROVIDER_UNAVAILABLE' ? error.message : '日线校验或写入失败',
      provider_failures: error.provider_failures || [] };
  }
}

async function fetchCoreCodes(codes, toFetch, clock, startedAt) {
  const date = beijingDateStr(clock);
  const results = [];
  const options = { role: ROLE.PRODUCTION_ETF, fetchPremium: true, limit: 360, clock };
  for (const code of codes) {
    results.push(toFetch.includes(code) ? await fetchOneCoreCode(code, options)
      : readyExistingResult(code, ROLE.PRODUCTION_ETF, date));
  }
  const providerDeadline = Math.min(Date.now() + DAILY_PROVIDER_RETRY_WINDOW_MS, startedAt + DAILY_PROVIDER_RETRY_CUTOFF_MS);
  for (const [index, first] of results.entries()) {
    if (Date.now() >= providerDeadline || beijingDateStr(beijingNow()) !== date) break;
    if (!first.retryable) continue;
    const retry = await fetchOneCoreCode(first.code, { ...options, providerDeadline });
    results[index] = { ...retry, provider_retry: retry.ok ? 'RECOVERED' : 'FAILED',
      provider_failures: [...first.provider_failures, ...retry.provider_failures] };
  }
  return results;
}

async function chainDaily() {
  try {
    return await app.callFunction({ name: 'materializeIndicators', data: { from: 'fetchDailyData' } });
  } catch (error) {
    return { error: String(error.message || error) };
  }
}

async function activeBatch() {
  const [pointer] = await db.query(V365_COLLECTIONS.ACTIVE_POINTER, { scope: 'production' }, { limit: 1 });
  return pointer;
}

async function missingCoreCodes(codes, date) {
  const qualification = await Promise.all(codes.map(async code => {
    const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
      orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 400
    });
    const series = readCoreDailySeries(rows, date);
    return series?.bars.at(-1)?.is_final === true ? null : code;
  }));
  return qualification.filter(Boolean);
}

async function reportCoreDaily({ date, codes, missing, results, taskName, startedAt, pointer, publication }) {
  const bars = results.reduce((n, row) => n + row.bars, 0);
  const failures = results.filter(row => row.provider_failures?.length)
    .flatMap(row => row.provider_failures.map(failure => ({ code: row.code, ...failure })));
  const ready = codes.length - missing.length;
  const status = codes.length > 0 && missing.length === 0 && publication === 'PUBLISHED'
    ? 'success' : ready > 0 ? 'partial' : 'fail';
  const formal = Number.isSafeInteger(pointer?.revision) ? `r${pointer.revision}` : '待核实';
  const missingText = missing.length ? `，缺失 ${missing.join('、')}` : '';
  const publicationText = publication === 'PUBLISHED' ? `已发布 ${formal}` : `发布待完成，当前正式批次 ${formal}`;
  const providerText = failures.length
    ? '。来源记录 ' + failures.map(row => `${row.code}/${row.source}/${row.reason}`).join('，') : '';
  const message = `${date} 定稿 ${ready}/${codes.length}${missingText}，${publicationText}${providerText}`;
  await logFetch('daily', status, bars, message, taskName, Date.now() - startedAt, {
    trade_date: date, ready_count: ready, expected_count: codes.length, missing_codes: missing,
    provider_failures: failures, publication_status: publication, active_revision: pointer?.revision ?? null
  });
  if (status !== 'success') console.warn('[CORE_DAILY_INCOMPLETE]', message);
  return { ready, missing_codes: missing, publication_status: publication };
}

async function recoverCoreDaily(clock, taskName, startedAt) {
  const date = beijingDateStr(clock);
  const before = await activeBatch();
  if (before?.expected_trade_date >= date) return { ok: true, date, skipped: 'already_published' };

  const codes = (await db.getEtfList()).map(etf => etf.code);
  if (!codes.length) throw new Error('正式标的清单为空');
  const toFetch = await missingCoreCodes(codes, date);
  const results = await fetchCoreCodes(codes, toFetch, clock, startedAt);
  const missing = toFetch.length ? await missingCoreCodes(toFetch, date) : [];
  let chained = null;
  let after = before;
  if (!missing.length && beijingDateStr(beijingNow()) === date) {
    after = await activeBatch();
    if (!(after?.expected_trade_date >= date)) {
      chained = await chainDaily();
      after = await activeBatch();
    }
  }
  const published = after?.expected_trade_date === date;
  const state = await reportCoreDaily({ date, codes, missing, results, taskName, startedAt, pointer: after,
    publication: published ? 'PUBLISHED' : 'BLOCKED' });
  return { ok: published, date, results, ...state, chained };
}

exports.isAlreadyFetched = isAlreadyFetched;
exports.isStructuralCheck = isStructurallyValidDailyBar;
exports.isFinalizedCheck = isFinalizedDailyBar;
exports.DAILY_BAR_FINALIZATION_CUTOFF = DAILY_BAR_FINALIZATION_CUTOFF;
exports.fetchAndPersistDaily = fetchAndPersistDaily;

exports.main = async (event = {}, context = {}) => {
  // 诊断模式：测试云函数出站网络（DNS + HTTP）
  if (event && event.diag) {
    const dns = require('dns');
    const diag = {};
    try {
      const t = Date.now();
      const addrs = await new Promise((res, rej) => dns.lookup('qt.gtimg.cn', (e, a) => e ? rej(e) : res(a)));
      diag.dns = { host: 'qt.gtimg.cn', addrs, ms: Date.now() - t };
    } catch (e) { diag.dns = { error: String(e.message || e) }; }
    try {
      const axios = require('axios');
      const t = Date.now();
      const res = await axios.get('https://qt.gtimg.cn/q=sh513310', { timeout: 8000, responseType: 'arraybuffer' });
      diag.http = { host: 'qt.gtimg.cn', status: res.status, bytes: (res.data && res.data.length) || 0, ms: Date.now() - t };
    } catch (e) { diag.http = { error: String(e.message || e) }; }
    return { ok: true, diag };
  }

  const isTimer = event?.Type === 'Timer';
  const recovery = isTimer && event.TriggerName === recoveryTrigger;
  const taskName = recovery ? recoveryTrigger : (event && event.task_name) || 'fetchDailyData';
  const startedAt = Date.now();

  try {
    // 1. 节假日校验（force 模式跳过，允许周末手动补抓历史数据跑通全链路）
    const clock = beijingNow();
    const today = beijingDateStr(clock);
    if (isTimer && beijingParts(new Date(event.Time))?.date !== today) {
      return { ok: false, skipped: 'STALE_DAILY_TIMER', date: today };
    }
    const isForce = (event && event.force) === true;
    if (!isForce && !datasource.isTradingDay(today)) {
      return { ok: true, skipped: 'holiday', date: today, message: '非交易日，跳过' };
    }
    if (recovery) return await recoverCoreDaily(clock, taskName, startedAt);

    // 2. 两条 Lane 的标的清单
    //    - production lane：etf_basic 的 Main5（决策 Universe；getEtfList 永不返回 Benchmark）
    //    - benchmark lane ：GEN1_BENCHMARK_CODES（Gen-1 rs_20d 基准，只写 etf_daily）
    const etfs = await db.getEtfList();
    const decisionCodes = etfs.map((e) => e.code);
    const benchmarkCodes = GEN1_BENCHMARK_CODES.slice();

    // 3. 幂等：两条 Lane **分别**判定（★ Benchmark 缺失不得被 Main5 就绪掩盖）
    //    「就绪」= 当日 bar 已收盘定稿（isFinalizedDailyBar），不是「有成交量」
    const force = (event && event.force) === true;
    const existingRows = await dailyRowsOn(today);
    const plan = planDailyFetch({
      decisionCodes, benchmarkCodes, existingRows, dateStr: today, force, isFinalized: isFinalizedDailyBar
    });
    if (plan.skip) {
      const summary = summarizeDailyFetchResults({
        productionResults: decisionCodes.map((c) => readyExistingResult(c, ROLE.PRODUCTION_ETF, today)),
        benchmarkResults: benchmarkCodes.map((c) => readyExistingResult(c, ROLE.BENCHMARK, today)),
        benchmarkCode: benchmarkCodes[0] || null
      });
      return {
        ok: true, skipped: 'already_fetched', date: today,
        production_daily: summary.production_daily,
        benchmark_daily: summary.benchmark_daily,
        overall: summary.overall,
        message: '两条 Lane 当日定稿日线均已就绪，幂等跳过'
      };
    }

    // 4. Production Lane：只抓 `plan.production.to_fetch`（已就绪的不重复抓）
    const prodToFetch = plan.production.to_fetch;
    const results = await fetchCoreCodes(decisionCodes, prodToFetch, clock, startedAt);
    const totalBars = results.reduce((n, row) => n + row.bars, 0);

    // 4b. Benchmark Lane：只抓 `plan.benchmark.to_fetch`
    //     （320 根 → 首次即完成完整滚动窗口 backfill，之后每日幂等覆盖）
    //     失败只令数据任务 PARTIAL、Gen-1 后续 fail-closed；**不得阻断 V3.6.1 生产数据更新**
    const benchmarkResults = [];
    const benchToFetch = plan.benchmark.to_fetch;
    for (const code of benchmarkCodes) {
      if (benchToFetch.indexOf(code) < 0) {
        benchmarkResults.push(readyExistingResult(code, ROLE.BENCHMARK, today));
        continue;
      }
      try {
        const r = await fetchAndPersistDaily(code, {
          role: ROLE.BENCHMARK, fetchPremium: false, limit: 320
        });
        benchmarkResults.push(r);
        await logFetch('benchmark', 'success', r.bars, '', taskName, Date.now() - startedAt);
      } catch (e) {
        benchmarkResults.push({
          code, role: ROLE.BENCHMARK, bars: 0, source: null, ok: false,
          state: STATE.FETCH_FAILED, latest_date: null, error: String(e.message || e)
        });
        await logFetch('benchmark', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
      }
    }

    // 5. FRED 宏观（518880 黄金实际利率，可选，失败不阻断）→ 落库 fundamental_series
    try {
      const fredKey = process.env.FRED_API_KEY || '';
      if (fredKey) {
        const realRate = await datasource.fetchFredSeries('DFII10', fredKey);
        if (Array.isArray(realRate) && realRate.length > 0) {
          const latest = realRate[realRate.length - 1];
          const value = Number(latest.value);
          const dataDate = latest.date || beijingDateStr(beijingNow());
          if (!Number.isNaN(value)) {
            // direction 与前值比较
            const prevRows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES,
              { code: '518880', indicator: 'real_rate' },
              { orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 1 });
            const prev = prevRows.length > 0 ? prevRows[0].value : null;
            let direction = 'na';
            if (prev != null) {
              if (value > prev) direction = 'up';
              else if (value < prev) direction = 'down';
              else direction = 'flat';
            }
            await db.upsert(COLLECTIONS.FUNDAMENTAL_SERIES, {
              code: '518880', indicator: 'real_rate', data_date: dataDate, value, prev, direction,
              source: 'fred', confidence: 0.9, unit: '%', note: 'DFII10 美国10年期实际利率'
            }, { code: '518880', indicator: 'real_rate', data_date: dataDate });
          }
        }
        await logFetch('fred', 'success', realRate.length, '', taskName, Date.now() - startedAt);
      }
    } catch (e) {
      await logFetch('fred', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    }

    // 5b. 美元指数（新浪免费行情，无需 key，失败不阻断）→ 落库 fundamental_series
    try {
      const dxy = await datasource.fetchDollarIndex();
      if (dxy && dxy.value != null) {
        const dataDate = dxy.date || beijingDateStr(beijingNow());
        // direction 与前值比较（首次为 na）
        const prevRows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES,
          { code: '518880', indicator: 'dollar_index' },
          { orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 1 });
        const prev = prevRows.length > 0 ? prevRows[0].value : null;
        let direction = 'na';
        if (prev != null) {
          if (dxy.value > prev) direction = 'up';
          else if (dxy.value < prev) direction = 'down';
          else direction = 'flat';
        }
        await db.upsert(COLLECTIONS.FUNDAMENTAL_SERIES, {
          code: '518880', indicator: 'dollar_index', data_date: dataDate, value: dxy.value, prev, direction,
          source: 'tencent', confidence: 0.9, unit: ''
        }, { code: '518880', indicator: 'dollar_index', data_date: dataDate });
        await logFetch('dollar_index', 'success', 1, '', taskName, Date.now() - startedAt);
      }
    } catch (e) {
      await logFetch('dollar_index', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    }

    // 5c. 存储 DRAM/NAND 现货价（CFM 闪存市场，免费无需 key，失败不阻断）→ 落库 fundamental_series
    try {
      const sp = await datasource.fetchStoragePrice();
      if (sp && sp.dram && sp.dram.value != null && sp.nand && sp.nand.value != null) {
        const dataDate = beijingDateStr(beijingNow());
        // 写入 dram_price 与 nand_price（513310 存储周期）
        const pairs = [['dram_price', sp.dram], ['nand_price', sp.nand]];
        for (const [indicator, priceInfo] of pairs) {
          const prevRows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES,
            { code: '513310', indicator },
            { orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 1 });
          const prev = prevRows.length > 0 ? prevRows[0].value : null;
          let direction = 'na';
          if (prev != null) {
            if (priceInfo.value > prev) direction = 'up';
            else if (priceInfo.value < prev) direction = 'down';
            else direction = 'flat';
          }
          await db.upsert(COLLECTIONS.FUNDAMENTAL_SERIES, {
            code: '513310', indicator, data_date: dataDate, value: priceInfo.value, prev, direction,
            source: 'chinaflashmarket', confidence: 0.85, unit: 'USD'
          }, { code: '513310', indicator, data_date: dataDate });
        }
        await logFetch('storage_price', 'success', 2, '', taskName, Date.now() - startedAt);
      }
    } catch (e) {
      await logFetch('storage_price', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    }

    // 5d. 全球黄金 ETF（SPDR GLD）持仓（金小秘 t-goldream，免费无需 key，失败不阻断）→ 落库 fundamental_series
    try {
      const gld = await datasource.fetchGoldEtfHolding();
      if (gld && gld.value != null) {
        const dataDate = gld.date || beijingDateStr(beijingNow());
        const prevRows = await db.query(COLLECTIONS.FUNDAMENTAL_SERIES,
          { code: '518880', indicator: 'etf_flow' },
          { orderBy: [{ field: 'data_date', direction: 'desc' }], limit: 1 });
        const prev = prevRows.length > 0 ? prevRows[0].value : null;
        let direction = 'na';
        if (prev != null) {
          if (gld.value > prev) direction = 'up';
          else if (gld.value < prev) direction = 'down';
          else direction = 'flat';
        }
        await db.upsert(COLLECTIONS.FUNDAMENTAL_SERIES, {
          code: '518880', indicator: 'etf_flow', data_date: dataDate, value: gld.value, prev, direction,
          source: 't-goldream', confidence: 0.85, unit: '吨'
        }, { code: '518880', indicator: 'etf_flow', data_date: dataDate });
        await logFetch('gold_etf_holding', 'success', 1, '', taskName, Date.now() - startedAt);
      }
    } catch (e) {
      await logFetch('gold_etf_holding', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    }

    // 5e. 宽基指数周线（V2.1 市场环境推导，失败不阻断）→ 写 market_env
    try {
      for (const idx of MARKET_INDEXES) {
        const bars = await datasource.fetchIndexWeekly(idx.symbol, 60);
        if (!Array.isArray(bars) || bars.length === 0) continue;
        const latest = bars[bars.length - 1];
        await db.upsert(COLLECTIONS.MARKET_ENV, {
          index_code: idx.code,
          name: idx.name,
          trade_date: latest.date || beijingDateStr(beijingNow()),
          weekly_bars: bars.slice(-60),
          updated_at: new Date()
        }, { index_code: idx.code });
      }
      await logFetch('market_index', 'success', MARKET_INDEXES.length, '', taskName, Date.now() - startedAt);
    } catch (e) {
      await logFetch('market_index', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    }

    // 5g. 海外关联标的（腾讯实时快照，每日累积，失败不阻断）→ 写 global_quote
    try {
      let globalCount = 0;
      for (const t of GLOBAL_TICKERS) {
        const bars = await datasource.fetchGlobalDaily(t, 320);
        if (!Array.isArray(bars) || bars.length === 0) continue;
        for (const bar of bars) {
          await db.upsert(COLLECTIONS.GLOBAL_QUOTE, {
            symbol: t.symbol,
            name: t.name,
            code: t.code,
            market: t.market,
            related: t.related,
            factor: t.factor,
            layer: t.layer,
            trade_date: bar.trade_date,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
            pct_change: bar.pct_change != null ? bar.pct_change : null
          }, { symbol: t.symbol, trade_date: bar.trade_date });
          globalCount += 1;
        }
      }
      await logFetch('global', globalCount > 0 ? 'success' : 'partial', globalCount, '', taskName, Date.now() - startedAt);
    } catch (e) {
      await logFetch('global', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    }

    // 6. 链式调用 materializeIndicators
    const missing = results.filter(row => !row.ok || row.latest_date !== today).map(row => row.code);
    const laneSummary = summarizeDailyFetchResults({ productionResults: results, benchmarkResults,
      benchmarkCode: benchmarkCodes[0] || null });
    const timerCanChain = !missing.length && beijingDateStr(beijingNow()) === today;
    const chained = laneSummary.production_daily.ok && (!isTimer || timerCanChain) ? await chainDaily() : null;
    if (isTimer) {
      const pointer = await activeBatch();
      await reportCoreDaily({ date: today, codes: decisionCodes, missing, results, taskName, startedAt, pointer,
        publication: pointer?.expected_trade_date === today ? 'PUBLISHED' : 'BLOCKED' });
    } else {
      await logFetch('daily', results.every(row => row.ok) && results.length ? 'success' : totalBars ? 'partial' : 'fail',
        totalBars, missing.join('、'), taskName, Date.now() - startedAt);
    }

    // 7. 两条 Lane 汇总（显式上报，便于运维一眼看出 Main5 / 510300 是否就绪）
    return {
      ok: laneSummary.production_daily.ok,
      date: today,
      total_bars: totalBars,
      results,
      production_daily: laneSummary.production_daily,
      benchmark_daily: laneSummary.benchmark_daily,
      overall: laneSummary.overall,
      // WP-G1-DATA-02：显式暴露「谁已就绪 / 本轮抓了谁」与定稿时点，便于运维与审计
      finalization_cutoff: DAILY_BAR_FINALIZATION_CUTOFF,
      lane_execution: {
        production_ready: plan.production.ready,
        production_to_fetch: prodToFetch,
        benchmark_ready: plan.benchmark.ready,
        benchmark_to_fetch: benchToFetch,
        force
      },
      chained
    };
  } catch (e) {
    await logFetch('daily', 'fail', 0, String(e.message || e), taskName, Date.now() - startedAt);
    return { ok: false, error: String(e.message || e) };
  }
};
