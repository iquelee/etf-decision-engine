import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adaptDashboard } from '../../src/rewrite/adapters/dashboard.js';
import { adaptCurrentExecution } from '../../src/rewrite/adapters/execution.js';
import { adaptProduction } from '../../src/rewrite/adapters/production.js';
import { hasValue, provided, readField } from '../../src/rewrite/domain/provenance.js';
import { fetchTaskLabel, fetchSourceLabel } from '../../src/utils/core-fetch-log.js';

test('asset and execution decisions use their own exact sources and units', () => {
  const card = {
    code: '159582', name: '半导体设备 ETF', action: 'WAIT', current_position: 0,
    suggest_position: 0, position_gap: 0, final_target: 1.5, trend_stage: 'S1',
    decision_reason: { code: 'WEEKLY_WEAK', text: '周线趋势偏弱' }
  };
  const raw = {
    cards: [card], overview: { market_regime: 'crisis', snapshot_market_regime: 'defensive' },
    three_questions: { market_status: '进攻' }
  };
  const vm = adaptDashboard(raw);
  assert.equal(vm.market.regimeLabel, '系统性风险');
  const row = vm.cards.value[0].display;
  assert.equal(row.current.text, '0.0%');
  assert.equal(row.target.text, '1.5%');
  assert.equal(row.suggested.text, '0.0%');
  assert.equal(row.waitReasonText, '周线趋势偏弱');
  assert.equal(row.trendStageText, '筑底');
  assert.equal(adaptDashboard({ ...raw, overview: {} }).market.regimeCode, null);
});

test('a policy action with a zero adjustment is clearly marked without changing the recorded action', () => {
  const action = provided('STRATEGIC_REDUCE');
  const result = adaptCurrentExecution(action, provided(1.9), provided(0), null);
  assert.equal(result.action, action);
  assert.equal(result.actionText, '暂无可执行调整');
  assert.equal(result.summary.state, 'steady');
  const pending = adaptCurrentExecution(action, provided(0), provided(-1.9), { reason: 'POSITION_CHANGED' });
  assert.equal(pending.actionText, '待确认');
  assert.equal(pending.summary.state, 'unknown');
  const missingGap = adaptCurrentExecution(action, provided(0), readField({}, 'position_gap'), null);
  assert.equal(missingGap.actionText, '待确认');
  assert.equal(missingGap.action, action);
  assert.equal(hasValue(missingGap.suggested), false);
});

test('administration shows the recorded strategy revision and readable collection names', () => {
  const model = adaptProduction({
    authority: { available: true, active_run_id: 'fixture', latest_fallback_used: false, finality_status: 'COMPLETE' },
    version_identity: { strategy_version: 'v3.6.1', strategy_revision: 'v3.6.1-core.1' }
  });
  assert.equal(model.strategy, 'v3.6.1-core.1');
  assert.equal(model.finalityText, '已发布');
  assert.equal(fetchTaskLabel('dailyFetch-retry'), '日线补采');
  assert.equal(fetchSourceLabel('sina-identity-qfq'), '新浪行情');
  assert.equal(fetchTaskLabel('RAW_FUTURE_TASK'), '其他采集任务');
});
