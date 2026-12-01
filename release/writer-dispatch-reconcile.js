'use strict';
// Strict public projection of one exact read-only reconciliation report.
// Never releases HOLD, never authorizes a retry, never infers business success.
const assert = require('assert');
const plan = require('./writer-dispatch-plan');
const record = require('./writer-disposition-record');
const route = '/api/admin/dispatch/reconcile';
const targets = Object.freeze(Object.keys(plan.routes));
const jobStates = Object.freeze(['PREPARED', 'CLAIMED', 'COMPLETE', 'HOLD']);
const executionStatuses = Object.freeze(['NOT_DISPATCHED', 'NOT_OBSERVED', 'IN_FLIGHT', 'UNKNOWN',
  'LEGACY_COMPLETE_NO_SUMMARY', 'DURABLE_COMPLETE', 'UNVERIFIABLE']);
const businessStatuses = Object.freeze(['NOT_OBSERVED', 'REPORTED_OK', 'REPORTED_PARTIAL', 'REPORTED_FAILURE', 'UNCLASSIFIED']);
const fields = Object.freeze(['schema', 'job_id', 'target', 'job_state', 'execution_status', 'business_status',
  'reported_issue_count', 'counters', 'disposition', 'generation_matches', 'controls_held', 'can_release', 'can_retry', 'reconciliation_required']);
const counterName = /^[a-z][a-z0-9_]{0,31}$/;
const validId = id => typeof id === 'string' && /^dispatch:[a-f0-9]{64}$/.test(id);
function countersOf(value) {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'counter object required');
  const keys = Object.keys(value);
  assert(keys.length <= 16, 'bounded counter projection');
  const projected = {};
  for (const key of keys.sort()) {
    // Exact names are already enforced by the sealed completion envelope; only
    // shape and range are re-checked here so no free text can pass through.
    assert(counterName.test(key), 'counter name outside the integer-only projection');
    assert(Number.isSafeInteger(value[key]) && value[key] >= 0, 'counter must be a non-negative safe integer');
    projected[key] = value[key];
  }
  return projected;
}
function dispositionOf(value, dispatched) {
  assert(value === undefined || value === null || (typeof value === 'object' && !Array.isArray(value)),
    'disposition projection must be null or an object');
  if (value === undefined || value === null) return null;
  assert.strictEqual(dispatched, true, 'an undispatched job cannot carry a disposition');
  assert.deepStrictEqual(Object.keys(value).sort(), ['applied', 'decided_at', 'decision'], 'disposition projection whitelist');
  assert(record.decisions.includes(value.decision), 'unknown disposition decision');
  assert(record.instant(value.decided_at), 'disposition instant required');
  assert.strictEqual(typeof value.applied, 'boolean', 'disposition must report whether it took effect');
  return {decision: value.decision, decided_at: value.decided_at, applied: value.applied};
}
function publicReconciliation(report, jobId) {
  validId(jobId);
  assert(report && typeof report === 'object' && !Array.isArray(report), 'reconciliation report required');
  assert.strictEqual(report.schema, 1, 'reconciliation schema required');
  assert.strictEqual(report.job_id, jobId, 'reconciliation identity mismatch');
  assert(executionStatuses.includes(report.execution_status), 'unknown reconciliation status');
  // A read-only snapshot is never an unlock: these three are invariants, not data.
  assert.strictEqual(report.can_release, false, 'read-only evidence cannot release a control');
  assert.strictEqual(report.can_retry, false, 'read-only evidence cannot authorize another send');
  assert.strictEqual(report.reconciliation_required, true, 'human reconciliation must remain required');
  if (report.execution_status === 'UNVERIFIABLE') {
    for (const key of ['target', 'job_state', 'business_status', 'reported_issue_count', 'counters',
      'generation_matches', 'controls_held', 'disposition']) {
      assert(report[key] === undefined || report[key] === null, 'unverifiable report must not claim ' + key);
    }
    return {schema: 1, job_id: jobId, target: null, job_state: null, execution_status: 'UNVERIFIABLE',
      business_status: null, reported_issue_count: null, counters: null, disposition: null,
      generation_matches: null, controls_held: null,
      can_release: false, can_retry: false, reconciliation_required: true};
  }
  assert(targets.includes(report.target), 'reconciliation target not declared');
  assert(jobStates.includes(report.job_state), 'unknown job state');
  assert(businessStatuses.includes(report.business_status), 'unknown business status');
  const durable = report.execution_status === 'DURABLE_COMPLETE';
  assert.strictEqual(report.business_status !== 'NOT_OBSERVED', durable, 'business status requires durable completion');
  assert.strictEqual(report.job_state === 'PREPARED', report.execution_status === 'NOT_DISPATCHED', 'job state and execution status diverge');
  if (durable) assert(Number.isSafeInteger(report.reported_issue_count) && report.reported_issue_count >= 0, 'reported issue count required');
  else assert(report.reported_issue_count === null, 'reported issues without durable completion');
  const counters = countersOf(report.counters === undefined ? {} : report.counters);
  assert(durable || Object.keys(counters).length === 0, 'counters without durable completion');
  const manual = dispositionOf(report.disposition, report.execution_status !== 'NOT_DISPATCHED');
  for (const key of ['generation_matches', 'controls_held']) {
    if (report.execution_status === 'NOT_DISPATCHED') assert(report[key] === null, 'no control observed yet: ' + key);
    else assert(typeof report[key] === 'boolean', 'control observation required: ' + key);
  }
  const value = {schema: 1, job_id: jobId, target: report.target, job_state: report.job_state,
    execution_status: report.execution_status, business_status: report.business_status,
    reported_issue_count: durable ? report.reported_issue_count : null, counters, disposition: manual,
    generation_matches: report.generation_matches, controls_held: report.controls_held,
    can_release: false, can_retry: false, reconciliation_required: true};
  assert.deepStrictEqual(Object.keys(value).sort(), [...fields].sort(), 'public projection drift');
  return value;
}
module.exports = {route, targets, jobStates, executionStatuses, businessStatuses, fields, publicReconciliation};
