'use strict';
// Isolated timing fixture. Reuses the exact repaired direct-caller protocol;
// all admission state is process-local and NEVER evidence of durable dedup.
const assert = require('assert'), {performance} = require('perf_hooks');
const {isDeepStrictEqual: same} = require('util');
const plan = Object.freeze(require('./plan.json'));
const entry = require('../../release/writer-entry'), admission = require('../../release/writer-admission');
const {createDirectCaller} = require('../../release/writer-direct-caller');
const copy = x => JSON.parse(JSON.stringify(x));
const binding = Object.freeze({environment: plan.environment, scope: 'isolated/core-budget-20261121'});
// PUBLIC fixture material, deliberately unrelated to any production signing key.
const fixtureKey = Buffer.alloc(32, 83);
const prefix = 'V3_CORE_BUDGET_V1 ';
function memoryStore() {
  let control = {...admission.initial(binding), owner: 'new', epoch: 1, state: 'ACTIVE'};
  const requests = new Map(), tokens = new Map();
  return {async read(b) {assert.deepStrictEqual(b, binding);return copy(control);},
    async transaction(b, fn) {
      assert.deepStrictEqual(b, binding);
      const change = fn({control: copy(control), findRequest: id => copy(requests.get(id) || null), findToken: id => copy(tokens.get(id) || null)});
      assert(!change || !change.then);
      if (change) {control = copy(change.control);if (change.receipt) {
        requests.set(change.receipt.request_id, copy(change.receipt));tokens.set(change.receipt.token, copy(change.receipt));
      }}
      return true;
    }};
}
function schedule(raw) {
  assert(typeof raw === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/.test(raw));
  assert.strictEqual(new Date(raw).toISOString(), raw);return raw;
}
function timer(event, scheduled) {
  assert(event && typeof event === 'object' && !Array.isArray(event));const e = {...event};
  for (const key of ['tcbContext', 'userInfo']) if (Object.hasOwn(e, key)) {assert.deepStrictEqual(e[key], {});delete e[key];}
  assert.deepStrictEqual(Object.keys(e).sort(), ['Message', 'Time', 'TriggerName', 'Type']);
  assert(e.Type === 'Timer' && e.TriggerName === plan.timer_name && e.Message === '');
  assert(typeof e.Time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.000)?Z$/.test(e.Time));
  assert.strictEqual(new Date(e.Time).toISOString(), scheduled);
}
function createProbe({sdk, readSchedule, now = () => performance.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  nodeMajor = () => Number(process.versions.node.split('.')[0]), observe = value => console.log(prefix + JSON.stringify(value))}) {
  assert(sdk && typeof sdk.getCloudbaseContext === 'function' && typeof sdk.init === 'function');
  let rootStarted = false;
  const callerStore = memoryStore(), workerStore = memoryStore();
  const rootId = due => entry.scheduledRequest({environment: plan.environment, producer: plan.function_name,
    trigger_name: plan.timer_name, scheduled_for: due});
  const childId = due => entry.childRequest({parent_request_id: rootId(due), producer: plan.function_name, action: 'delay19'});
  return async (event, context) => {
    const began = now();let meta, due, role = 'rejected';
    const emit = value => observe({protocol: 'core-budget-observation-v1', scheduled_for: due,
      request_id: meta.request_id, role, source: meta.source, ...value, database_operations: 0, business_operations: 0});
    try {
      const native = sdk.getCloudbaseContext(); // No event argument: no source spoofing.
      assert((native.TCB_ENV || native.SCF_NAMESPACE) === plan.environment);
      assert(context && [plan.function_name, plan.worker_name].includes(context.function_name) && nodeMajor() === 24);
      assert(typeof context.request_id === 'string' && /^[A-Za-z0-9_:-]{1,200}$/.test(context.request_id));
      assert(Number.isFinite(began));due = schedule(readSchedule());
      meta = {request_id: context.request_id, source: native.TRIGGER_SRC};
      if (native.TRIGGER_SRC === 'timer') {
        assert.strictEqual(context.function_name, plan.function_name);
        timer(event, due);assert(!rootStarted, 'warm duplicate is not another experiment');rootStarted = true;role = 'parent';
        emit({phase: 'START'});await sleep(plan.pre_child_wait_ms);
        const app = sdk.init({env: plan.environment, retries: 0, keepalive: false, timeout: 15000});
        let elapsedAtBudget, sentTimeout, sends = 0;
        const call = createDirectCaller({store: callerStore, binding, key: fixtureKey, logicalName: 'fixtureDelay19',
          targets: {old: 'disabledBudgetProbeLegacy', new: plan.worker_name}, callerName: plan.function_name, callerNodeMajor: 24,
          allowedOwners: ['new'], runtimeIdentity: () => ({environment: plan.environment, function_name: plan.function_name, node_major: 24}),
          resolveRequestId: () => childId(due), transportTimeoutMs: plan.parent_timeout_ms - plan.finish_reserve_ms,
          remainingTimeMs: () => {elapsedAtBudget = now() - began;assert(Number.isFinite(elapsedAtBudget) && elapsedAtBudget >= 0);
            return plan.parent_timeout_ms - plan.finish_reserve_ms - elapsedAtBudget;},
          callFunction: (request, options) => {sends++;assert.strictEqual(sends, 1);sentTimeout = options.timeout;
            emit({phase: 'DISPATCH', elapsed_ms: elapsedAtBudget, timeout_ms: sentTimeout, retries: 0});
            return app.callFunction(request, options);}});
        const response = await call({name: 'fixtureDelay19', data: {case: 'isolated-delay19', scheduled_for: due}});
        const value = response.result;
        assert(value && value.fixture === 'isolated-delay19' && value.scheduled_for === due && value.source === 'tcb');
        assert(value.wait_ms >= plan.child_wait_ms - 100);
        const result = {phase: 'COMPLETE', status: 'FIXTURE_COMPLETE', elapsed_ms: now() - began,
          elapsed_at_budget_ms: elapsedAtBudget, timeout_ms: sentTimeout, child_wait_ms: value.wait_ms,
          child_request_id: value.request_id, child_sends: sends};
        assert(elapsedAtBudget >= plan.pre_child_wait_ms - 100 && sentTimeout > plan.child_wait_ms &&
          sentTimeout === Math.floor(plan.parent_timeout_ms - plan.finish_reserve_ms - elapsedAtBudget));
        emit(result);return {protocol: 'core-budget-result-v1', ...result, database_operations: 0, business_operations: 0};
      }
      assert.strictEqual(native.TRIGGER_SRC, 'tcb', 'only previously observed SDK source is allowed');role = 'child';
      assert.strictEqual(context.function_name, plan.worker_name);
      const wire = entry.authenticate(event, {binding, target: plan.worker_name, owner: 'new', key: fixtureKey});
      assert.strictEqual(wire.request_id, childId(due));
      assert(same(wire.business, {case: 'isolated-delay19', scheduled_for: due}));
      const worker = entry.createWorker({store: workerStore, binding, key: fixtureKey, target: plan.worker_name, owner: 'new',
        runtimeIdentity: () => ({environment: plan.environment, function_name: plan.worker_name, node_major: 24}),
        loadMain: async () => async () => {const start = now();emit({phase: 'WAIT_START'});await sleep(plan.child_wait_ms);
          const wait = now() - start;assert(Number.isFinite(wait) && wait >= plan.child_wait_ms - 100);
          return {fixture: 'isolated-delay19', scheduled_for: due, source: meta.source, request_id: meta.request_id, wait_ms: wait};}});
      const result = await worker(event, context);
      emit({phase: result.outcome === 'COMPLETE' ? 'COMPLETE' : 'REJECTED', status: result.outcome || result.admission,
        elapsed_ms: now() - began});return result;
    } catch (_) {
      // No original error/event/context/wire/credential is ever logged here.
      if (meta) emit({phase: 'NOT_QUALIFIED', status: 'STOPPED_NO_RETRY'});
      return {protocol: 'core-budget-result-v1', phase: 'NOT_QUALIFIED', database_operations: 0, business_operations: 0};
    }
  };
}
module.exports = {createProbe, prefix, memoryStore, binding};
