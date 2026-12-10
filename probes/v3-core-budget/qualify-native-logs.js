'use strict';
// Read-only evidence analysis. Never fetches logs, changes the original pages,
// submits calls, or changes the source-bound execution/collection contract.
const assert = require('assert');
const original = require('./requests'), {timestamp} = require('../v3-core-platform/parse-provider-logs');
const identities = Object.freeze({writerCoreBudgetProbe20261121: 'lam-jd0r2nc1', writerCoreBudgetWorker20261121: 'lam-ovk5q0ch'});
function qualify(input) {
  const {pages, prepared, observedAtMs} = input;
  assert(Array.isArray(pages) && pages.length > 0 && pages.length <= 16);
  const allRows = pages.flatMap(p => {assert(p.data.count === p.data.logs.length);return p.data.logs;});
  const allIds = new Set(allRows.map(r => r.requestId));
  assert(allIds.size === 2 && [...allIds].every(id => typeof id === 'string' && id.length > 0));
  const classified = [], seenInit = new Set();
  const projected = pages.map(p => {
    assert(Object.hasOwn(identities, p.functionName));
    const expected = p.functionName === original.plan.function_name ? 'TRIGGER_TIMER' : 'TCB_API';
    const logs = p.data.logs.filter(r => {
      assert(r.namespace === original.plan.environment && r.functionName === p.functionName && r.functionId === identities[p.functionName]);
      assert(r.retryNum === '0', 'all native rows participate in retry census');
      assert(['200', '202'].includes(r.statusCode) && ['0', '2'].includes(r.retCode), 'native error rows cannot disappear in classification');
      if (r.requestSource !== '') {assert.strictEqual(r.requestSource, expected);return true;}
      // An unreported source is accepted ONLY for a platform system cold-start
      // prelude belonging to an invocation with a verified source-bearing START.
      // Its request ID stays in the full, unfiltered census; no source is inferred.
      const m = /^Init Report RequestId: ([A-Za-z0-9_:-]+) Coldstart: (\d+)ms \(InitRuntime: (\d+)ms InitFunction: (\d+)ms\) Memory: (\d+)MB MemUsage: (\d+(?:\.\d+)?)MB$/.exec(r.log);
      assert(m && m[1] === r.requestId && r.providerSrc === 'system' && r.eventType === '0' &&
        r.statusCode === '202' && r.retCode === '2' && r.memoryMb === '256', 'blank-source application/unknown rows remain disallowed');
      const cold = Number(m[2]);assert(cold === Number(m[3]) + Number(m[4]) && cold <= original.plan.maximum_init_timeout_seconds * 1000);
      assert(Number(m[5]) === 256 && Number(m[6]) >= 0 && Number(m[6]) <= 256);
      assert(!seenInit.has(r.requestId), 'duplicate cold-start prelude is not silently deduplicated');seenInit.add(r.requestId);
      const starts = allRows.filter(x => x.requestId === r.requestId && x.functionName === p.functionName && x.log === 'START RequestId: ' + r.requestId);
      assert(starts.length === 1 && starts[0].requestSource === expected && timestamp(r.timestamp) <= timestamp(starts[0].timestamp),
        'cold-start prelude must precede a unique verified START');
      classified.push({request_id: r.requestId, function_name: p.functionName, function_id: r.functionId,
        native_source: 'UNREPORTED', kind: 'SYSTEM_COLDSTART_PRELUDE', coldstart_ms: cold, timestamp: r.timestamp});
      return false;
    });
    return {...p, data: {...p.data, logs, count: logs.length}};
  });
  const projectedIds = new Set(projected.flatMap(p => p.data.logs.map(r => r.requestId)));
  assert.deepStrictEqual([...allIds].sort(), [...projectedIds].sort(), 'no invocation may disappear in classification');
  const result = original.collect({pages: projected, prepared, observedAtMs});
  let originalStatus = 'PASS';
  try {original.collect({pages, prepared, observedAtMs});} catch (_) {
    assert(classified.length > 0);originalStatus = 'NOT_QUALIFIED_BLANK_COLDSTART_SOURCE';
  }
  return {...result, status: classified.length ? 'PASS_NATIVE_TRANSPORT_WITH_EXPLICIT_COLDSTART_CLASSIFICATION' : result.status,
    original_collector_status: originalStatus, original_pages_modified: false,
    full_native_rows: allRows.length, full_native_invocation_ids: [...allIds].sort(), classified_coldstart_preludes: classified,
    blank_source_not_inferred: true, projection_rows: projected.reduce((n, p) => n + p.data.count, 0),
    interpretation: 'post-execution offline evidence review; original sealed checker outcome retained',
    durable_dedup_proven: false, business_recovery_proven: false};
}
module.exports = {qualify, identities};
