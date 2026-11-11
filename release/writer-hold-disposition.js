'use strict';
// OFFLINE PROCEDURE ONLY. Manual HOLD disposition and drain are never derived
// from a read-only snapshot and never authorize another send. This module only
// produces an ordered intent plan; it writes nothing, calls nothing and does not
// change the sealed admission or queue protocols.
const assert = require('assert');
const v1 = require('./writer-admission');
const plan = require('./writer-dispatch-plan');
const queue = require('./writer-dispatch-queue');
const doc = require('./writer-disposition-record');
const environment = plan.environment, decisions = doc.decisions, recordFields = doc.fields;
const decisionFields = 'control_revision,decided_at,decision,evidence_reference,job_id,operator_reference,source';
// A disposition may never become a resend. These step names are refused even if
// a future caller invents them.
const forbidden = Object.freeze(['claim', 'send', 'send_wire', 'invoke', 'resend', 'retry', 'callFunction']);
const clone = x => JSON.parse(JSON.stringify(x));
const deny = reason => ({ok: false, reason});
function check(decision, job, now) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return 'DECISION_REQUIRED';
  // A read-only report is not an operator act. Callers must state the source, so
  // an automated path cannot turn an inspection into a disposition.
  if (decision.source !== 'MANUAL_OPERATOR') return 'AUTOMATIC_DISPOSITION_FORBIDDEN';
  if (Object.keys(decision).sort().join(',') !== decisionFields) return 'DECISION_SHAPE_INVALID';
  if (!decisions.includes(decision.decision)) return 'DECISION_NOT_DECLARED';
  if (!doc.text(decision.operator_reference) || !doc.text(decision.evidence_reference)) return 'EVIDENCE_REFERENCE_REQUIRED';
  if (!doc.instant(decision.decided_at)) return 'DECISION_TIME_INVALID';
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
// Single source for the one step that touches the child control, so a retry
// after a partial failure cannot invent a different action.
function closeStep({job, control}) {
  if (control.active === null) return {ok: true, action: null};
  const a = control.active;
  if (a.request_id !== job.wire.request_id || a.token !== job.wire.token || a.owner !== job.wire.owner || a.epoch !== job.wire.epoch)
    return {ok: false, reason: 'SLOT_OCCUPIED_BY_OTHER_IDENTITY'};
  // Closing the slot reuses the sealed `finish` transition; it marks the
  // identity permanently closed and releases the slot. It is not evidence that
  // the business ran, and the dispatch job itself is never rewritten.
  return {ok: true, action: {type: 'finish', revision: control.revision,
    request_id: a.request_id, token: a.token, owner: a.owner, epoch: a.epoch}};
}
function dispose({job, control, existing, decision, binding, now = () => Date.now()}) {
  assert(typeof now === 'function', 'injected clock required');
  const reason = check(decision, job, now);
  if (reason) return deny(reason);
  try {v1.validate(control, binding);} catch (_) {return deny('CONTROL_RECORD_INVALID');}
  // A duplicate decision is answered before the revision check: replaying the
  // same act must not fail merely because the slot moved on since it was taken.
  const value = doc.record(decision, job, binding);
  if (existing !== null && existing !== undefined) {
    if (existing.job_id !== job.spec.id) return deny('CONFLICTING_DISPOSITION');
    return doc.sameAct(existing, value) ? deny('ALREADY_DISPOSED') : deny('CONFLICTING_DISPOSITION');
  }
  if (control.revision !== decision.control_revision) return deny('STALE_CONTROL_REVISION');
  if (control.owner !== job.wire.owner || control.epoch !== job.wire.epoch) return deny('WRONG_OWNER_EPOCH');
  const steps = [{type: 'persist_disposition', document: {_id: doc.id(job.spec.id), ...doc.encode(value, binding)}}];
  const close = closeStep({job, control});
  if (!close.ok) return deny(close.reason);
  if (close.action) steps.push({type: 'close_child_slot', action: close.action});
  assert(!steps.some(step => forbidden.includes(step.type)), 'a disposition never sends or retries');
  return {ok: true, record: value, steps};
}
function drain({control, queueControl, census, dispositions, cursor, proof, owner, binding}) {
  if (!census || typeof census !== 'object' || Array.isArray(census)) return deny('CENSUS_REQUIRED');
  // Completeness of the census cannot be proven from the store (doc-only reads).
  // It is an operator requirement, exactly like the drain proof.
  if (census.complete !== true || !doc.text(census.reference)) return deny('CENSUS_COMPLETENESS_REQUIRED');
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
  const steps = [];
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
  // Activation is the point of no return, so it is emitted last: a failure
  // anywhere earlier leaves a retryable state, a failure after it does not.
  steps.push({type: 'activate_child', action: {type: 'activate', owner, revision: control.revision, proof: clone(proof)}});
  assert(!steps.some(step => forbidden.includes(step.type)), 'a drain never sends or retries');
  return {ok: true, steps, next};
}
module.exports = {environment, decisions, recordFields, forbidden, id: doc.id, record: doc.record, validate: doc.validate,
  encode: doc.encode, decode: doc.decode, observe: doc.observe, closeStep, dispose, drain};
