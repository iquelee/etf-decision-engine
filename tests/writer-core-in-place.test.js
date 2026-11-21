'use strict';
const assert = require('assert');
const {fixture} = require('./writer-worker-bootstrap.test');
const {createBootstrap, plans, deploymentBinding, coreDeploymentBindings} = require('../release/writer-worker-bootstrap');
const adapter = require('../release/writer-journal-cloudbase'), journal = require('../release/writer-admission-journal');
const entry = require('../release/writer-entry');
const core = require('../release/runtime24-v3-core-scope').writers;
const profile = 'core-in-place-v1', environment = adapter.productionNamespace.environment;
const proof = {reference: 'fixture:terminal', entries_closed: true, executions_terminal: true, retries_accounted_for: true};
const timerCases = [
  ['fetchDailyData', 'dailyFetch-2200', '2026-11-12T14:00:00Z'],
  ['materializeIndicators', 'dailyPipeline-0800', '2026-11-12T00:00:00Z'],
  ['fetchRealtimeData', 'realtime-5min', '2026-11-12T01:05:00Z'],
  ['fetchFundamentalNews', 'newsFetch-1630', '2026-11-12T08:30:00Z'],
  ['fetchFundamentalNews', 'intelFetch-30min', '2026-11-12T08:30:00Z'],
  ['extractFundamental', 'newsExtract-1640', '2026-11-12T08:40:00Z'],
  ['extractFundamental', 'intelExtract-30min', '2026-11-12T08:35:00Z']
];
async function chain(root, fail = false) {
  const names = root === 'fetchDailyData' ? [root, 'materializeIndicators', 'runDecisionEngine'] : [root, 'runDecisionEngine'];
  const f = await fixture(root, true, profile), workers = {}, stores = {}, bindings = {}, loads = {}, transports = [];
  const keys = Object.fromEntries(names.map((name, i) => [name, Buffer.alloc(32, i + 51)]));
  for (let i = 0; i < names.length; i++) {
    const producer = names[i], child = names[i + 1];
    const binding = {environment, scope: 'production/' + producer};bindings[producer] = binding;
    const store = adapter.createProductionStore({database: f.database, binding});stores[producer] = store;
    if (i) {
      f.b.seed(adapter.id(binding, 'control'), adapter.encodeControl(journal.initial(binding), binding));
      assert((await journal.apply(store, binding, {type: 'activate', owner: 'new', revision: 0, proof})).ok);
    }
    workers[producer] = createBootstrap({producer, deployment: profile, sdk: f.sdk, sdkVersion: '2.11.0', databaseVersion: '1.4.1', budgetClock: () => 0,
      readEnvironment: name => Object.entries(keys).find(([p]) => plans[p].key === name)?.[1].toString('hex'), nodeMajor: () => 24,
      loadMain: async sdk => {
        loads[producer] = (loads[producer] || 0) + 1;
        return async (business, context) => {
          assert.strictEqual(context.function_name, producer, 'business receives unchanged physical context');
          return child ? (await sdk.init({}).callFunction({name: child, data: business})).result : {ok: false, original: business};
        };
      }});
  }
  f.state.call = async (request, options) => {
    assert(names.includes(request.name) && request.name !== root);
    assert.strictEqual(request.data.target, plans[request.name].target);
    entry.authenticate(request.data, {binding: bindings[request.name], target: plans[request.name].target, owner: 'new', key: keys[request.name]});
    assert.deepStrictEqual(options, {timeout: root === 'adminGateway' ? 50000 : 110000, retryOptions: {retries: 0}});transports.push(request);
    if (fail) throw Error('fixture: transport outcome unknown');
    return {requestId: 'fixture:sdk:' + transports.length,
      result: await workers[request.name].main(request.data, {function_name: request.name})};
  };
  const business = {force: true, from: 'original-business'};
  const wire = entry.seal({binding: f.binding, control: await stores[root].read(f.binding), target: plans[root].target,
    request_id: 'fixture:in-place:' + root, business, key: keys[root]});
  const result = await workers[root].main(wire, {function_name: root});
  if (fail) {
    assert.strictEqual(result.outcome, 'UNKNOWN');assert.strictEqual(transports.length, 1);
    assert.strictEqual((await stores[root].read(f.binding)).state, 'HOLD');
    await workers[root].main(wire, {function_name: root});assert.strictEqual(transports.length, 1, 'no retry or fallback');
  } else {
    assert.strictEqual(result.outcome, 'COMPLETE');assert.deepStrictEqual(result.result, {ok: false, original: business});
    assert.strictEqual(transports.length, names.length - 1);assert(names.every(name => loads[name] === 1));
    assert.strictEqual((await workers[root].main(wire, {function_name: root})).admission, 'ALREADY_COMPLETE');
    assert.strictEqual(transports.length, names.length - 1);
  }
}
async function main() {
  assert.deepStrictEqual(Object.keys(coreDeploymentBindings).sort(), [...core].sort());
  for (const name of core) {
    assert.deepStrictEqual(deploymentBinding(name, profile), {function_name: name, target: plans[name].target});
    const f = await fixture(name, true, profile), wire = await f.wire('fixture:physical-name');
    const before = f.b.calls.length;
    for (const function_name of [plans[name].target, 'other', undefined]) {
      assert.strictEqual((await f.bootstrap.main(wire, {function_name})).executed, false);
    }
    assert.strictEqual(f.b.calls.length, before, 'wrong physical names fail before storage');
    const wrongTarget = entry.seal({binding: f.binding, control: await f.store.read(f.binding), target: name,
      request_id: 'fixture:wrong-logical-target', business: {}, key: Buffer.alloc(32, 11)});
    const afterRead = f.b.calls.length;
    assert.strictEqual((await f.bootstrap.main(wrongTarget, f.context)).executed, false);
    assert.strictEqual(f.b.calls.length, afterRead);assert.strictEqual(f.state.inits.length, 0);
    f.state.node = 16;assert.strictEqual((await f.bootstrap.main(wire, f.context)).executed, false);f.state.node = 24;
    f.state.cloudEnvironment = 'other';assert.strictEqual((await f.bootstrap.main(wire, f.context)).executed, false);
    f.state.cloudEnvironment = environment;
    assert.deepStrictEqual((await f.bootstrap.main(wire, f.context)).result, {ok: false, echoed: {force: true}});
    assert.strictEqual((await f.bootstrap.main(wire, f.context)).admission, 'ALREADY_COMPLETE');
    assert.strictEqual(f.state.loads, 1);assert(f.b.calls.length > before);
    assert(f.state.contextArguments.every(args => args.length === 0));
  }
  for (const [producer, TriggerName, Time] of timerCases) {
    const f = await fixture(producer, true, profile);f.state.triggerSource = 'timer';
    const event = {Type: 'Timer', TriggerName, Time, Message: ''};
    assert.deepStrictEqual(await f.bootstrap.main(event, f.context), {ok: false, echoed: event});
    assert.strictEqual((await f.bootstrap.main({...event, Message: 'writer-root-timer-v1'}, f.context)).reason, 'ALREADY_COMPLETE');
    assert.strictEqual(f.state.loads, 1);
  }
  const http = await fixture('adminGateway', true, profile);
  http.b.seed('rollout:adminGateway', {schema: 1, environment, scope: 'production/writer-rollout', revision: 0, state: 'OPEN'});
  http.state.handler = async () => ({code: 0, data: {login: 'fixture'}});
  const login = {httpMethod: 'POST', path: '/api/admin/login', headers: {
    [require('../release/writer-admin-http').operationHeader]: '00000000-0000-4000-8000-000000000001'}, body: {password: 'fixture'}};
  assert.strictEqual((await http.bootstrap.main(login, http.context)).code, 0);
  assert.strictEqual((await http.bootstrap.main(login, http.context)).writer_outcome, 'ALREADY_COMPLETE');
  assert.strictEqual(http.state.loads, 1);
  for (const producer of ['runGen1ShadowEod', 'runGen2ShadowEod']) {
    assert.throws(() => deploymentBinding(producer, profile), /V3_CORE_ONLY/);
    const f = await fixture(producer), wire = await f.wire('fixture:Gen-unchanged');
    assert.strictEqual((await f.bootstrap.main(wire, {function_name: producer})).executed, false);
    assert.strictEqual((await f.bootstrap.main(wire, f.context)).outcome, 'COMPLETE');
  }
  assert.throws(() => deploymentBinding('runDecisionEngine', 'unknown'), /profile/);
  await chain('fetchDailyData');await chain('adminGateway');await chain('fetchDailyData', true);
  console.log(JSON.stringify({status: 'MODEL_ONLY', physical_entries: core.length, core_timers: timerCases.length,
    child_edges: 3, http_login_dedup: true, transport_failure_no_retry: true, gen_contracts_unchanged: true,
    cloud_calls: 0, platform_qualification: 'NOT_PROVEN'}));
}
main().catch(error => {console.error(error);process.exitCode = 1;});
