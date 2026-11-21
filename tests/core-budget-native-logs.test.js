'use strict';
const assert = require('assert'), {qualify, identities} = require('../probes/v3-core-budget/qualify-native-logs');
const original = require('../probes/v3-core-budget/requests');
const copy = x => JSON.parse(JSON.stringify(x));
const prepared = original.prepare(Date.parse('2026-11-21T13:13:36.375Z')), due = Date.parse(prepared.schedule.scheduled_for);
const stamp = n => new Date(due + n + 8 * 3600000).toISOString().slice(0, 23).replace('T', ' ');
function fixture() {
  const pages = ['parent', 'worker'].map(role => {
    const name = original.nameFor(role), id = 'fixture:' + role, source = role === 'parent' ? 'TRIGGER_TIMER' : 'TCB_API';
    const start = role === 'parent' ? 1000 : 59000, end = role === 'parent' ? 81000 : 80900;
    const row = (log, time) => ({requestId: id, requestSource: source, statusCode: '200', retCode: '0', timestamp: stamp(time),
      retryNum: '0', providerSrc: 'system', eventType: '1', functionId: identities[name], functionName: name, namespace: original.plan.environment, memoryMb: '256', log});
    const logs = [row('START RequestId: ' + id, start), row('END RequestId: ' + id, end), row('Report RequestId: ' + id + ' Duration: fixture', end)];
    const obs = role === 'parent' ? [{phase: 'START'}, {phase: 'DISPATCH', elapsed_ms: 55009.5, timeout_ms: 54990, retries: 0},
      {phase: 'COMPLETE', status: 'FIXTURE_COMPLETE', elapsed_ms: 79262, elapsed_at_budget_ms: 55009.5, timeout_ms: 54990,
        child_wait_ms: 19009, child_request_id: 'fixture:worker', child_sends: 1}] : [{phase: 'WAIT_START'}, {phase: 'COMPLETE', status: 'COMPLETE'}];
    for (const o of obs) logs.push(row('V3_CORE_BUDGET_V1 ' + JSON.stringify({protocol: 'core-budget-observation-v1',
      scheduled_for: prepared.schedule.scheduled_for, request_id: id, role: role === 'parent' ? 'parent' : 'child',
      source: role === 'parent' ? 'timer' : 'tcb', database_operations: 0, business_operations: 0, ...o}), start));
    if (role === 'worker') logs.unshift({...row('Init Report RequestId: ' + id + ' Coldstart: 514ms (InitRuntime: 37ms InitFunction: 477ms) Memory: 256MB MemUsage: 14.33MB', start - 20),
      requestSource: '', statusCode: '202', retCode: '2', eventType: '0'});
    return {success: true, functionName: name, environment: original.plan.environment, queryRequestId: 'fixture:query:' + role,
      context_in: null, windowStartMs: Date.parse(prepared.prepared_at), windowEndMs: Date.parse(prepared.observe_after),
      data: {logs, count: logs.length, hasMore: false, context: ''}};
  });return {pages, prepared, observedAtMs: Date.parse(prepared.observe_after)};
}
const input = fixture(), before = JSON.stringify(input), result = qualify(input);
assert.equal(result.original_collector_status, 'NOT_QUALIFIED_BLANK_COLDSTART_SOURCE');
assert.equal(result.classified_coldstart_preludes.length, 1);assert.equal(result.classified_coldstart_preludes[0].native_source, 'UNREPORTED');
assert.equal(result.full_native_invocation_ids.length, 2);assert.equal(result.full_native_rows - result.projection_rows, 1);
assert.equal(result.production_recovery_authorized, false);assert.equal(JSON.stringify(input), before);
assert.throws(() => original.collect(input), /provider source/);
const invalids = [
  i => {i.pages[1].data.logs[0].log = '[REDACTED_NON_OBSERVATION]';},
  i => {i.pages[1].data.logs[0].providerSrc = 'app';},
  i => {i.pages[1].data.logs[0].eventType = '1';},
  i => {i.pages[1].data.logs[0].retCode = '0';},
  i => {i.pages[1].data.logs[0].retryNum = '1';},
  i => {i.pages[1].data.logs[0].functionId = 'wrong';},
  i => {i.pages[1].data.logs[0].timestamp = stamp(82000);},
  i => {i.pages[1].data.logs[0].requestId = 'fixture:unexpected';},
  i => {i.pages[1].data.logs[1].requestSource = '';},
  i => {i.pages[1].data.logs[1].requestSource = 'API';},
  i => {i.pages[1].data.logs.push(copy(i.pages[1].data.logs[0]));i.pages[1].data.count++;},
  i => {i.pages[1].data.logs[0].log = i.pages[1].data.logs[0].log.replace('514ms', '999ms');},
  i => {i.pages[1].data.logs[0].namespace = 'wrong';},
  i => {i.pages[1].data.logs.at(-1).retCode = '432';},
  i => {i.pages[1].data.logs[2].retCode = '432';},
  i => {i.observedAtMs--;},
  i => {i.pages[0].windowEndMs--;},
  i => {i.pages[1].data.logs[0].requestSource = 'API';}
];
for (const [index, change] of invalids.entries()) {const invalid = copy(input);change(invalid);assert.throws(() => qualify(invalid), undefined, 'negative case ' + index);}
const noPrelude = fixture();noPrelude.pages[1].data.logs.shift();noPrelude.pages[1].data.count--;
assert.equal(qualify(noPrelude).original_collector_status, 'PASS');
console.log(JSON.stringify({status: 'PASS_OFFLINE_NATIVE_LOG_CLASSIFICATION', original_failure_retained: true,
  negative_cases: invalids.length, all_ids_censused_before_projection: true, original_pages_unchanged: true, cloud_calls: 0}));
