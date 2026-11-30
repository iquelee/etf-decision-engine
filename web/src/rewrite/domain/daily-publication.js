import calendar from '../../../../src/common/data/cn-trading-calendar.v1.json' with { type: 'json' };

const holidays = new Set(calendar.holidays);
const specialTradingDays = new Set(calendar.special_trading_days);
const { start, end } = calendar.coverage;
const DAY_MS = 24 * 60 * 60 * 1000;
const MARKET_CLOSE = calendar.session_rule.session_close_local;
// The 22:00 daily pipeline has one hour to publish before the UI flags a delay.
const PUBLICATION_DEADLINE = '23:00';

function isTradingDay(date) {
  if (specialTradingDays.has(date)) return true;
  const weekday = new Date(date).getUTCDay();
  return weekday > 0 && weekday < 6 && !holidays.has(date);
}

export function formatBeijingTime(value) {
  if (value == null || value === '') return null;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

export function dailyPublication(now) {
  const beijing = formatBeijingTime(now);
  if (!beijing || !calendar.coverage.seeded) return null;
  const [today, time] = beijing.split(' ');
  if (today < start || today > end) return null;

  const tradingToday = isTradingDay(today);
  if (tradingToday && time >= PUBLICATION_DEADLINE) return { today, due: today, waiting: false };

  const waiting = tradingToday && time >= MARKET_CLOSE;
  for (let ms = Date.parse(today) - DAY_MS; ms >= Date.parse(start); ms -= DAY_MS) {
    const day = new Date(ms).toISOString().slice(0, 10);
    if (isTradingDay(day)) return { today, due: day, waiting };
  }
  return null;
}

export function assessDailyPublication(value, publication) {
  const date = typeof value === 'string' ? value.slice(0, 10) : null;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? new Date(date) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    return { level: 'MISSING', text: '无时间戳' };
  }
  if (!publication) return { level: 'UNKNOWN', text: '暂无法核对时效', detail: '当前时刻或交易日历覆盖不足' };
  const { today, due, waiting } = publication;
  if (date > today || (date >= start && !isTradingDay(date))) {
    return { level: 'UNKNOWN', text: '交易日待核对', detail: '接口日期与交易日历不一致' };
  }

  const detail = '当前应到交易日 ' + due;
  if (date < due) return { level: 'STALE', text: '数据滞后', detail };
  if (date === today) return { level: 'FRESH', text: '已更新至当日', detail };
  if (waiting) return { level: 'PENDING', text: '等待当日更新', detail: '当日日线发布窗口至北京时间 ' + PUBLICATION_DEADLINE };
  return { level: 'FRESH', text: '已更新至上一交易日', detail };
}
