'use strict';

const { createHash } = require('crypto');
const { isDate } = require('./cn-trading-calendar');
const providers = new Set(['tencent', 'eastmoney']);
const fields = ['trade_date', 'source', 'open', 'high', 'low', 'close', 'volume'];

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
    && typeof row.daily_series_sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.daily_series_sha256);
}

function coreProviderSeriesValid(bars) {
  return bars.length >= 20 && bars.every((row) => validPrices(row) && isDate(row.trade_date) && providers.has(row.source))
    && new Set(bars.map((row) => row.trade_date)).size === bars.length
    && new Set(bars.map((row) => row.source)).size === 1;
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
    || dailySha(bars.map(dailyBarValues)) !== last.daily_series_sha256) return null;
  return {
    bars,
    evidence: { trade_date: expectedDate, source: last.source, price_adjustment: last.price_adjustment,
      price_unit: last.price_unit, volume_unit: last.volume_unit, count: bars.length, series_sha256: last.daily_series_sha256 }
  };
}

function replayRecordId(runId) {
  return 'core-replay:' + dailySha(runId);
}

module.exports = { coreProviderSeriesValid, dailyBarValues, dailySha, tagCoreDailySeries, readCoreDailySeries, replayRecordId };
