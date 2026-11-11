'use strict';
// OFFLINE PROCEDURE ONLY. Manual HOLD disposition and drain are never derived
// from a read-only snapshot and never authorize another send. This module only
// produces an ordered intent plan; it writes nothing, calls nothing and does not
// change the sealed admission or queue protocols.
const assert = require('assert'), crypto = require('crypto');
const {isDeepStrictEqual} = require('util');
const v1 = require('./writer-admission');
const plan = require('./writer-dispatch-plan');
const queue = require('./writer-dispatch-queue');
const {canonical} = require('./writer-admission-cloudbase');
const environment = plan.environment;
const decisions = Object.freeze(['CLOSED_VERIFIED', 'CLOSED_ABANDONED']);
const decisionFields = 'control_revision,decided_at,decision,evidence_reference,job_id,operator_reference,source';
const recordFields = Object.freeze(['schema', 'environment', 'job_id', 'target', 'observed_job_state', 'request_id', 'token',
  'owner', 'epoch', 'control_revision', 'decision', 'operator_reference', 'evidence_reference', 'decided_at']);
// A disposition may never become a resend. These step names are refused even if
// a future caller invents them.
const forbidden = Object.freeze(['claim', 'send', 'send_wire', 'invoke', 'resend', 'retry', 'callFunction']);
const text = x => typeof x === 'string' && /^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(x);
const instant = x => typeof x === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x) &&
  new Date(x).toISOString().replace('.000Z', 'Z') === x.replace('.000Z', 'Z');
const clone = x => JSON.parse(JSON.stringify(x));
const deny = reason => ({ok: false, reason});
const id = jobId => 'disposition:' + crypto.createHash('sha256').update(canonical([environment, jobId])).digest('hex');
function record(decision, job, binding) {
  const value = {schema: 1, environment, job_id: job.spec.id, target: job.spec.target, observed_job_state: job.state,
    request_id: job.wire.request_id, token: job.wire.token, owner: job.wire.owner, epoch: job.wire.epoch,
    control_revision: decision.control_revision, decision: decision.decision,
    operator_reference: decision.operator_reference, evidence_reference: decision.evidence_reference,
    decided_at: decision.decided_at};
  return validate(value, binding);
}
function validate(value, binding) {
  assert(binding && binding.environment === environment, 'production environment required');
  assert.deepStrictEqual(Object.keys(value).sort(), [...recordFields].sort(), 'disposition field whitelist');
  assert.strictEqual(value.schema, 1);
  assert.strictEqual(value.environment, environment);
  assert(/^dispatch:[a-f0-9]{64}$/.test(value.job_id), 'exact dispatch identity required');
  assert(plan.routes && Object.hasOwn(plan.routes, value.target), 'declared dispatch target required');
  assert.strictEqual(binding.scope, 'production/' + value.target, 'disposition must bind its own target scope');
  // Only a settled HOLD is disposable. A CLAIMED job is the dispatcher's own
  // unresolved send and must be settled by the normal path first.
  assert.strictEqual(value.observed_job_state, 'HOLD', 'only a held execution is disposable');
  for (const key of ['request_id', 'token', 'owner', 'epoch']) assert(value[key] !== undefined);
  assert(text(value.request_id) && text(value.token) && value.owner === 'new');
  assert(Number.isSafeInteger(value.epoch) && value.epoch >= 0 && value.epoch < Number.MAX_SAFE_INTEGER);
  assert(Number.isSafeInteger(value.control_revision) && value.control_revision >= 0);
  assert(decisions.includes(value.decision), 'declared disposition required');
  assert(text(value.operator_reference) && text(value.evidence_reference), 'operator and evidence references required');
  assert(instant(value.decided_at), 'exact decision instant required');
  assert(Buffer.byteLength(canonical(value)) <= 2048, 'bounded disposition record');
  return value;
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
function check(decision, job, now) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return 'DECISION_REQUIRED';
  // A read-only report is not an operator act. Callers must state the source, so
  // an automated path cannot turn an inspection into a disposition.
  if (decision.source !== 'MANUAL_OPERATOR') return 'AUTOMATIC_DISPOSITION_FORBIDDEN';
  if (Object.keys(decision).sort().join(',') !== decisionFields) return 'DECISION_SHAPE_INVALID';
  if (!decisions.includes(decision.decision)) return 'DECISION_NOT_DECLARED';
  if (!text(decision.operator_reference) || !text(decision.evidence_reference)) return 'EVIDENCE_REFERENCE_REQUIRED';
  if (!instant(decision.decided_at)) return 'DECISION_TIME_INVALID';
  const at = new Date(decision.decided_at).getTime(), clock = now();
  if (!Number.isFinite(at) || !Number.isFinite(clock) || at > clock + 300000 || at < clock - 7 * 86400000) return 'DECISION_TIME_OUT_OF_WINDOW';
  if (!Number.isSafeInteger(decision.control_revision) || decision.control_revision < 0) return 'CONTROL_REVISION_REQUIRED';
  try {plan.validate(job);} catch (_) {return 'JOB_RECORD_INVALID';}
  if (job.spec.id !== decision.job_id) return 'JOB_ID_MISMATCH';
  if (job.state === 'PREPARED') return 'NO_EXECUTION_TO_DISPOSE';
  if (job.state === 'COMPLETE') return 'JOB_ALREADY_COMPLETE';
  if (job.state !== 'HOLD') return 'JOB_NOT_HELD';
  return null;
}
function dispose({job, control, existing, decision, binding, now = () => Date.now()}) {
  assert(typeof now === 'function', 'injected clock required');
  const reason = check(decision, job, now);
  if (reason) return deny(reason);
  try {v1.validate(control, binding);} catch (_) {return deny('CONTROL_RECORD_INVALID');}
  if (control.revision !== decision.control_revision) return deny('STALE_CONTROL_REVISION');
  if (control.owner !== job.wire.owner || control.epoch !== job.wire.epoch) return deny('WRONG_OWNER_EPOCH');
  const value = record(decision, job, binding);
  if (existing !== null && existing !== undefined) {
    if (existing.job_id !== job.spec.id) return deny('CONFLICTING_DISPOSITION');
    return isDeepStrictEqual(existing, value) ? deny('ALREADY_DISPOSED') : deny('CONFLICTING_DISPOSITION');
  }
  const steps = [{type: 'persist_disposition', document: {_id: id(job.spec.id), ...encode(value, binding)}}];
  if (control.active !== null) {
    const a = control.active;
    if (a.request_id !== job.wire.request_id || a.token !== job.wire.token || a.owner !== job.wire.owner || a.epoch !== job.wire.epoch)
      return deny('SLOT_OCCUPIED_BY_OTHER_IDENTITY');
    // Closing the slot reuses the sealed `finish` transition; it marks the
    // identity permanently closed and releases the slot. It is not evidence that
    // the business ran, and the dispatch job itself is never rewritten.
    steps.push({type: 'close_child_slot', action: {type: 'finish', revision: control.revision,
      request_id: a.request_id, token: a.token, owner: a.owner, epoch: a.epoch}});
  }
  assert(!steps.some(step => forbidden.includes(step.type)), 'a disposition never sends or retries');
  return {ok: true, record: value, steps};
}
function drain({control, queueControl, census, dispositions, cursor, proof, owner, binding}) {
  if (!census || typeof census !== 'object' || Array.isArray(census)) return deny('CENSUS_REQUIRED');
  // Completeness of the census cannot be proven from the store (doc-only reads).
  // It is an operator requirement, exactly like the drain proof.
  if (census.complete !== true || !text(census.reference)) return deny('CENSUS_COMPLETENESS_REQUIRED');
  if (!Array.isArray(census.jobs)) return deny('CENSUS_REQUIRED');
  try {v1.validate(control, binding);} catch (_) {return deny('CONTROL_RECORD_INVALID');}
  if (control.active !== null) return deny('SLOT_STILL_OCCUPIED');
  if (owner !== 'new') return deny('YUGENERATION_NOT_DISPOSABLE');
  if (owner !== control.owner) return deny('OWNER_CHANGE_REQUIRES_SEPARATE_CUTOVER');
  for (const job of census.jobs) {
    try {plan.validate(job);} catch (_) {return deny('CENSUS_RECORD_INVALID');}
    if (job.spec.target !== binding.scope.replace(/^production\//, '')) return deny('CENSUS_FOREIGN_TARGET');
    if (!['COMPLETE', 'HOLD'].includes(job.state)) return deny('UNTERMINAL_JOB_IN_SCOPE');
  }
  const held = new Set(census.jobs.filter(job => job.state === 'HOLD').map(job => job.spec.id));
  const covered = new Set((Array.isArray(dispositions) ? dispositions : []).map(row => row && row.job_id));
  for (const jobId of held) if (!covered.has(jobId)) return deny('UNDISPOSED_HOLD_JOB');
  // The sealed transition decides whether the supplied proof is sufficient.
  const next = v1.transition(control, {type: 'activate', owner, revision: control.revision, proof}, binding);
  if (!next.ok) return deny(next.reason === 'DRAIN_PROOF_REQUIRED' ? 'DRAIN_PROOF_REQUIRED' : next.reason);
  const steps = [{type: 'activate_child', action: {type: 'activate', owner, revision: control.revision, proof: clone(proof)}}];
  if (queueControl !== null && queueControl !== undefined) {
    try {queue.validate(queueControl);} catch (_) {return deny('QUEUE_RECORD_INVALID');}
    if (queueControl.state === 'HOLD') {
      // A held cycle keeps `active` set, so no reserve can ever succeed again.
      // Reopen only with an explicit resume cursor for the next keyset page.
      if (cursor === undefined) return deny('RESUME_CURSOR_REQUIRED');
      if (cursor !== null && !(typeof cursor === 'string' && /^dispatch:[a-f0-9]{64}$/.test(cursor))) return deny('RESUME_CURSOR_REQUIRED');
      if (queueControl.revision >= Number.MAX_SAFE_INTEGER - 2) return deny('QUEUE_REVISION_EXHAUSTED');
      steps.push({type: 'release_queue', document: {...clone(queueControl), state: 'OPEN', active: null,
        revision: queueControl.revision + 1, after: cursor}});
    } else if (queueControl.state === 'BUSY') return deny('QUEUE_BUSY');
  }
  assert(!steps.some(step => forbidden.includes(step.type)), 'a drain never sends or retries');
  return {ok: true, steps, next};
}
module.exports = {environment, decisions, recordFields, forbidden, id, record, validate, encode, decode, dispose, drain};
