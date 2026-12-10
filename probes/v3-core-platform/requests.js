'use strict';
// Pure reviewed request bodies. No SDK, credential, clock read or cloud call.
const assert = require('assert');
const plan = require('./plan.json');
const {oneOff} = require('../../release/entry-proof-schedule');
function createRequest(code) {
  assert(code && typeof code === 'object');
  assert.deepStrictEqual(Object.keys(code).sort(), ['cosBucketName', 'cosBucketRegion', 'cosObjectName']);
  assert(typeof code.cosBucketName === 'string' && /^[A-Za-z0-9-]+$/.test(code.cosBucketName));
  assert(code.cosBucketRegion === plan.region && typeof code.cosObjectName === 'string' &&
    /^fnzip-upload\/[A-Za-z0-9_.\/-]+$/.test(code.cosObjectName) && !code.cosObjectName.includes('..'), 'fresh environment upload object required');
  return {action: 'createFunction', func: {name: plan.function_name, type: 'Event', handler: 'index.main',
    runtime: plan.runtime, timeout: plan.timeout_seconds, envVariables: {}, triggers: [], isWaitInstall: false},
    code: {...code}, force: false, autoGrant: false};
}
function prepare(nowMs) {
  const schedule = oneOff(nowMs);
  const event = {Type: 'Timer', TriggerName: plan.timer_name, Time: schedule.scheduled_for, Message: ''};
  return {prepared_at: new Date(nowMs).toISOString(), schedule, event,
    configure_schedule: {action: 'updateFunctionConfig', functionName: plan.function_name,
      envVariables: {[plan.schedule_env_name]: schedule.scheduled_for}},
    create_timer: {action: 'createFunctionTrigger', functionName: plan.function_name,
      triggers: [{name: plan.timer_name, type: 'timer', config: schedule.cron}]},
    sdk_before: {action: 'invokeFunction', functionName: plan.function_name, params: event},
    sdk_after: {action: 'invokeFunction', functionName: plan.function_name, params: event}};
}
function assertLead(prepared, nowMs) {
  assert.deepStrictEqual(prepared, prepare(Date.parse(prepared.prepared_at)), 'prepared request changed');
  assert(Number.isSafeInteger(nowMs) && nowMs >= Date.parse(prepared.prepared_at));
  assert(Date.parse(prepared.schedule.scheduled_for) - nowMs >= plan.minimum_lead_at_timer_create_seconds * 1000, 'too late; stop without rescheduling');
}
function asyncRequest() {
  return {FunctionName: plan.function_name, Namespace: plan.environment,
    AsyncTriggerConfig: JSON.parse(JSON.stringify(plan.async_input))};
}
function verifyAsync(response) {
  const expected = require('../../release/entry-proof-async-config').verifyReadback('worker', response);
  assert.strictEqual(expected.ttl_seconds, 600);assert.strictEqual(expected.default_retry_num, 0);
  return expected;
}
function closeRequest() {
  return {FunctionName: plan.function_name, Namespace: plan.environment, TriggerName: plan.timer_name,
    Type: 'timer', Enable: 'CLOSE'};
}
function verifyObservation(row, kind, prepared) {
  assert(['before', 'native', 'after'].includes(kind));
  assert(row && row.protocol === 'core-platform-qualification-v1' && row.business_executed === false &&
    row.database_operations === 0 && row.child_calls === 0);
  const o = row.observation, shape = row.event_shape;
  assert(o && o.node_major === 24 && o.environment_matches === true && o.function_name_matches === true &&
    o.scheduled_for === prepared.schedule.scheduled_for && /^[a-f0-9]{24}$/.test(o.runtime_instance) && o.request_id);
  assert(shape && shape.unknown_key_count === 0 && shape.empty_metadata && shape.exact_timer_keys &&
    shape.empty_message && shape.trigger_name_matches && shape.type_matches && shape.time_matches);
  if (kind === 'native') assert(row.status === 'NATIVE_TIMER_OBSERVED' && o.trigger_source === 'timer');
  else assert(row.status === 'REJECTED_NON_TIMER' && o.trigger_source !== 'timer');
}
function qualify({before, native, after, prepared}) {
  verifyObservation(before, 'before', prepared);verifyObservation(native, 'native', prepared);verifyObservation(after, 'after', prepared);
  assert.strictEqual(after.observation.runtime_instance, native.observation.runtime_instance, 'post-Timer SDK call was cold; warm source isolation NOT_QUALIFIED');
  assert.strictEqual(new Set([before, native, after].map(x => x.observation.request_id)).size, 3, 'independent provider request IDs required');
  return {status: 'PASS_PLATFORM_METADATA_ONLY', runtime24_create: true, native_empty_message: true, warm_source_isolation: true,
    runtime_update_supported: false, production_entry_qualified: false, business_executions: 0, database_documents: 0};
}
module.exports = {createRequest, prepare, assertLead, asyncRequest, verifyAsync, closeRequest, verifyObservation, qualify};
