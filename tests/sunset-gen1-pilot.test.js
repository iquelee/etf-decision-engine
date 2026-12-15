'use strict';

/**
 * Node 16-compatible offline unit tests for release/sunset-gen1-pilot.js.
 * Zero network calls, zero CloudBase writes.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  SUNSET_TARGET_PARAMS,
  PRESERVED_AUDIT_KEYS,
  unwrapExtJson,
  parseArgs,
  extractParamMap,
  buildSunsetPlan,
  buildRollbackPlan,
  verifyPostSunsetAuthority,
  runSunset
} = require('../release/sunset-gen1-pilot');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    console.error(`  \u2717 ${name}`);
    throw err;
  }
}

function makeLiveParamDocs() {
  return [
    { key: 'gen1_authority', value: { v: 'CANARY' }, category: 'Gen-1-Canary', version: { $numberInt: '2' }, updated_at: '2026-09-10T08:18:00.000Z' },
    { key: 'ml_shadow_observe', value: { v: true }, category: 'Gen-1-Advisory', version: { $numberInt: '1' }, updated_at: '2026-09-01T08:19:56.798Z' },
    { key: 'ml_advisory_enabled', value: { v: true }, category: 'Gen-1-Advisory', version: { $numberInt: '1' }, updated_at: '2026-09-01T08:19:56.920Z' },
    { key: 'ml_fast_path_enabled', value: { v: true }, category: 'Gen-1-Advisory', version: { $numberInt: '1' }, updated_at: '2026-09-01T08:19:57.001Z' },
    { key: 'ml_execution_enabled', value: { v: false }, category: 'Gen-1-Advisory', version: { $numberInt: '1' } },
    { key: 'ml_gen1_frozen', value: { v: true }, category: 'Gen-1-Advisory', version: { $numberInt: '1' } },
    { key: 'ml_challenger_model_id', value: { v: 'HVT-A-ET-20260830' }, category: 'Gen-1-Advisory', version: { $numberInt: '1' } },
    { key: 'ml_shadow_bundle_id', value: { v: 'shadow-bundle-v1' }, category: 'Gen-1-Advisory', version: { $numberInt: '1' } }
  ];
}

function makeMockTransport(initialDocs) {
  const store = {
    param_config: initialDocs.map((d) => JSON.parse(JSON.stringify(d))),
    runtime_status: [{ expected_trade_date: '2026-12-14', gen1_authority: 'CANARY', gen1_formal_pilot: { trading_day: 10, published_adoptions: 0 } }],
    gen1_health_state: [{ current_health: 'OK', runtime_data_health: 'OK', economic_health: 'PENDING' }]
  };
  const calls = { queries: [], updates: [], inserts: [] };
  return {
    store,
    calls,
    query(col) {
      calls.queries.push(col);
      return (store[col] || []).map((d) => unwrapExtJson(JSON.parse(JSON.stringify(d))));
    },
    updateParam(key, docSet) {
      calls.updates.push({ key, docSet });
      const hit = store.param_config.find((d) => d.key === key);
      if (!hit) throw new Error(`Missing key on update: ${key}`);
      Object.assign(hit, docSet);
    },
    insertParam(doc) {
      calls.inserts.push(doc);
      store.param_config.push(JSON.parse(JSON.stringify(doc)));
    }
  };
}

console.log('== tests/sunset-gen1-pilot.test.js ==');

test('parseArgs defaults to dry-run', () => {
  const opts = parseArgs([]);
  assert.strictEqual(opts.mode, 'dry-run');
  assert.strictEqual(opts.confirmSunset, false);
});

test('parseArgs fails closed on --apply without --confirm-sunset', () => {
  assert.throws(() => parseArgs(['--apply']), /confirm-sunset/);
  assert.throws(() => parseArgs(['--apply', '--dry-run']), /互斥/);
  const ok = parseArgs(['--apply', '--confirm-sunset']);
  assert.strictEqual(ok.mode, 'apply');
  assert.strictEqual(ok.confirmSunset, true);
});

test('parseArgs fails closed on --rollback without snapshot or confirm', () => {
  assert.throws(() => parseArgs(['--rollback']), /from-snapshot|confirm-rollback/);
  assert.throws(() => parseArgs(['--rollback', '--from-snapshot=a.json']), /from-snapshot|confirm-rollback/);
  assert.throws(() => parseArgs(['--rollback', '--confirm-rollback']), /from-snapshot|confirm-rollback/);
  const ok = parseArgs(['--rollback', '--from-snapshot=snap.json', '--confirm-rollback']);
  assert.strictEqual(ok.mode, 'rollback');
  assert.strictEqual(ok.fromSnapshot, 'snap.json');
});

test('unwrapExtJson unwraps Extended JSON numbers, dates, and nested objects', () => {
  const unwrapped = unwrapExtJson({
    a: { $numberInt: '3' },
    b: { $numberDouble: '1.25' },
    c: { $numberLong: '1797256862073' },
    d: { $date: { $numberLong: '1797256862073' } },
    value: { v: true }
  });
  assert.strictEqual(unwrapped.a, 3);
  assert.strictEqual(unwrapped.b, 1.25);
  assert.strictEqual(unwrapped.c, 1797256862073);
  assert.strictEqual(typeof unwrapped.d, 'string');
  assert.strictEqual(unwrapped.value.v, true);
});

test('buildSunsetPlan generates 4 updates + 1 insert on CANARY state and is idempotent afterwards', () => {
  const docs = makeLiveParamDocs();
  const plan = buildSunsetPlan(docs, '2026-12-15T12:00:00.000Z');
  assert.strictEqual(plan.before_authority.gen1_authority, 'CANARY');
  assert.strictEqual(plan.simulated_after_authority.gen1_authority, 'OFF');
  assert.strictEqual(plan.simulated_after_authority.label, '已关闭');
  assert.strictEqual(plan.pending_writes.length, 5);
  assert.strictEqual(plan.pending_writes.filter((o) => o.op === 'update').length, 4);
  assert.strictEqual(plan.pending_writes.filter((o) => o.op === 'insert').length, 1);
  assert.strictEqual(plan.before_snapshot.preserved.ml_challenger_model_id, 'HVT-A-ET-20260830');
  assert.strictEqual(plan.before_snapshot.preserved.ml_execution_enabled, false);
  assert.strictEqual(plan.before_snapshot.preserved.ml_gen1_frozen, true);

  // Simulated post-sunset docs produce 0 writes
  const postDocs = Object.keys(SUNSET_TARGET_PARAMS).map((k) => ({
    key: k,
    value: { v: SUNSET_TARGET_PARAMS[k].value },
    version: 3
  }));
  const idem = buildSunsetPlan(postDocs, '2026-12-15T12:01:00.000Z');
  assert.strictEqual(idem.pending_writes.length, 0);
  const check = verifyPostSunsetAuthority(postDocs);
  assert.strictEqual(check.ok, true);
  assert.strictEqual(check.authority.gen1_authority, 'OFF');
  assert.strictEqual(check.authority.observe_enabled, false);
  assert.strictEqual(check.authority.production_write, false);
  assert.strictEqual(check.authority.auto_execution, false);
});

test('runSunset executes dry-run with zero writes, apply with snapshot+verify, and rollback restoring prior CANARY state', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gen1-sunset-test-'));
  const snapFile = path.join(tmpDir, 'before.json');
  try {
    const transport = makeMockTransport(makeLiveParamDocs());

    // 1. Dry-run
    const dryRes = runSunset({ mode: 'dry-run', envId: 'mock-env', nowIso: '2026-12-15T12:00:00.000Z' }, transport);
    assert.strictEqual(dryRes.writes_executed, 0);
    assert.strictEqual(transport.calls.updates.length, 0);
    assert.strictEqual(transport.calls.inserts.length, 0);
    assert.strictEqual(dryRes.before_authority.gen1_authority, 'CANARY');
    assert.strictEqual(dryRes.simulated_after_authority.gen1_authority, 'OFF');

    // 2. Apply with explicit confirm + snapshot
    const applyRes = runSunset({
      mode: 'apply',
      confirmSunset: true,
      snapshotOut: snapFile,
      envId: 'mock-env',
      nowIso: '2026-12-15T12:05:00.000Z'
    }, transport);
    assert.strictEqual(applyRes.writes_executed, 5);
    assert.strictEqual(applyRes.post_apply_verification.ok, true);
    assert.strictEqual(fs.existsSync(snapFile), true);

    const afterApplyMap = extractParamMap(transport.store.param_config).values;
    assert.strictEqual(afterApplyMap.gen1_authority, 'OFF');
    assert.strictEqual(afterApplyMap.ml_shadow_observe, false);
    assert.strictEqual(afterApplyMap.ml_advisory_enabled, false);
    assert.strictEqual(afterApplyMap.ml_fast_path_enabled, false);
    assert.strictEqual(afterApplyMap.ml_execution_enabled, false);
    assert.strictEqual(afterApplyMap.ml_gen1_frozen, true);
    for (let i = 0; i < PRESERVED_AUDIT_KEYS.length; i++) {
      const k = PRESERVED_AUDIT_KEYS[i];
      if (k === 'ml_challenger_model_id') assert.strictEqual(afterApplyMap[k], 'HVT-A-ET-20260830');
    }

    // 3. Rollback from snapshot
    const rbPlan = buildRollbackPlan(JSON.parse(fs.readFileSync(snapFile, 'utf8')), transport.store.param_config);
    assert.strictEqual(rbPlan.pending_writes.length, 4);

    const rbRes = runSunset({
      mode: 'rollback',
      fromSnapshot: snapFile,
      confirmRollback: true,
      envId: 'mock-env',
      nowIso: '2026-12-15T12:10:00.000Z'
    }, transport);
    assert.strictEqual(rbRes.writes_executed, 4);
    assert.strictEqual(rbRes.after_authority.gen1_authority, 'CANARY');

    const restoredMap = extractParamMap(transport.store.param_config).values;
    assert.strictEqual(restoredMap.gen1_authority, 'CANARY');
    assert.strictEqual(restoredMap.ml_shadow_observe, true);
    assert.strictEqual(restoredMap.ml_advisory_enabled, true);
    assert.strictEqual(restoredMap.ml_fast_path_enabled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`Passed ${passed} tests in tests/sunset-gen1-pilot.test.js`);
