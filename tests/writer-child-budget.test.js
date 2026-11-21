'use strict';
// Offline monotonic clocks and real journal/entry adapters. No wall-clock or
// platform qualification is inferred from synthetic durations.
const assert = require('assert');
const {fixture} = require('./writer-worker-bootstrap.test');
const {childBudgets, plans} = require('../release/writer-worker-bootstrap');
const journal = require('../release/writer-admission-journal');
const adapter = require('../release/writer-journal-cloudbase');
const entry = require('../release/writer-entry');
const {setup} = require('./writer-direct-caller.test');
const key = Buffer.alloc(32, 11);
const proof = {reference: 'fixture:terminal', entries_closed: true, executions_terminal: true, retries_accounted_for: true};
async function pair(producer, clock) {
  const f = await fixture(producer, true, 'candidate-node24-v1', clock);
  const childName = producer === 'fetchDailyData' ? 'materializeIndicators' : 'runDecisionEngine';
  const binding = {environment: f.binding.environment, scope: 'production/' + childName};
  f.b.seed(adapter.id(binding, 'control'), adapter.encodeControl(journal.initial(binding), binding));
  const store = adapter.createProductionStore({database: f.database, binding});
  assert((await journal.apply(store, binding, {type: 'activate', owner: 'new', revision: 0, proof})).ok);
  const state = {calls: [], loads: 0};
  const child = entry.createWorker({store, binding, key, target: plans[childName].target, owner: 'new',
    runtimeIdentity: () => ({environment: binding.environment, function_name: plans[childName].target, node_major: 24}),
    loadMain: async () => {state.loads++;return async data => ({ok: false, original: data});}});
  f.state.call = async (request, options) => {
    state.calls.push({request, options});
    return {requestId: 'fixture:budget-sdk', result: await child(request.data, {})};
  };
  const invoke = async (sdk, data, options) => (await sdk.init({}).callFunction({name: childName, data}, options)).result;
  return {...f, childStore: store, childBinding: binding, childState: state, invoke};
}
async function main() {
  assert(Object.isFrozen(childBudgets));
  assert.deepStrictEqual(Object.keys(childBudgets).sort(), ['adminGateway', 'fetchDailyData', 'materializeIndicators']);
  const inventory = require('../release/runtime24-writer-inventory.json').functions;
  for (const [name, budget] of Object.entries(childBudgets)) {
    assert(Object.isFrozen(budget));
    assert.strictEqual(budget.parentTimeoutMs, inventory.find(f => f.FunctionName === name).Timeout * 1000);
    assert.strictEqual(budget.finishReserveMs, 10000);
  }
  for (const [producer, elapsed, expected] of [
    ['fetchDailyData', 60000, 50000], ['materializeIndicators', 25000, 85000], ['adminGateway', 8000, 42000]
  ]) {
    let now = 1000;const f = await pair(producer, () => now);
    f.state.handler = async (sdk, data) => {now += elapsed;return f.invoke(sdk, data);};
    const value = await f.bootstrap.main(await f.wire('fixture:budget:' + producer), f.context);
    assert.strictEqual(value.outcome, 'COMPLETE');assert.deepStrictEqual(value.result, {ok: false, original: {force: true}});
    assert.deepStrictEqual(f.childState.calls[0].options, {timeout: expected, retryOptions: {retries: 0}});
    assert.strictEqual(f.childState.loads, 1);
    assert.strictEqual((await f.store.read(f.binding)).state, 'ACTIVE');
    assert.strictEqual((await f.childStore.read(f.childBinding)).state, 'ACTIVE');
  }
  // The observed 17.68-second materializer body no longer exceeds the caller's
  // available budget. It is a synthetic observation, not a real latency test.
  let time = 0;const observed = await pair('fetchDailyData', () => time);
  const native = observed.state.call;
  observed.state.call = async (request, options) => {
    assert(options.timeout > 17680);time += 17680;return native(request, options);
  };
  observed.state.handler = async (sdk, data) => {time += 55000;return observed.invoke(sdk, data);};
  assert.strictEqual((await observed.bootstrap.main(await observed.wire('fixture:observed-duration'), observed.context)).outcome, 'COMPLETE');
  assert.strictEqual(observed.childState.calls[0].options.timeout, 55000);
  // Exhaustion sends nothing. A caught error still leaves the parent UNKNOWN;
  // the child has neither been held nor given a receipt for nonexistent work.
  for (const elapsed of [109001, 110000, 120000]) {
    let now = 0;const f = await pair('fetchDailyData', () => now);
    f.state.handler = async (sdk, data) => {now = elapsed;try {return await f.invoke(sdk, data);} catch (_) {return {ok: true};}};
    assert.strictEqual((await f.bootstrap.main(await f.wire('fixture:exhausted:' + elapsed), f.context)).outcome, 'UNKNOWN');
    assert.strictEqual(f.childState.calls.length, 0);assert.strictEqual(f.childState.loads, 0);
    assert.strictEqual((await f.store.read(f.binding)).state, 'HOLD');
    assert.strictEqual((await f.childStore.read(f.childBinding)).state, 'ACTIVE');
    assert.strictEqual((await f.childStore.read(f.childBinding)).active, null);
    assert.strictEqual(f.b.rows().filter(row => row.scope === f.childBinding.scope && row.kind !== 'control').length, 0);
  }
  // A second warm invocation must not replace the first one's start time even
  // when its own admission is denied while the first waits in the business code.
  let now = 0, release, started;
  const gate = new Promise(resolve => {release = resolve;}), entered = new Promise(resolve => {started = resolve;});
  const concurrent = await pair('fetchDailyData', () => now);
  concurrent.state.handler = async (sdk, data) => {started();await gate;return concurrent.invoke(sdk, data);};
  const pending = concurrent.bootstrap.main(await concurrent.wire('fixture:first-budget'), concurrent.context);await entered;
  now = 40000;
  assert.strictEqual((await concurrent.bootstrap.main(await concurrent.wire('fixture:busy-budget'), concurrent.context)).executed, false);
  now = 50000;release();assert.strictEqual((await pending).outcome, 'COMPLETE');
  assert.strictEqual(concurrent.childState.calls[0].options.timeout, 60000);
  now = 200000;concurrent.state.handler = async (sdk, data) => {now += 70000;return concurrent.invoke(sdk, data);};
  assert.strictEqual((await concurrent.bootstrap.main(await concurrent.wire('fixture:warm-budget'), concurrent.context)).outcome, 'COMPLETE');
  assert.strictEqual(concurrent.childState.calls[1].options.timeout, 40000);
  // Control reads also consume time; a larger explicit business override cannot
  // extend the parent's deadline. A smaller original timeout is preserved.
  for (const [supplied, remaining, expected] of [[135000, 42000.9, 42000], [5000, 42000, 5000]]) {
    const f = await setup(data => data);
    const result = await f.caller('fixture:clamp', {remainingTimeMs: () => remaining})({name: 'runDecisionEngine', data: {}}, {timeout: supplied});
    assert.deepStrictEqual(result.result, {});assert.strictEqual(f.state.calls[0].options.timeout, expected);
  }
  for (const remaining of [NaN, Infinity, -1, 999]) {
    const f = await setup(() => {throw Error('must not execute');});const before = f.b.rows();
    await assert.rejects(f.caller('fixture:invalid-budget', {remainingTimeMs: () => remaining})({name: 'runDecisionEngine', data: {}}),
      {code: 'WRITER_CALLER_BUDGET_EXHAUSTED'});
    assert.strictEqual(f.state.calls.length, 0);assert.deepStrictEqual(f.b.rows(), before);
  }
  const afterRead = await setup(data => data);let remaining = 1001;
  const store = {...afterRead.store, async read(binding) {remaining -= 2;return afterRead.store.read(binding);}};
  await assert.rejects(afterRead.caller('fixture:read-budget', {store, remainingTimeMs: () => remaining})({name: 'runDecisionEngine', data: {}}),
    {code: 'WRITER_CALLER_BUDGET_EXHAUSTED'});
  assert.strictEqual(afterRead.state.calls.length, 0);
  for (const invalidClock of [() => NaN, () => Infinity, (() => {let n = 2;return () => n--;})()]) {
    const f = await pair('materializeIndicators', invalidClock);
    f.state.handler = (sdk, data) => f.invoke(sdk, data);
    assert.strictEqual((await f.bootstrap.main(await f.wire('fixture:invalid-clock'), f.context)).outcome, 'UNKNOWN');
    assert.strictEqual(f.childState.calls.length, 0);
  }
  console.log(JSON.stringify({status: 'PASS_MODEL_ONLY', core_edges: 3, monotonic_remaining_budget: true,
    reserve_ms: 10000, observed_duration_fixture_ms: 17680, warm_and_concurrent_isolation: true,
    expired_budget_no_send: true, original_business_failure_preserved: true, cloud_calls: 0, platform_timing: 'NOT_PROVEN'}));
}
if (require.main === module) main().catch(error => {console.error(error);process.exitCode = 1;});
