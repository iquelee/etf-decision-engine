import { hasValue, readField } from '../domain/provenance.js';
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

export function adaptCurrentExecution(action, suggested, gap, current, prov) {
  if (current?.reason === 'ALREADY_FLAT' && current.action === 'WAIT'
      && current.suggested_position === 0 && current.position_gap === 0) {
    return {
      action: readField(current, 'action', prov),
      suggested: readField(current, 'suggested_position', prov),
      gap: readField(current, 'position_gap', prov),
      alreadyFlat: true,
      summary: { state: 'steady', text: '已空仓，无需卖出' }
    };
  }
  return { action, suggested, gap, alreadyFlat: false, summary: executionSummary(action, suggested, gap) };
}
