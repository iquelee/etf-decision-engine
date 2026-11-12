'use strict';
const assert = require('assert');
const plan = require('../probes/v3-core-platform/plan.json');
const {createProbe} = require('../probes/v3-core-platform/runtime');
const requests = require('../probes/v3-core-platform/requests');
async function main() {
  const epoch = Date.parse('2026-11-12T15:59:01.000Z'), prepared = requests.prepare(epoch);
  assert(Date.parse(prepared.schedule.scheduled_for) - epoch >= 180000);
  assert(Date.parse(prepared.schedule.scheduled_for) - epoch < 240000);
  requests.assertLead(prepared, epoch + 10000);
  assert.throws(() => requests.assertLead(prepared, Date.parse(prepared.schedule.scheduled_for) - 59000), /stop/);
  assert.throws(() => requests.assertLead({...prepared, event: {...prepared.event, Message: 'changed'}}, epoch), /changed/);
  assert(!JSON.stringify(prepared.configure_schedule).includes('runtime'));
  const create = requests.createRequest({cosBucketName: 'fixture-bucket-123', cosBucketRegion: plan.region,
    cosObjectName: 'fnzip-upload/fixture.zip'});
  assert.strictEqual(create.force, false);assert.strictEqual(create.autoGrant, false);
  assert.strictEqual(create.func.runtime, 'Nodejs24.11');assert.deepStrictEqual(create.func.envVariables, {});
  for (const code of [{cosBucketName: 'fixture-bucket-123', cosBucketRegion: 'ap-guangzhou', cosObjectName: 'fnzip-upload/fixture.zip'},
    {cosBucketName: 'fixture-bucket-123', cosBucketRegion: plan.region, cosObjectName: 'production/fixture.zip'},
    {cosBucketName: 'fixture-bucket-123', cosBucketRegion: plan.region, cosObjectName: 'fnzip-upload/../existing.zip'}])
    assert.throws(() => requests.createRequest(code));
  assert.strictEqual(plan.runtime_update_attempts, 0);assert.strictEqual(plan.maximum_database_documents, 0);
  assert.deepStrictEqual(requests.asyncRequest(), {FunctionName: plan.function_name, Namespace: plan.environment,
    AsyncTriggerConfig: {MsgTTL: 600, RetryConfig: [{RetryNum: 0}]}});
  assert.strictEqual(requests.closeRequest().Enable, 'CLOSE');assert.strictEqual(requests.closeRequest().TriggerName, plan.timer_name);
  const asyncRead = {data: {AsyncTriggerConfig: {MsgTTL: 600, RetryConfig: [
    {ErrorCode: ['default'], RetryInterval: 60, RetryNum: 0}, {ErrorCode: ['432'], RetryInterval: 60, RetryNum: -1}]}}};
  assert.strictEqual(requests.verifyAsync(asyncRead).hard_total_invocation_bound, false);
  assert.throws(() => requests.verifyAsync({data: {AsyncTriggerConfig: {...asyncRead.data.AsyncTriggerConfig, MsgTTL: 3600}}}));
  let source = 'sdk', version = '24.11.0', environment = plan.environment, scheduled = prepared.schedule.scheduled_for;
  const context = {function_name: plan.function_name, request_id: 'fixture:before'}, logs = [];
  const sdk = {getCloudbaseContext(...args) {
    assert.strictEqual(args.length, 0);return {TCB_ENV: environment, TRIGGER_SRC: source, SECRET_KEY: 'must-not-escape'};
  }, init() {throw Error('SDK init forbidden');}, callFunction() {throw Error('child RPC forbidden');}};
  const probe = createProbe({sdk, nodeVersion: () => version, readSchedule: () => scheduled,
    runtimeInstance: '0123456789abcdef01234567', observe: row => logs.push(row)});
  const before = await probe(prepared.event, context);requests.verifyObservation(before, 'before', prepared);
  assert.strictEqual(before.status, 'REJECTED_NON_TIMER');
  source = 'timer';const native = await probe(prepared.event, {...context, request_id: 'fixture:native'});
  requests.verifyObservation(native, 'native', prepared);
  const wrapped = await probe({...prepared.event, tcbContext: {}, userInfo: {}}, context);
  assert.strictEqual(wrapped.status, 'NATIVE_TIMER_OBSERVED');
  source = 'sdk';const after = await probe(prepared.event, {...context, request_id: 'fixture:after'});
  assert.strictEqual(requests.qualify({before, native, after, prepared}).status, 'PASS_PLATFORM_METADATA_ONLY');
  assert.throws(() => requests.qualify({before, native, after: {...after, observation: {...after.observation,
    runtime_instance: '1123456789abcdef01234567'}}, prepared}), /cold/);
  source = 'timer';const stale = await probe(prepared.event, {...context, request_id: 'fixture:stale-source'});
  assert.throws(() => requests.qualify({before, native, after: stale, prepared}));
  for (const changes of [{Message: null}, {Message: 'writer-root-timer-v1'}, {TriggerName: 'production-timer'},
    {Time: '2026-02-30T00:00:00Z'}, {Time: prepared.event.Time.replace('Z', '+00:00')},
    {Type: 'SDK'}, {userInfo: {token: 'must-not-escape'}}, {injected: 'must-not-escape'}])
    assert.strictEqual((await probe({...prepared.event, ...changes}, context)).status, 'NOT_QUALIFIED');
  const missing = {...prepared.event};delete missing.Message;
  assert.strictEqual((await probe(missing, context)).status, 'NOT_QUALIFIED');
  version = '16.13.0';assert.strictEqual((await probe(prepared.event, context)).status, 'NOT_QUALIFIED');version = '24.11.0';
  environment = 'other';assert.strictEqual((await probe(prepared.event, context)).status, 'NOT_QUALIFIED');environment = plan.environment;
  assert.strictEqual((await probe(prepared.event, {...context, function_name: 'fetchRealtimeData'})).status, 'NOT_QUALIFIED');
  scheduled = undefined;assert.strictEqual((await probe(prepared.event, context)).status, 'NOT_QUALIFIED');
  assert(!JSON.stringify(logs).includes('must-not-escape'));
  const broken = createProbe({sdk: {getCloudbaseContext() {throw Error('must-not-escape');}}, observe: row => logs.push(row)});
  assert.strictEqual((await broken(prepared.event, context)).reason, 'RUNTIME_METADATA_UNAVAILABLE');
  assert(!JSON.stringify(logs).includes('must-not-escape'));
  console.log(JSON.stringify({status: 'MODEL_ONLY', metadata_only: true, forged_source_rejected: true,
    cold_after_not_qualified: true, secret_values_never_logged: true, runtime_updates: 0, cloud_calls: 0}));
}
main().catch(error => {console.error(error);process.exitCode = 1;});
