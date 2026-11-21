'use strict';
// Pure isolated request/qualification contract. No credentials or submission.
const assert = require('assert');
const plan = require('./plan.json'), {oneOff} = require('../../release/entry-proof-schedule');
const {timestamp} = require('../v3-core-platform/parse-provider-logs');
const {verifyReadback: verifyAsyncConfig} = require('../../release/entry-proof-async-config');
const bucket = '7472-tradingview-etf-d0fa42yy57cbc11b', role = 'TCB_QcsRole';
const logset = 'f106faa0-4078-463e-87d5-716620dafffa', topic = '11f034ac-fcc5-4358-9165-a9c4d7ae7d0d';
const prefix = 'V3_CORE_BUDGET_V1 ';
const nameFor = role => {assert(['parent', 'worker'].includes(role));return role === 'parent' ? plan.function_name : plan.worker_name;};
function createRequest({cosBucketName, cosObjectName}, targetRole = 'parent') {
  assert.strictEqual(cosBucketName, bucket);
  assert(typeof cosObjectName === 'string' && /^fnzip-upload\/[A-Za-z0-9_.\/-]+\/writerCoreBudgetProbe20261121\.zip$/.test(cosObjectName)
    && !cosObjectName.includes('..'));
  return {service: 'tcb', action: 'CreateFunction', version: '2018-06-08', region: plan.region,
    params: {EnvId: plan.environment, FunctionName: nameFor(targetRole), Runtime: plan.runtime, Type: 'Event', Handler: 'index.main',
      Timeout: targetRole === 'parent' ? plan.timeout_seconds : plan.worker_timeout_seconds, MemorySize: plan.memory_mb, InstallDependency: 'FALSE', CodeSource: 'Cos',
      Code: {CosBucketName: bucket, CosObjectName: '/' + cosObjectName}, Environment: {Variables: []},
      Role: role, ClsLogsetId: logset, ClsTopicId: topic, AutoCreateClsTopic: 'FALSE', AutoDeployClsTopicIndex: 'FALSE', AsyncRunEnable: 'FALSE'}};
}
function prepare(nowMs) {
  const schedule = oneOff(nowMs);
  return {prepared_at: new Date(nowMs).toISOString(), schedule,
    observe_after: new Date(Date.parse(schedule.scheduled_for) + plan.observe_after_seconds * 1000).toISOString(),
    configure_schedule: Object.fromEntries(['parent', 'worker'].map(role => [role, {action: 'updateFunctionConfig', functionName: nameFor(role),
      envVariables: {[plan.schedule_env_name]: schedule.scheduled_for}}])),
    create_timer: {action: 'createFunctionTrigger', functionName: plan.function_name,
      triggers: [{name: plan.timer_name, type: 'timer', config: schedule.cron}]}};
}
function assertLead(prepared, nowMs) {
  assert.deepStrictEqual(prepared, prepare(Date.parse(prepared.prepared_at)));
  assert(Number.isSafeInteger(nowMs) && nowMs >= Date.parse(prepared.prepared_at));
  assert(Date.parse(prepared.schedule.scheduled_for) - nowMs >= 60000, 'too late; stop without rescheduling');
}
function asyncRequest(role = 'parent') {return {FunctionName: nameFor(role), Namespace: plan.environment,
  AsyncTriggerConfig: {MsgTTL: plan.ttl_seconds, RetryConfig: [{RetryNum: plan.default_retry_num}]}};}
function verifyAsync(response) {const policy = verifyAsyncConfig('worker', response);assert.strictEqual(policy.default_retry_num, 0);return policy;}
function closeRequest() {return {FunctionName: plan.function_name, Namespace: plan.environment, TriggerName: plan.timer_name, Type: 'timer', Enable: 'CLOSE'};}
function verifyPreflight({functions, totalCount, existingBinding}) {
  assert(Array.isArray(functions) && functions.length === totalCount && totalCount >= 31);
  assert(!functions.some(f => [plan.function_name, plan.worker_name].includes(f.FunctionName)), 'fresh names required; no overwrite');
  assert(existingBinding.FunctionName === 'writerEntryWorker24' && existingBinding.Namespace === plan.environment &&
    existingBinding.Status === 'Active' && existingBinding.Runtime === plan.runtime && existingBinding.Role === role &&
    existingBinding.ClsLogsetId === logset && existingBinding.ClsTopicId === topic, 'reuse binding only; no IAM/CLS provisioning');
  return {status: 'PASS_READONLY_PREFLIGHT', function_absent: true};
}
function verifyReadback({detail, zipSha256, receipt, targetRole = 'parent'}) {
  assert(detail.FunctionName === nameFor(targetRole) && detail.Namespace === plan.environment && detail.Status === 'Active');
  assert(detail.Runtime === plan.runtime && detail.Timeout === (targetRole === 'parent' ? plan.timeout_seconds : plan.worker_timeout_seconds) && detail.MemorySize === plan.memory_mb && detail.Handler === 'index.main');
  assert(Number.isSafeInteger(detail.InitTimeout) && detail.InitTimeout >= 0 && detail.InitTimeout <= plan.maximum_init_timeout_seconds);
  assert(detail.Role === role && detail.ClsLogsetId === logset && detail.ClsTopicId === topic);
  assert(detail.CodeSize === receipt.zip_bytes && zipSha256 === receipt.zip_sha256);
  assert(detail.Environment && (detail.Environment.Variables === null ||
    (Array.isArray(detail.Environment.Variables) && detail.Environment.Variables.length === 0)));
  assert(Array.isArray(detail.Triggers) && detail.Triggers.length === 0);
  return {status: 'PASS_NEW_PROBE_READBACK'};
}
function verifyCreateResponse(response) {
  // MCP callCloudApi returns a bare native object; other clients retain a
  // Response/data envelope. Reject errors at every envelope, including outer
  // failure flags surrounding an otherwise plausible RequestId.
  let value = response;
  for (let depth = 0; depth < 4; depth++) {
    assert(value && typeof value === 'object' && !Array.isArray(value) && value.success !== false &&
      !value.Error && !value.error && !value.SCFErrorCode && !value.SCFErrorMsg,
    'native/enveloped SCF error is not successful creation');
    const nested = value.Response || value.data;
    if (nested) {assert(depth < 3);value = nested;continue;}
    assert(typeof (value.RequestId || value.requestId) === 'string' && (value.RequestId || value.requestId).length > 0,
      'ambiguous creation response');return;
  }
}
function collect({pages, prepared, observedAtMs}) {
  assert.deepStrictEqual(prepared, prepare(Date.parse(prepared.prepared_at)));
  assert(Number.isSafeInteger(observedAtMs) && observedAtMs >= Date.parse(prepared.observe_after));
  assert(Array.isArray(pages) && pages.length > 0 && pages.length <= 16);
  const rows = [], queries = new Set();
  assert(pages.every(p => [plan.function_name, plan.worker_name].includes(p.functionName)));
  for (const functionName of [plan.function_name, plan.worker_name]) {
   const group = pages.filter(p => p.functionName === functionName);assert(group.length > 0);let cursor = null;
   for (let i = 0; i < group.length; i++) {
    const p = group[i];assert(p.success === true && p.environment === plan.environment);
    assert(typeof p.queryRequestId === 'string' && p.queryRequestId && !queries.has(p.queryRequestId));queries.add(p.queryRequestId);
    assert.strictEqual(p.context_in, cursor, 'opaque pagination context chain required');
    assert(Number.isSafeInteger(p.windowStartMs) && Number.isSafeInteger(p.windowEndMs) &&
      p.windowStartMs <= Date.parse(prepared.prepared_at) && p.windowEndMs >= Date.parse(prepared.observe_after));
    assert(p.data && Array.isArray(p.data.logs) && p.data.count === p.data.logs.length);
    assert.strictEqual(p.data.hasMore, i < group.length - 1);
    if (p.data.hasMore) {assert(typeof p.data.context === 'string' && p.data.context && p.data.context !== cursor);cursor = p.data.context;}
    rows.push(...p.data.logs.map(r => ({...r, queriedFunction: functionName})));
   }
  }
  const ids = [...new Set(rows.map(r => r.requestId))];assert.strictEqual(ids.length, 2, 'unexpected call/retry; nominal two is not a hard platform bound');
  const observations = rows.filter(r => typeof r.log === 'string' && r.log.startsWith(prefix)).map(r => {
    const value = JSON.parse(r.log.slice(prefix.length));assert.strictEqual(value.request_id, r.requestId);
    assert.strictEqual(r.queriedFunction, value.role === 'parent' ? plan.function_name : plan.worker_name);
    assert(value.protocol === 'core-budget-observation-v1' && value.scheduled_for === prepared.schedule.scheduled_for &&
      value.database_operations === 0 && value.business_operations === 0);return value;
  });
  assert.strictEqual(observations.length, 5);
  const parent = observations.filter(r => r.role === 'parent'), child = observations.filter(r => r.role === 'child');
  assert.deepStrictEqual(parent.map(x => x.phase).sort(), ['COMPLETE', 'DISPATCH', 'START']);
  assert.deepStrictEqual(child.map(x => x.phase).sort(), ['COMPLETE', 'WAIT_START']);
  assert(parent.every(x => x.source === 'timer') && child.every(x => x.source === 'tcb'));
  const parentId = parent[0].request_id, childId = child[0].request_id;assert(parentId !== childId);
  assert(parent.every(x => x.request_id === parentId) && child.every(x => x.request_id === childId));
  const done = parent.find(x => x.phase === 'COMPLETE'), sent = parent.find(x => x.phase === 'DISPATCH');
  assert(done.status === 'FIXTURE_COMPLETE' && done.child_sends === 1 && done.child_request_id === childId);
  assert(child.find(x => x.phase === 'COMPLETE').status === 'COMPLETE');
  assert(sent.elapsed_ms >= plan.pre_child_wait_ms - 100 && sent.timeout_ms === Math.floor(110000 - sent.elapsed_ms) && sent.retries === 0);
  assert(done.timeout_ms === sent.timeout_ms && done.elapsed_at_budget_ms === sent.elapsed_ms && done.child_wait_ms >= 18900);
  assert(done.timeout_ms > 19000 && done.elapsed_ms >= 73900 && done.elapsed_ms < plan.parent_timeout_ms);
  const spans = {};
  for (const [id, expected] of [[parentId, 'TRIGGER_TIMER'], [childId, 'TCB_API']]) {
    const lines = rows.filter(r => r.requestId === id);
    assert(lines.every(r => r.queriedFunction === (id === parentId ? plan.function_name : plan.worker_name)));
    assert(lines.every(r => r.requestSource === expected), 'provider source must agree across the whole invocation');
    const one = type => {const found = lines.filter(r => type === 'Report' ? r.log.startsWith('Report RequestId: ' + id + ' ') : r.log === type + ' RequestId: ' + id);
      assert.strictEqual(found.length, 1);return found[0];};
    const start = one('START'), end = one('END'), report = one('Report');
    assert(end.statusCode === '200' && end.retCode === '0' && report.statusCode === '200' && report.retCode === '0');
    spans[id] = {start: timestamp(start.timestamp), end: timestamp(end.timestamp)};
  }
  assert(spans[parentId].start <= spans[childId].start && spans[childId].end <= spans[parentId].end);
  assert(spans[childId].end - spans[childId].start >= 18900 && spans[parentId].end - spans[parentId].start >= 73900);
  return {status: 'PASS_ISOLATED_LONG_CHILD_TRANSPORT', nominal_invocations_observed: 2,
    timeout_ms: done.timeout_ms, parent_elapsed_ms: done.elapsed_ms, child_wait_ms: done.child_wait_ms,
    full_window_census: true, production_recovery_authorized: false, production_business_qualified: false};
}
module.exports = {plan, bucket, role, logset, topic, nameFor, createRequest, prepare, assertLead, asyncRequest, closeRequest, verifyAsync,
  verifyCreateResponse, verifyPreflight, verifyReadback, collect};
