import { hasValue, readField } from '../domain/provenance.js';
import { pctText, positionChangeText, withMissingText } from '../domain/display.js';

const ACTIONS = new Set(['BUILD', 'ADD', 'HOLD', 'WAIT', 'TACTICAL_REDUCE', 'STRATEGIC_REDUCE', 'EXIT']);
const ORDER_ACTIONS = new Set(['BUILD', 'ADD', 'TACTICAL_REDUCE', 'STRATEGIC_REDUCE', 'EXIT']);
const PENDING_LABEL = {
  POSITION_CHANGED: '待重新评估',
  POSITION_UNCONFIRMED: '待核对持仓',
  POSITION_SPLIT_CHANGED: '待重新评估',
  POSITION_SPLIT_UNCONFIRMED: '分仓待确认'
};
const PENDING_REASON = {
  POSITION_CHANGED: '持仓已变化，待重新评估',
  POSITION_UNCONFIRMED: '仓位资料待核对',
  POSITION_SPLIT_CHANGED: '分仓已变化，待重新评估',
  POSITION_SPLIT_UNCONFIRMED: '核心仓与交易仓待核对，执行建议暂缓'
};

// The engine's signed gap is calculated against the holding at decision time.
// Never derive an adjustment from the mutable current holding or strategy target.
export function executionSummary(action, suggested, gap) {
  const value = hasValue(gap) ? gap.value : null;
  if (!hasValue(action) || !ACTIONS.has(action.value) || !hasValue(suggested) ||
      !Number.isFinite(suggested.value) || !Number.isFinite(value)) {
    return { state: 'unknown', text: '执行仓位待确认' };
  }
  if (value === 0) return { state: 'steady', text: '本次无需调整' };
  return { state: 'adjust', text: '本次有调整', deltaText: positionChangeText(gap).text };
}

export function adaptCurrentExecution(action, suggested, gap, current, prov) {
  const alreadyFlat = current?.reason === 'ALREADY_FLAT' && current.action === 'WAIT'
    && current.suggested_position === 0 && current.position_gap === 0;
  const unchangedHolding = current?.reason === 'NO_POSITION_ADJUSTMENT' && current.action === 'HOLD'
    && Number.isFinite(current.suggested_position) && current.suggested_position > 0 && current.position_gap === 0;
  if (alreadyFlat || unchangedHolding) {
    return {
      action: readField(current, 'action', prov),
      suggested: readField(current, 'suggested_position', prov),
      gap: readField(current, 'position_gap', prov),
      reason: current.reason,
      summary: { state: 'steady', text: alreadyFlat ? '已空仓，无需卖出' : '本次无需调整' }
    };
  }
  if (Object.hasOwn(PENDING_REASON, current?.reason)) {
    const text = PENDING_REASON[current.reason];
    const pending = readField({}, 'current_execution', prov);
    return {
      action: pending, suggested: pending, gap: pending,
      reason: current.reason, actionText: '待确认', summary: { state: 'unknown', text }
    };
  }
  const summary = executionSummary(action, suggested, gap);
  const directional = ORDER_ACTIONS.has(action.value);
  if (directional && summary.state === 'unknown') {
    const pending = readField({}, 'current_execution', prov);
    return {
      action, suggested: pending, gap: pending, reason: 'EXECUTION_UNCONFIRMED',
      actionText: '待确认', summary
    };
  }
  if (directional && summary.state === 'steady') {
    return {
      action, suggested, gap, reason: 'ZERO_ADJUSTMENT', actionText: '暂无可执行调整',
      summary: { state: 'steady', text: '本批建议净调整为 0 个百分点' }
    };
  }
  return { action, suggested, gap, reason: null, summary };
}

export function executionPositionText(field, execution, isChange = false) {
  return withMissingText(isChange ? positionChangeText(field) : pctText(field),
    PENDING_LABEL[execution.reason] || '待确认', execution.summary.text);
}

export function actualPositionText(field) {
  return withMissingText(pctText(field), '待核对', '当前持仓资料不足，请核对登记记录。');
}

export function currentOverAllocation(execution, publishedLabel) {
  if (execution.reason === 'ALREADY_FLAT') return '已空仓';
  return execution.summary.state === 'unknown' && execution.reason ? '待核对' : publishedLabel;
}
