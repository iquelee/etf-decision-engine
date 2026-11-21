'use strict';
const assert = require('assert'), path = require('path'), crypto = require('crypto');
const requests = require('../probes/v3-core-budget/requests'), oneShot = require('../probes/v3-core-budget/one-shot');
const localRuntime = require('../probes/v3-core-budget/runtime'), plan = requests.plan;
const copy = value => JSON.parse(JSON.stringify(value));
const prepared = requests.prepare(Date.parse('2026-11-21T08:00:01.000Z'));
const due = prepared.schedule.scheduled_for;
const event = {Type: 'Timer', TriggerName: plan.timer_name, Time: due, Message: ''};
async function runtimeTest({runtime = localRuntime, sdk = null, wallClock = false} = {}) {
  let elapsed = 0, calls = 0;const observations = [], configs = [], sleeps = [];
  const clock = wallClock ? () => require('perf_hooks').performance.now() : () => elapsed;
  const sleep = async ms => {sleeps.push(ms);if (wallClock) await new Promise(resolve => setTimeout(resolve, ms));else elapsed += ms;};
  const child = runtime.createProbe({sdk: {getCloudbaseContext: (...args) => {assert.strictEqual(args.length, 0);return {TCB_ENV: plan.environment, TRIGGER_SRC: 'tcb'};},
    init: () => {throw Error('child must not initialize a client');}}, readSchedule: () => due, now: clock, sleep, nodeMajor: () => 24,
    observe: row => observations.push(row)});
  const dispatch = async (request, options) => {
    calls++;assert.strictEqual(request.name, plan.worker_name);assert.deepStrictEqual(options.retryOptions, {retries: 0});
    assert(options.timeout > 19000 && options.timeout <= 55000);
    return {requestId: 'fixture:sdk', result: await child({...request.data, tcbContext: {}, userInfo: {}},
      {function_name: plan.worker_name, request_id: 'fixture:child-native'})};
  };
  let restore = () => {};
  if (sdk) {
    const transport = require(path.join(sdk, 'node_modules/@cloudbase/node-sdk/lib/utils/httpRequest')), previous = transport.default;
    transport.default = async request => {
      assert.strictEqual(request.params.action, 'functions.invokeFunction');assert.strictEqual(request.method, 'post');
      assert.strictEqual(request.config.retries, 0);assert.strictEqual(request.config.keepalive, false);
      const result = await dispatch({name: request.params.function_name, data: JSON.parse(request.params.request_data)}, request.opts);
      return {requestId: result.requestId, data: {response_data: JSON.stringify(result.result)}};
    };restore = () => {transport.default = previous;};
  }
  const parent = runtime.createProbe({sdk: {getCloudbaseContext: (...args) => {assert.strictEqual(args.length, 0);return {TCB_ENV: plan.environment, TRIGGER_SRC: 'timer'};},
    init: config => {configs.push(config);return sdk ? require(path.join(sdk, 'node_modules/@cloudbase/node-sdk')).init(config) : {callFunction: dispatch,
      database: () => {throw Error('database forbidden');}};}}, readSchedule: () => due, now: clock, sleep, nodeMajor: () => 24,
    observe: row => observations.push(row)});
  try {
    const result = await parent({...event, Time: due.replace('.000Z', 'Z')}, {function_name: plan.function_name, request_id: 'fixture:parent-native'});
    assert.strictEqual(result.status, 'FIXTURE_COMPLETE');assert.strictEqual(calls, 1);assert.deepStrictEqual(sleeps, [55000, 19000]);
    assert.deepStrictEqual(configs, [{env: plan.environment, retries: 0, keepalive: false, timeout: 15000}]);
    assert(result.child_wait_ms >= 18900 && result.elapsed_ms >= 73900);
    assert(!JSON.stringify(observations).includes('signature'));assert(!JSON.stringify(observations).includes('token'));
    assert.strictEqual((await parent(event, {function_name: plan.function_name, request_id: 'fixture:duplicate'})).phase, 'NOT_QUALIFIED');
    assert.strictEqual(calls, 1);return {result, observations: observations.filter(r => r.request_id !== 'fixture:duplicate')};
  } finally {restore();}
}
function pagesFor(observations) {
  const base = Date.parse(due) + 1000, rows = [];
  const stamp = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 23).replace('T', ' ');
  for (const [id, source, start, end] of [['fixture:parent-native', 'TRIGGER_TIMER', base, base + 74100],
    ['fixture:child-native', 'TCB_API', base + 55000, base + 74000]]) {
    for (const [kind, time] of [['START', start], ['END', end], ['Report', end]]) rows.push({requestId: id, requestSource: source,
      log: kind === 'Report' ? 'Report RequestId: ' + id + ' Duration: fixture' : kind + ' RequestId: ' + id,
      timestamp: stamp(time), statusCode: '200', retCode: '0'});
  }
  for (const value of observations) rows.push({requestId: value.request_id, requestSource: value.role === 'parent' ? 'TRIGGER_TIMER' : 'TCB_API',
    log: localRuntime.prefix + JSON.stringify(value), timestamp: stamp(base), statusCode: '200', retCode: '0'});
  return ['parent', 'worker'].map(role => ({success: true, functionName: requests.nameFor(role), environment: plan.environment, queryRequestId: 'fixture:query:' + role,
    context_in: null, windowStartMs: Date.parse(prepared.prepared_at), windowEndMs: Date.parse(prepared.observe_after),
    data: {logs: rows.filter(r => r.requestId === 'fixture:' + (role === 'parent' ? 'parent' : 'child') + '-native'),
      count: rows.filter(r => r.requestId === 'fixture:' + (role === 'parent' ? 'parent' : 'child') + '-native').length, hasMore: false}}));
}
async function model() {
  const {observations} = await runtimeTest();const pages = pagesFor(observations), observedAtMs = Date.parse(prepared.observe_after);
  assert.strictEqual(requests.collect({pages, prepared, observedAtMs}).status, 'PASS_ISOLATED_LONG_CHILD_TRANSPORT');
  for (const mutate of [p => {p[0].data.hasMore = true;}, p => {p[0].context_in = 'not-first';},
    p => {p[0].windowEndMs--;}, p => {p[0].data.logs.push({requestId: 'unexpected'});p[0].data.count++;},
    p => {p[0].data.logs[0].requestSource = 'TCB_API';}, p => {p[0].data.logs[1].retCode = '432';},
    p => {p[0].data.logs.pop();p[0].data.count--;}, p => {p[0].data.logs.push(copy(p[0].data.logs[3]));p[0].data.count++;}]) {
    const invalid = copy(pages);mutate(invalid);assert.throws(() => requests.collect({pages: invalid, prepared, observedAtMs}));
  }
  assert.throws(() => requests.collect({pages, prepared, observedAtMs: observedAtMs - 1}));
  for (const [source, change] of [['tcb', {}], ['timer', {Message: 'wrong'}], ['timer', {extra: true}], ['timer', {userInfo: {uid: 'x'}}]]) {
    let effects = 0;const p = localRuntime.createProbe({sdk: {getCloudbaseContext: () => ({TCB_ENV: plan.environment, TRIGGER_SRC: source}),
      init: () => {effects++;}}, readSchedule: () => due, sleep: async () => {effects++;}, nodeMajor: () => 24, observe: () => {}});
    assert.strictEqual((await p({...event, ...change}, {function_name: plan.function_name, request_id: 'fixture:denied'})).phase, 'NOT_QUALIFIED');assert.strictEqual(effects, 0);
  }
  let elapsed = 0, sends = 0;
  const expired = localRuntime.createProbe({sdk: {getCloudbaseContext: () => ({TCB_ENV: plan.environment, TRIGGER_SRC: 'timer'}),
    init: () => ({callFunction: () => {sends++;}})}, readSchedule: () => due, now: () => elapsed,
    sleep: async () => {elapsed = 111000;}, nodeMajor: () => 24, observe: () => {}});
  assert.strictEqual((await expired(event, {function_name: plan.function_name, request_id: 'fixture:expired'})).phase, 'NOT_QUALIFIED');assert.strictEqual(sends, 0);
  assert.strictEqual(plan.protocol_source, '01649a6e1f5fb1c86ccb819e69529e31ca3fc855');
  const code = {cosBucketName: requests.bucket, cosObjectName: 'fnzip-upload/fixture/writerCoreBudgetProbe20261121.zip'};
  const receipt = {zip_sha256: 'a'.repeat(64)}, inputs = {code, receipt, prepared};
  const applicationText = JSON.stringify({plan, artifact: receipt}), applicationSha = crypto.createHash('sha256').update(applicationText).digest('hex');
  const payloads = {code_upload: {bucket: requests.bucket, key: code.cosObjectName, zip_sha256: receipt.zip_sha256},
    create_parent: requests.createRequest(code, 'parent'), create_worker: requests.createRequest(code, 'worker'),
    async_parent: requests.asyncRequest('parent'), async_worker: requests.asyncRequest('worker'),
    schedule_parent: prepared.configure_schedule.parent, schedule_worker: prepared.configure_schedule.worker,
    create_timer: prepared.create_timer, emergency_close: requests.closeRequest()};
  let mutations = 0, writes = 0;const state = oneShot.ledger(applicationSha);
  const run = (s, step, overrides = {}) => oneShot.run({state: s, step, applicationText, approvedApplicationSha: applicationSha,
    payload: payloads[step], inputs, nowMs: Date.parse(prepared.prepared_at), persist: async () => {writes++;},
    submit: async () => {mutations++;return {};}, verify: async () => {}, ...overrides});
  await assert.rejects(run(state, 'create_parent'));assert.strictEqual(mutations, 0);
  for (const step of oneShot.steps) await run(state, step);
  assert.strictEqual(state.phase, 'WAITING_EVIDENCE');assert.strictEqual(mutations, 8);assert.strictEqual(writes, 16);
  await assert.rejects(run(state, 'create_timer'));await run(state, 'emergency_close');await assert.rejects(run(state, 'emergency_close'));
  const failed = oneShot.ledger(applicationSha);
  await assert.rejects(run(failed, 'code_upload', {submit: async () => {throw Error('ambiguous');}}));
  assert.strictEqual(failed.phase, 'STOPPED');await assert.rejects(run(failed, 'code_upload'));await assert.rejects(run(failed, 'create_parent'));
  const intent = oneShot.ledger(applicationSha);let submitted = 0;
  await assert.rejects(run(intent, 'code_upload', {persist: async () => {throw Error('disk failure');}, submit: async () => {submitted++;}}));
  assert.strictEqual(submitted, 0);assert.strictEqual(intent.phase, 'STOPPED');
  const lostRecord = oneShot.ledger(applicationSha);let saves = 0;
  await assert.rejects(run(lostRecord, 'code_upload', {persist: async () => {if (++saves === 2) throw Error('result record lost');}}));
  assert.strictEqual(lostRecord.phase, 'STOPPED');await assert.rejects(run(lostRecord, 'create_parent'));
  const timerUnknown = oneShot.ledger(applicationSha);
  for (const step of oneShot.steps.slice(0, -1)) await run(timerUnknown, step);
  await assert.rejects(run(timerUnknown, 'create_timer', {submit: async () => {throw Error('timer ACK lost');}}));
  await run(timerUnknown, 'emergency_close');await assert.rejects(run(timerUnknown, 'emergency_close'));
  await assert.rejects(run(oneShot.ledger(applicationSha), 'code_upload', {inputs: {...inputs, receipt: {zip_sha256: 'b'.repeat(64)}}}));
  requests.assertLead(prepared, Date.parse(due) - 60000);assert.throws(() => requests.assertLead(prepared, Date.parse(due) - 59999));
  assert.throws(() => requests.createRequest({...code, cosObjectName: code.cosObjectName.replace('fixture', '..')}));
  requests.verifyCreateResponse({Response: {RequestId: 'fixture:native'}});
  const actualNative = require('../release/v3-core-long-child-parent-stopped-20261121.json').create_response;
  requests.verifyCreateResponse(actualNative);
  requests.verifyCreateResponse({data: actualNative});requests.verifyCreateResponse({data: {Response: actualNative}});
  for (const bad of [{}, {RequestId: ''}, {...actualNative, SCFErrorMsg: 'failure'}, {success: false, Response: actualNative},
    {error: 'failure', data: actualNative}, {data: {...actualNative, Error: {Code: 'Denied'}}},
    {Response: {...actualNative, SCFErrorCode: 'Denied'}}, {RequestId: 5}]) assert.throws(() => requests.verifyCreateResponse(bad));
  assert.throws(() => requests.verifyCreateResponse({Response: {RequestId: 'fixture:native', SCFErrorCode: 'DENIED'}}));
  const asyncReadback = {data: {AsyncTriggerConfig: {MsgTTL: 600, RetryConfig: [
    {RetryNum: 0, ErrorCode: ['default'], RetryInterval: 60}, {RetryNum: -1, ErrorCode: ['432'], RetryInterval: 60}]}}};
  assert.strictEqual(requests.verifyAsync(asyncReadback).resource_retry_num, -1);
  const unsafeRetry = copy(asyncReadback);unsafeRetry.data.AsyncTriggerConfig.RetryConfig[0].RetryNum = 1;
  assert.throws(() => requests.verifyAsync(unsafeRetry));
  const {make} = require('../probes/v3-core-budget/application');
  const artifact = {...receipt, status: 'OFFLINE_NOT_AUTHORIZED', function_name: plan.function_name, worker_name: plan.worker_name,
    source_commit: 'c'.repeat(40), protocol_source: plan.protocol_source};
  const localSdkReport = {status: 'PASS_ACTUAL_SDK_MEMORY_TRANSPORT', timing: 'LOCAL_WALL_CLOCK', source_commit: artifact.source_commit,
    cloud_calls: 0, network_attempts: 0, parent_elapsed_ms: 74000, child_wait_ms: 19000, actual_sdk_timeout_ms: 55000};
  const applicationInput = {artifact, localSdkReport, localSdkReportSha256: 'd'.repeat(64), preflightSha256: 'e'.repeat(64),
    preflight: {status: 'PASS_READONLY_PREFLIGHT', function_absent: true}, stageA: {passed: 136, total: 136},
    controllerHashes: Object.fromEntries(['application.js', 'one-shot.js', 'requests.js', 'prepare.js'].map(f => ['probes/v3-core-budget/' + f, 'f'.repeat(64)]).concat([['release/entry-proof-schedule.js', 'f'.repeat(64)]]))};
  assert.strictEqual(make(applicationInput).approval_granted, false);
  assert.strictEqual(make(applicationInput).production_recovery_authorized, false);
  assert.throws(() => make({...applicationInput, localSdkReport: {...localSdkReport, timing: 'SYNTHETIC_CLOCK'}}));
  assert.throws(() => make({...applicationInput, localSdkReport: {...localSdkReport, actual_sdk_timeout_ms: 15000}}));
  assert.throws(() => make({...applicationInput, preflight: {status: 'PASS_READONLY_PREFLIGHT', function_absent: false}}));
  return {status: 'PASS_OFFLINE_LONG_CHILD_PROBE_MODELS', nominal_invocations: 2, model_parent_ms: 74000,
    model_child_ms: 19000, effective_timeout_ms: 55000, stopped_ledger_no_resubmission: true,
    provider_retry_census_negatives: 9, cloud_calls: 0, native_platform_timing: 'NOT_PROVEN'};
}
async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {console.log(JSON.stringify(await model()));return;}
  const wallClock = args.includes('--wall-clock');if (wallClock) args.splice(args.indexOf('--wall-clock'), 1);
  assert(args.length === 4 && args[0] === '--candidate' && args[2] === '--manifest');
  const fs = require('fs'), {fileMap} = require('../release/prepare-writer-workers');
  const root = path.resolve(args[1]), manifest = JSON.parse(fs.readFileSync(args[3]));
  const identity = JSON.parse(fs.readFileSync(path.join(root, 'SOURCE_IDENTITY.json')));
  assert.strictEqual(identity.source_commit, manifest.source_commit);assert.strictEqual(identity.protocol_source, plan.protocol_source);
  assert.strictEqual(require(path.join(root, 'node_modules/@cloudbase/node-sdk/package.json')).version, plan.sdk_version);
  const mapPath = path.join(path.dirname(root), 'candidate.files.json'), map = JSON.parse(fs.readFileSync(mapPath));
  assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(mapPath)).digest('hex'), manifest.map_sha256);
  assert.deepStrictEqual(fileMap(root), map);
  let attempts = 0;const deny = () => {attempts++;throw Error('OFFLINE_NETWORK_DENIED');};
  for (const name of ['http', 'https']) {const m = require(name);m.request = m.get = deny;}require('net').Socket.prototype.connect = deny;
  require('tls').connect = deny;global.fetch = deny;
  const {result} = await runtimeTest({runtime: require(path.join(root, 'probes/v3-core-budget/runtime')), sdk: root, wallClock});
  assert.deepStrictEqual(fileMap(root), map);assert.strictEqual(attempts, 0);
  console.log(JSON.stringify({status: 'PASS_ACTUAL_SDK_MEMORY_TRANSPORT', timing: wallClock ? 'LOCAL_WALL_CLOCK' : 'SYNTHETIC_CLOCK',
    runtime: process.version, source_commit: manifest.source_commit, protocol_source: plan.protocol_source,
    parent_elapsed_ms: result.elapsed_ms, child_wait_ms: result.child_wait_ms, actual_sdk_timeout_ms: result.timeout_ms,
    sdk: '2.11.0', network_attempts: attempts, cloud_calls: 0, native_platform_timing: 'NOT_PROVEN'}));
}
if (require.main === module) main().catch(error => {console.error(error);process.exitCode = 1;});
