import { api, admin } from '../api.js';
import { adaptFundamentals, adaptIntel } from '../adapters/fundamentals.js';
import { adaptReview } from '../adapters/review.js';
import { adaptProduction } from '../adapters/production.js';
import { adaptCoreFetchHealth, adaptFetchLog, fetchStatusLabel, fetchStatusTone } from '../adapters/adminRuntime.js';
import { useCoreReadPage } from './useCoreReadPage.js';
import { rawText, dateText, dateTimeText, pctText, positionChangeText, scoreText, withMissingText } from '../domain/display.js';
import { actionLabel, stateLabel } from '../domain/labels.js';
import { hasValue } from '../domain/provenance.js';
import { coreFetchLogRows, fetchTaskLabel, fetchSourceLabel } from '../../utils/core-fetch-log.js';

export function useCoreIntel() {
  return useCoreReadPage(async () => {
    const [fundamentals, intel] = await Promise.allSettled([api.fundamentals(), api.intel()]);
    if (fundamentals.status === 'rejected' && intel.status === 'rejected') throw fundamentals.reason;
    const f = adaptFundamentals(fundamentals.value);
    const i = adaptIntel(intel.value);
    return {
      fundamentalsPhase: fundamentals.status === 'rejected' ? 'error' : hasValue(f.cards) ? 'ready' : 'unavailable',
      intelPhase: intel.status === 'rejected' ? 'error' : hasValue(i.items) ? 'ready' : 'unavailable',
      cards: (f.cards.value || []).map((card) => ({
        code: rawText(card.code).text,
        name: rawText(card.name).text,
        state: hasValue(card.fState) ? stateLabel(card.fState.value) : '待评估',
        score: withMissingText(scoreText(card.fScore), '待评估').text,
        updated: hasValue(card.updatedAt) ? dateTimeText(card.updatedAt).text : '',
        indicators: (card.indicators.value || []).map((row) => ({
          name: rawText(row.name).text, value: rawText(row.value).text,
          unit: hasValue(row.unit) ? row.unit.value : '',
          date: hasValue(row.dataDate) ? dateText(row.dataDate).text : '',
          source: hasValue(row.sourceLabel) ? rawText(row.sourceLabel).text : ''
        }))
      })),
      items: (i.items.value || []).map((item) => ({
        title: rawText(item.title).text,
        time: hasValue(item.time) ? dateTimeText(item.time).text : '',
        type: hasValue(item.typeLabel) ? rawText(item.typeLabel).text : '',
        detail: hasValue(item.detail) && typeof item.detail.value === 'string' ? item.detail.value : ''
      }))
    };
  });
}

export function useCoreReview(filters) {
  return useCoreReadPage(async () => {
    const { from, to } = filters;
    const raw = await api.review(from || undefined, to || undefined);
    const review = adaptReview(raw);
    if (!review.available) return null;
    return {
      incomplete: raw.history?.status !== 'OK',
      decisionsAvailable: hasValue(review.decisions),
      tradesAvailable: hasValue(review.trades),
      decisions: (review.decisions.value || []).map((row) => ({
        code: row.code.value, date: dateText(row.decisionDate).text, action: row.finalAction.value,
        actionText: hasValue(row.finalAction) ? actionLabel(row.finalAction.value) : '未记录',
        target: withMissingText(pctText(row.finalTarget), '未记录').text,
        suggested: withMissingText(pctText(row.suggestedPosition), '未记录').text,
        adjustment: Number.isFinite(row.positionGap.value)
          ? row.positionGap.value === 0 ? '无需调整（0 个百分点）' : positionChangeText(row.positionGap).text
          : '未记录',
        current: withMissingText(pctText(row.currentPosition), '未记录').text
      })),
      trades: (review.trades.value || []).filter(({ tradeDate }) => {
        if (!from && !to) return true;
        if (typeof tradeDate.value !== 'string') return false;
        const date = tradeDate.value.slice(0, 10);
        return (!from || date >= from) && (!to || date <= to);
      }).map((row) => ({
        date: dateText(row.tradeDate).text, code: rawText(row.code).text,
        action: row.action.value === 'buy' ? '买入' : row.action.value === 'sell' ? '卖出' : '未记录',
        positionAfter: withMissingText(pctText(row.positionAfter), '未记录').text
      }))
    };
  });
}

export function useCoreProduction() {
  return useCoreReadPage(async () => adaptProduction(await api.dashboard()));
}

export function useCoreFetchLog() {
  return useCoreReadPage(async () => {
    const raw = await admin.fetchLog();
    const log = adaptFetchLog({ list: coreFetchLogRows(raw?.list) });
    if (!hasValue(log.list)) throw new Error('抓取日志返回异常，请重试。');
    const rows = log.list.value.map((row) => ({
      time: dateTimeText(row.fetchTime).text,
      source: fetchSourceLabel(row.source.value),
      task: fetchTaskLabel(row.taskName.value),
      status: fetchStatusLabel(row.status.value),
      tone: fetchStatusTone(row.status.value),
      count: row.itemCount.value ?? '未记录',
      error: hasValue(row.error) && typeof row.error.value === 'string' ? row.error.value : ''
    }));
    return { rows, ...adaptCoreFetchHealth(raw) };
  });
}
