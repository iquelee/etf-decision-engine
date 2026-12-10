'use strict';

const fs = require('node:fs');
const { CORE_DAILY_WINDOW: windowSize, coreDailyWindow, dailyBarValues, dailySha }
  = require('../src/common/utils/core-daily-input');
const { inCoverage, isTradingDay, loadRepoCalendar, resolveExpectedTradeDate }
  = require('../src/common/utils/cn-trading-calendar');

const symbols = ['513310.SH', '159570.SZ'];
const priceFields = ['open', 'high', 'low', 'close'];

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function expectedWindow(targetDate, calendar = loadRepoCalendar()) {
  const dates = coreDailyWindow(targetDate, calendar);
  requireValue(dates, 'Official calendars do not cover a full 360-day window ending on this trading day');
  return dates;
}

function indexRows(rows, dates, endpoint) {
  requireValue(Array.isArray(rows) && rows.length === symbols.length * windowSize,
    `${endpoint} must contain ${windowSize} rows per ETF`);
  const indexed = new Map();
  for (const row of rows) {
    requireValue(row && symbols.includes(row.ts_code)
      && typeof row.trade_date === 'string' && /^\d{8}$/.test(row.trade_date),
    `${endpoint} contains an invalid instrument or date`);
    const date = row.trade_date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    const key = `${row.ts_code}/${date}`;
    requireValue(dates.has(date), `${endpoint} contains an out-of-window row for ${key}`);
    requireValue(!indexed.has(key), `${endpoint} has a duplicate row for ${key}`);
    indexed.set(key, row);
  }
  return indexed;
}

function verifySample(sample, targetDate, { now = new Date(), calendar = loadRepoCalendar() } = {}) {
  const expected = resolveExpectedTradeDate(now, calendar);
  requireValue(expected.status === 'OK' && inCoverage(targetDate, calendar)
    && isTradingDay(targetDate, calendar) && targetDate <= expected.expected_trade_date,
  'The requested date is outside the repository calendar or has not closed');
  const collected = new Date(sample?.collected_at || '');
  requireValue(sample?.format === 'core-tushare-sample-v1' && sample.provider === 'tushare'
    && sample.end_date === targetDate && collected <= now
    && collected >= new Date(`${targetDate}T16:00:00+08:00`), 'Sample metadata or capture time does not match');

  const days = expectedWindow(targetDate, calendar);
  requireValue(Array.isArray(sample.calendar) && sample.calendar.length === days.length
    && days.every((day, i) => sample.calendar[i] === day), 'Sample trading dates disagree with official calendars');
  const dates = new Set(days);
  const raw = indexRows(sample.raw, dates, 'fund_daily');
  const factors = indexRows(sample.factors, dates, 'fund_adj');
  const results = symbols.map((symbol) => {
    const anchor = factors.get(`${symbol}/${targetDate}`).adj_factor;
    requireValue(Number.isFinite(anchor) && anchor > 0, `Invalid close-day adjustment factor for ${symbol}`);
    const bars = days.map((tradeDate) => {
      const key = `${symbol}/${tradeDate}`;
      const daily = raw.get(key);
      requireValue(priceFields.every((field) => Number.isFinite(daily[field]) && daily[field] > 0)
        && daily.low <= Math.min(daily.open, daily.close) && daily.high >= Math.max(daily.open, daily.close),
      `fund_daily has invalid OHLC for ${key}`);
      // Tushare amount is in thousands of yuan and vol is already in lots of 100 shares.
      const vwap = (daily.amount * 1000) / (daily.vol * 100);
      requireValue(Number.isFinite(daily.vol) && daily.vol > 0
        && Number.isFinite(daily.amount) && vwap > 0
        && vwap >= daily.low - 0.001 && vwap <= daily.high + 0.001,
      `fund_daily volume and turnover disagree for ${key}`);
      const factor = factors.get(key).adj_factor;
      requireValue(Number.isFinite(factor) && factor > 0, `Invalid adjustment factor for ${key}`);
      const adjusted = Object.fromEntries(priceFields.map((field) => [field, daily[field] * (factor / anchor)]));
      requireValue(priceFields.every((field) => Number.isFinite(adjusted[field]) && adjusted[field] > 0),
        `Non-finite or zero adjusted price for ${key}`);
      return { ...adjusted, trade_date: tradeDate, source: 'tushare', volume: daily.vol };
    });
    const last = bars.at(-1);
    const recent = bars.slice(-3).map((bar) => {
      const daily = raw.get(`${symbol}/${bar.trade_date}`);
      return { trade_date: bar.trade_date, raw_close_cny: daily.close, qfq_close_cny: bar.close, volume_lots: bar.volume };
    });
    return {
      symbol,
      count: bars.length,
      first_trade_date: bars[0].trade_date,
      last_trade_date: last.trade_date,
      last_close_cny: last.close,
      last_volume_lots: last.volume,
      anchor_factor: anchor,
      recent,
      series_sha256: dailySha(bars.map(dailyBarValues)),
    };
  });
  return {
    status: 'LOCAL_SAMPLE_CHECKS_PASSED',
    target_trade_date: targetDate,
    price_adjustment: 'QFQ',
    price_unit: 'CNY_PER_SHARE',
    volume_unit: 'LOT_100_SHARES',
    independent_market_crosscheck: 'PENDING',
    production_eligible: false,
    results,
  };
}

if (require.main === module) {
  try {
    const [targetDate, argument] = process.argv.slice(2);
    if (!targetDate || !argument || process.argv.length !== 4) {
      throw new Error('Usage: node scripts/verify-core-tushare.js YYYY-MM-DD PATH_TO_SAMPLE|--calendar');
    }
    const result = argument === '--calendar' ? expectedWindow(targetDate)
      : verifySample(JSON.parse(fs.readFileSync(argument, 'utf8')), targetDate);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { expectedWindow, verifySample };
