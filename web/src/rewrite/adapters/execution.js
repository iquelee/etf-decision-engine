import { hasValue } from '../domain/provenance.js';
import { formatPercent } from '../domain/format.js';

const ACTIONS = new Set(['BUILD', 'ADD', 'HOLD', 'WAIT', 'TACTICAL_REDUCE', 'STRATEGIC_REDUCE', 'EXIT']);

// The engine's signed gap is calculated against the holding at decision time.
// Never derive an adjustment from the mutable current holding or strategy target.
export function executionSummary(action, suggested, gap) {
  const value = hasValue(gap) ? gap.value : null;
  if (!hasValue(action) || !ACTIONS.has(action.value) || !hasValue(suggested) ||
      !Number.isFinite(suggested.value) || !Number.isFinite(value)) {
    return { state: 'unknown', text: '执行仓位待确认' };
  }
  if (value === 0) return { state: 'steady', text: '本次无需调整' };
  return { state: 'adjust', text: '本次有调整', deltaText: formatPercent(value, 1, true).replace('%', ' 个百分点') };
}
