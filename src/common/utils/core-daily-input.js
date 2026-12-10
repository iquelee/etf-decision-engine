'use strict';

const { createHash } = require('crypto');
const { isDate, inCoverage, isTradingDay, loadCalendar, loadRepoCalendar, shiftDate } = require('./cn-trading-calendar');
const SINA_IDENTITY_SOURCE = 'sina-identity-qfq';
const providers = new Set(['tencent', 'eastmoney', SINA_IDENTITY_SOURCE]);
const digest = /^[a-f0-9]{64}$/;
const fields = ['trade_date', 'source', 'open', 'high', 'low', 'close', 'volume'];

const CORE_DAILY_WINDOW = 360;

// Historical coverage for the rolling input only. The current trading day still comes from the repository calendar.
const historicalCalendar = loadCalendar({
  artifact_type: 'cn_trading_calendar',
  coverage: { seeded: true, start: '2025-01-01', end: '2025-12-31' },
  exchange: ['SSE', 'SZSE'],
  provenance: {
    sse: 'https://www.sse.com.cn/disclosure/announcement/general/c/c_20241223_10767108.shtml',
    szse: 'https://www.szse.cn/disclosure/notice/t20241223_611283.html',
  },
  holidays: [
    '2025-01-01',
    '2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31', '2025-02-03', '2025-02-04',
    '2025-04-04',
    '2025-05-01', '2025-05-02', '2025-05-05',
    '2025-06-02',
    '2025-10-01', '2025-10-02', '2025-10-03', '2025-10-06', '2025-10-07', '2025-10-08',
  ],
});

function coreDailyWindow(targetDate, calendar = loadRepoCalendar()) {
  if (!calendar.valid || !isDate(targetDate) || shiftDate(targetDate, 0) !== targetDate
    || !isTradingDay(targetDate, calendar)) return null;
  const dates = [];
  for (let day = targetDate; dates.length < CORE_DAILY_WINDOW; day = shiftDate(day, -1)) {
    const authority = inCoverage(day, calendar) ? calendar : historicalCalendar;
    if (!inCoverage(day, authority)) return null;
    if (isTradingDay(day, authority)) dates.push(day);
  }
  return dates.reverse();
}

function dailyBarValues(row) {
  return fields.map((field) => row[field] ?? null);
}

function dailySha(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validPrices(row) {
  return ['open', 'high', 'low', 'close', 'volume'].every((key) => Number.isFinite(row[key]) && row[key] > 0)
    && row.low <= Math.min(row.open, row.close)
    && row.high >= Math.max(row.open, row.close);
}

function coreBarEligible(row) {
  return !!row && isDate(row.trade_date) && providers.has(row.source) && validPrices(row)
    && row.is_final !== false && row.core_bar_status === 'FINAL' && row.price_adjustment === 'QFQ'
    && row.price_unit === 'CNY_PER_SHARE' && row.volume_unit === 'LOT_100_SHARES'
    && typeof row.daily_series_sha256 === 'string' && digest.test(row.daily_series_sha256);
}

function hasSinaSeriesProof(bars) {
  const first = bars[0];
  return first.source !== SINA_IDENTITY_SOURCE
    || (bars.length === CORE_DAILY_WINDOW
      && typeof first.source_proof_sha256 === 'string' && digest.test(first.source_proof_sha256)
      && bars.every(row => row.source_proof_sha256 === first.source_proof_sha256));
}

function coreProviderSeriesValid(bars) {
  return bars.length >= 20 && bars.every((row) => validPrices(row) && isDate(row.trade_date) && providers.has(row.source))
    && new Set(bars.map((row) => row.trade_date)).size === bars.length
    && new Set(bars.map((row) => row.source)).size === 1 && hasSinaSeriesProof(bars);
}

function tagCoreDailySeries(bars) {
  if (!coreProviderSeriesValid(bars)) throw new Error('前复权日线序列不足或含无效行情');
  const sorted = bars.slice().sort((a, b) => a.trade_date.localeCompare(b.trade_date));
  const seriesHash = dailySha(sorted.map(dailyBarValues));
  return sorted.map((row) => ({
    ...row, core_bar_status: 'FINAL', price_adjustment: 'QFQ', price_unit: 'CNY_PER_SHARE',
    volume_unit: 'LOT_100_SHARES', daily_series_sha256: seriesHash
  }));
}

function readCoreDailySeries(rows, expectedDate) {
  const found = rows.filter((row) => row.trade_date === expectedDate);
  if (found.length !== 1 || !coreBarEligible(found[0])) return null;
  const last = found[0];
  const bars = rows.filter((row) => row.trade_date <= expectedDate
    && row.daily_series_sha256 === last.daily_series_sha256).sort((a, b) => a.trade_date.localeCompare(b.trade_date));
  if (bars.length < 20 || bars.some((row) => !coreBarEligible(row) || row.source !== last.source)
    || new Set(bars.map((row) => row.trade_date)).size !== bars.length
    || dailySha(bars.map(dailyBarValues)) !== last.daily_series_sha256 || !hasSinaSeriesProof(bars)
    || (last.source === SINA_IDENTITY_SOURCE && last.is_final !== true)) return null;
  return {
    bars,
    evidence: { trade_date: expectedDate, source: last.source, price_adjustment: last.price_adjustment,
      price_unit: last.price_unit, volume_unit: last.volume_unit, count: bars.length, series_sha256: last.daily_series_sha256,
      ...(last.source === SINA_IDENTITY_SOURCE ? { source_proof_sha256: last.source_proof_sha256 } : {}) }
  };
}

function replayRecordId(runId) {
  return 'core-replay:' + dailySha(runId);
}

module.exports = {
  CORE_DAILY_WINDOW, SINA_IDENTITY_SOURCE, coreDailyWindow, coreProviderSeriesValid, dailyBarValues, dailySha, tagCoreDailySeries,
  readCoreDailySeries, replayRecordId
};
