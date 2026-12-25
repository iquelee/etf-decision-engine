'use strict';

/**
 * 654b370 纯 V3 Core 收口测试（Node 16 兼容，仅使用内置 assert）。
 *
 * 覆盖：
 *   1. decision-v3.js（V3.6.3）黄金横盘试探仅允许绕过软结构检查，风控/追高/冷静期/额度/环境仍硬约束
 *   2. 周线破坏等决定性规则优先于常规加仓门槛说明（actionReason.code）
 *   3. run-position-state.js：extractPositionState + readPublishedPositionState 版本化往返、旧回放兼容、篡改拒读
 *   4. v3-shadow.js：mergeShadowOutputs(null, ...) 空值容错，且 trendStageEnabled=false 保留 V3 诊断字段
 *   5. v365-run-integrity.js：publishCandidateFirst 使用传入 expected_pointer 并拒绝过期指针 CAS
 */
const assert = require('assert');
const createV3Decision = require('../src/common/utils/decision-v3');
const { extractPositionState, readPublishedPositionState } = require('../src/common/utils/run-position-state');
const { mergeShadowOutputs } = require('../src/common/utils/v3-shadow');
const { dailySha, replayRecordId } = require('../src/common/utils/core-daily-input');
const integrity = require('../src/common/utils/v365-run-integrity');
const { createMemoryAdapter } = require('../scripts/lib/v365-p3-memory-adapter');

const rules = createV3Decision();

const gold = {
  etf: { code: '518880' },
  snapshot: { w_state: 'W3' },
  trendStage: 'S3',
  positions: { current_position: 0 },
  finalTarget: 2.5,
  gap: 2.5,
  addMode: '横盘加仓',
  params: { v3_build_first_lot_pct: 5 },
  portfolio: { market_regime: 'range' },
  eligibilityOverall: 'pause',
  addEligibility: {
    structure: 'pause',
    fund: 'ok',
    chase: 'ok',
    limit: 'ok',
    sector: 'ok',
    risk: 'ok',
    cooldown: 'ok',
    regime: 'ok'
  }
};

function runSyncTests() {
  let passed = 0;

  // 1. 黄金横盘试探仅绕过软结构检查
  assert.strictEqual(rules.strategyRevision, 'v3.6.3');
  assert.strictEqual(rules.runStateMachine({ ...gold }), 'BUILD');
  assert.strictEqual(rules.runStateMachine({ ...gold, params: { v3_build_first_lot_pct: 6 } }), 'WAIT');
  assert.strictEqual(rules.runStateMachine({ ...gold, eligibilityOverall: 'forbid' }), 'WAIT');
  for (const check of ['fund', 'chase', 'limit', 'sector', 'risk', 'cooldown', 'regime']) {
    const ctx = { ...gold, addEligibility: { ...gold.addEligibility, [check]: 'pause' } };
    assert.strictEqual(rules.runStateMachine(ctx), 'WAIT', `${check} pause must block gold probe`);
  }
  passed += 1;
  console.log('  ✓ 1. gold setup uses effective first-lot size and only bypasses soft setup checks');

  // 2. 决定性周线规则优先于缺口说明
  const weeklyInput = { ...gold, etf: { code: '159582' }, snapshot: { w_state: 'W4' }, trendStage: 'S1', gap: 1.5 };
  assert.strictEqual(rules.runStateMachine(weeklyInput), 'WAIT');
  assert.strictEqual(weeklyInput.actionReason.code, 'WEEKLY_WEAK');
  assert.strictEqual(weeklyInput.actionReason.text, '周线趋势偏弱');
  passed += 1;
  console.log('  ✓ 2. decisive weekly rule takes precedence over gap explanation');

  // 3. v3-shadow 空值容错与诊断字段保留
  const v3Sample = {
    final_target: 12,
    risk_adjusted_target: 12,
    final_action: 'HOLD',
    trend_stage: 'S3',
    trend_stage_primary: 'S3',
    trend_stage_overlay: 'normal',
    trend_quality_score: 0.72,
    trend_stage_state: { stage: 'S3' },
    raw_target_position: 15,
    binding_constraint: 'none',
    factor_breakdown: { m: 1 },
    stage_factor: 0.8,
    market_factor: 1,
    defense_score: 0.1,
    defense_penalty: 0,
    shock_context: { shock_active: false },
    shock_state: null,
    slow_break_score: 0,
    main_rally_utilization: 0.5,
    momentum_acceleration: true,
    profile_type: 'trend_driven'
  };
  const nullShadow = mergeShadowOutputs(null, v3Sample, { v3_6_1_enabled: true }, true);
  assert.strictEqual(nullShadow.v38_target, null);
  assert.strictEqual(nullShadow.v38_action, null);
  assert.strictEqual(nullShadow.v38_final_action, null);
  assert.strictEqual(nullShadow._shadow_secondary_action, null);
  assert.strictEqual(nullShadow.final_target, 12);

  const v38Sample = { final_target: 10, final_action: 'WAIT' };
  const legacyPrimary = mergeShadowOutputs(v38Sample, v3Sample, { v3_6_1_enabled: true }, false);
  assert.strictEqual(legacyPrimary.final_target, 10);
  assert.strictEqual(legacyPrimary.trend_stage, 'S3');
  assert.strictEqual(legacyPrimary.trend_quality_score, 0.72);
  assert.strictEqual(legacyPrimary.momentum_acceleration, true);
  assert.strictEqual(legacyPrimary.profile_type, 'trend_driven');
  passed += 1;
  console.log('  ✓ 3. mergeShadowOutputs tolerates null v38Result and preserves V3 diagnostics');

  return passed;
}

async function runAsyncTests() {
  let passed = 0;

  // 4. run-position-state 版本化往返 / 旧回放兼容 / 篡改拒读
  const codes = ['513310', '518880'];
  const store = createMemoryAdapter();
  const sampleState = extractPositionState({
    suggested_core: 10,
    suggested_trade: 5,
    core_ratio_grade: 'HIGH',
    pending_grade: null,
    pending_since: null,
    core_ratio_changed_at: '2026-12-20',
    trade_ratio_grade: 'MID',
    trade_pending_grade: null,
    trade_pending_since: null,
    trade_changed_at: '2026-12-21',
    trend_stage_state: { stage: 'S3' },
    shock_state: null,
    slow_break_history: [{ score: 1, lowerHigh: false, lowerLow: false }]
  });
  const replayJson = JSON.stringify({
    engine_position_state: {
      version: 1,
      parent_run_id: null,
      rows: codes.map(code => ({ code, state: sampleState }))
    }
  });
  const runId = 'run-v1';
  const ref = replayRecordId(runId);
  const sha = dailySha(replayJson);
  await store.putManifest({ run_id: runId, status: 'COMPLETE', validation_passed: true, expected_codes: codes, core_replay_ref: ref, core_replay_sha256: sha });
  await store.putManifest({ run_id: ref, kind: 'core_replay', parent_run_id: runId, core_replay_sha256: sha, core_replay_json: replayJson });
  const pointer = { run_id: runId, revision: 1 };
  const loaded = await readPublishedPositionState(store, pointer);
  assert.strictEqual(loaded.size, 2);
  assert.deepStrictEqual(loaded.get('513310'), sampleState);

  // 旧回放（无 engine_position_state）回退读取 technicalFields
  const legacyReplay = JSON.stringify({
    decisions: {
      '513310': { registered_position: { trend_stage_state: { stage: 'S2' }, shock_state: { active: false }, slow_break_history: [] } }
    }
  });
  const legacyId = 'run-legacy';
  const legacyRef = replayRecordId(legacyId);
  const legacySha = dailySha(legacyReplay);
  await store.putManifest({ run_id: legacyId, status: 'COMPLETE', validation_passed: true, expected_codes: codes, core_replay_ref: legacyRef, core_replay_sha256: legacySha });
  await store.putManifest({ run_id: legacyRef, kind: 'core_replay', parent_run_id: legacyId, core_replay_sha256: legacySha, core_replay_json: legacyReplay });
  const legacyLoaded = await readPublishedPositionState(store, { run_id: legacyId, revision: 1 });
  assert.deepStrictEqual(legacyLoaded.get('513310'), { trend_stage_state: { stage: 'S2' }, shock_state: { active: false }, slow_break_history: [] });

  // 篡改 replay json 必须 fail-closed
  await store.putManifest({ run_id: ref, kind: 'core_replay', parent_run_id: runId, core_replay_sha256: sha, core_replay_json: replayJson + ' ' });
  let threw = false;
  try {
    await readPublishedPositionState(store, pointer);
  } catch (e) {
    threw = e.message === 'ACTIVE_POSITION_STATE_REPLAY_INVALID';
  }
  assert.strictEqual(threw, true, 'tampered replay must throw ACTIVE_POSITION_STATE_REPLAY_INVALID');
  passed += 1;
  console.log('  ✓ 4. run-position-state round-trip, legacy fallback, and tamper rejection');

  // 5. publishCandidateFirst 使用 expected_pointer 拒绝并发过期指针
  const casStore = createMemoryAdapter();
  const tradeDate = '2026-10-28';
  await casStore.compareAndSetPointer('production', null, { run_id: 'r1', revision: 1, expected_trade_date: tradeDate });
  const stalePointer = await casStore.getPointer('production');
  // 模拟另一进程先推进指针到 revision 2
  await casStore.compareAndSetPointer('production', stalePointer, { run_id: 'r2', revision: 2, expected_trade_date: tradeDate });
  const res = await integrity.publishCandidateFirst({
    store: casStore,
    scope: 'production',
    manifest: { run_id: 'r3', revision: 2, expected_trade_date: tradeDate, expected_codes: ['513310'] },
    expected_codes: ['513310'],
    decisions: [{ code: '513310', decision_date: tradeDate, ok: true }],
    portfolio: { snapshot_date: tradeDate },
    expected_pointer: stalePointer,
    allowPromotion: true
  });
  assert.strictEqual(res.promoted, false, 'stale expected_pointer must fail CAS promotion');
  const afterPtr = await casStore.getPointer('production');
  assert.strictEqual(afterPtr.run_id, 'r2');
  assert.strictEqual(afterPtr.revision, 2);
  passed += 1;
  console.log('  ✓ 5. publishCandidateFirst pins expected_pointer and blocks stale CAS promotion');

  return passed;
}

(async () => {
  const s = runSyncTests();
  const a = await runAsyncTests();
  console.log(`\n${s + a} passed, 0 failed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
