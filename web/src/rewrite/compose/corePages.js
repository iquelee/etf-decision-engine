import { api, admin } from '../api.js';
import { adaptFundamentals, adaptIntel } from '../adapters/fundamentals.js';
import { adaptReview } from '../adapters/review.js';
import { adaptFetchLog, fetchStatusLabel, fetchStatusTone } from '../adapters/adminRuntime.js';
import { useCoreReadPage } from './useCoreReadPage.js';
import { rawText, dateText, dateTimeText, pctText, scoreText } from '../domain/display.js';
import { actionLabel } from '../domain/labels.js';
import { hasValue } from '../domain/provenance.js';
import { coreFetchLogRows } from '../../utils/core-fetch-log.js';

export function useCoreIntel() {
  return useCoreReadPage(async () => {
    const [fundamentals, intel] = await Promise.allSettled([api.fundamentals(), api.intel()]);
    if (fundamentals.status === 'rejected' && intel.status === 'rejected') throw fundamentals.reason;
    const f = adaptFundamentals(fundamentals.value);
    const i = adaptIntel(intel.value);
    return {
      fundamentalsAvailable: f.available,
      intelAvailable: i.available,
      cards: (f.cards.value || []).map((card) => ({
        code: rawText(card.code).text,
        name: rawText(card.name).text,
        state: rawText(card.fState).text,
        score: scoreText(card.fScore).text,
        updated: dateTimeText(card.updatedAt).text,
        indicators: (card.indicators.value || []).map((row) => ({
          name: rawText(row.name).text, value: rawText(row.value).text,
          unit: hasValue(row.unit) ? row.unit.value : '',
          date: dateText(row.dataDate).text, source: rawText(row.sourceLabel).text
        }))
      })),
      items: (i.items.value || []).map((item) => ({
        title: rawText(item.title).text,
        time: dateTimeText(item.time).text,
        type: rawText(item.typeLabel).text,
        detail: hasValue(item.detail) && typeof item.detail.value === 'string' ? item.detail.value : ''
      }))
    };
  });
}

export function useCoreReview(filters) {
  return useCoreReadPage(async () => {
    const raw = await api.review(filters.from || undefined, filters.to || undefined);
    const review = adaptReview(raw);
    if (!review.available) return null;
    return {
      incomplete: raw.history?.status !== 'OK',
      decisionsAvailable: hasValue(review.decisions),
      tradesAvailable: hasValue(review.trades),
      decisions: (review.decisions.value || []).map((row) => ({
        code: row.code.value, date: dateText(row.decisionDate).text, action: row.finalAction.value,
        actionText: actionLabel(row.finalAction.value), target: pctText(row.finalTarget).text,
        suggested: pctText(row.suggestedPosition).text, current: pctText(row.currentPosition).text
      })),
      trades: (review.trades.value || []).map((row) => ({
        date: dateText(row.tradeDate).text, code: rawText(row.code).text,
        action: row.action.value === 'buy' ? '买入' : row.action.value === 'sell' ? '卖出' : '未提供',
        positionAfter: pctText(row.positionAfter).text
      }))
    };
  });
}

export function useCoreProduction() {
  return useCoreReadPage(async () => {
    const result = await api.dashboard();
    const authority = result?.authority;
    if (authority?.available !== true || !authority.active_run_id || authority.latest_fallback_used !== false) return null;
    return {
      runId: authority.active_run_id,
      tradeDate: authority.expected_trade_date,
      revision: authority.active_revision,
      finality: authority.finality_status,
      release: result.version_identity?.release_version,
      strategy: result.version_identity?.strategy_version
    };
  });
}

export function useCoreFetchLog() {
  return useCoreReadPage(async () => {
    const raw = await admin.fetchLog();
    const log = adaptFetchLog({ list: coreFetchLogRows(raw?.list) });
    if (!log.available) return null;
    return log.list.value.map((row) => ({
      time: dateTimeText(row.fetchTime).text,
      source: rawText(row.source).text,
      task: rawText(row.taskName).text,
      status: fetchStatusLabel(row.status.value),
      tone: fetchStatusTone(row.status.value),
      count: row.itemCount.value ?? '—',
      error: hasValue(row.error) && typeof row.error.value === 'string' ? row.error.value : ''
    }));
  });
}
