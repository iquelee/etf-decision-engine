'use strict';
// Immutable manual-disposition record. Pure document contract: no store, no
// adapter, no state machine change. Kept separate from the disposition
// procedure so a read-only reader never pulls the queue or admission modules.
const assert = require('assert'), crypto = require('crypto');
const plan = require('./writer-dispatch-plan');
const {canonical} = require('./writer-admission-cloudbase');
const environment = plan.environment;
const decisions = Object.freeze(['CLOSED_VERIFIED', 'CLOSED_ABANDONED']);
const fields = Object.freeze(['schema', 'environment', 'job_id', 'target', 'observed_job_state', 'request_id', 'token',
  'owner', 'epoch', 'control_revision', 'decision', 'operator_reference', 'evidence_reference', 'decided_at']);
const text = x => typeof x === 'string' && /^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(x);
const instant = x => typeof x === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x) &&
  new Date(x).toISOString().replace('.000Z', 'Z') === x.replace('.000Z', 'Z');
const id = jobId => 'disposition:' + crypto.createHash('sha256').update(canonical([environment, jobId])).digest('hex');
function validate(value, binding) {
  assert(binding && binding.environment === environment, 'production environment required');
  assert.deepStrictEqual(Object.keys(value).sort(), [...fields].sort(), 'disposition field whitelist');
  assert.strictEqual(value.schema, 1);
  assert.strictEqual(value.environment, environment);
  assert(/^dispatch:[a-f0-9]{64}$/.test(value.job_id), 'exact dispatch identity required');
  assert(Object.hasOwn(plan.routes, value.target), 'declared dispatch target required');
  assert.strictEqual(binding.scope, 'production/' + value.target, 'disposition must bind its own target scope');
  // Only a settled HOLD is disposable. A CLAIMED job is the dispatcher's own
  // unresolved send and must be settled by the normal path first.
  assert.strictEqual(value.observed_job_state, 'HOLD', 'only a held execution is disposable');
  assert(text(value.request_id) && text(value.token) && value.owner === 'new');
  assert(Number.isSafeInteger(value.epoch) && value.epoch >= 0 && value.epoch < Number.MAX_SAFE_INTEGER);
  assert(Number.isSafeInteger(value.control_revision) && value.control_revision >= 0);
  assert(decisions.includes(value.decision), 'declared disposition required');
  assert(text(value.operator_reference) && text(value.evidence_reference), 'operator and evidence references required');
  assert(instant(value.decided_at), 'exact decision instant required');
  assert(Buffer.byteLength(canonical(value)) <= 2048, 'bounded disposition record');
  return value;
}
function record(decision, job, binding) {
  return validate({schema: 1, environment, job_id: job.spec.id, target: job.spec.target, observed_job_state: job.state,
    request_id: job.wire.request_id, token: job.wire.token, owner: job.wire.owner, epoch: job.wire.epoch,
    control_revision: decision.control_revision, decision: decision.decision,
    operator_reference: decision.operator_reference, evidence_reference: decision.evidence_reference,
    decided_at: decision.decided_at}, binding);
}
function encode(value, binding) {
  validate(value, binding);
  return {schema: 1, kind: 'disposition', environment, job_id: value.job_id, payload_json: canonical(value)};
}
function decode(row, jobId, binding) {
  if (row === null) return null;
  assert(row && typeof row.payload_json === 'string');
  const value = JSON.parse(row.payload_json);
  assert.deepStrictEqual(row, {_id: id(jobId), ...encode(value, binding)}, 'corrupt or replaced disposition');
  return value;
}
// The record is immutable and carries no "applied" flag: whether it took effect
// is observed from the closed slot, never asserted by the writer.
function observe(value, closed) {
  if (!value) return null;
  return {decision: value.decision, decided_at: value.decided_at, applied: closed === true};
}
// A retry of the same operator act must converge even though the server stamps a
// new instant and re-reads the control revision. Those two are metadata about
// when the act was recorded, not what it decided.
const actFields = Object.freeze(['schema', 'environment', 'job_id', 'target', 'observed_job_state', 'request_id', 'token',
  'owner', 'epoch', 'decision', 'operator_reference', 'evidence_reference']);
const sameAct = (a, b) => Boolean(a && b) && actFields.every(field => a[field] === b[field]);
module.exports = {environment, decisions, fields, id, text, instant, validate, record, encode, decode, observe, actFields, sameAct};
