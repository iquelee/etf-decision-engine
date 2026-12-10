'use strict';
// Offline adapter for the frozen disposition procedure. It writes the immutable
// record first, then closes the slot through the sealed journal transition, and
// never touches the dispatch job. No HTTP route, scheduler or retry lives here.
const assert = require('assert');
const plan = require('./writer-dispatch-plan');
const dispatch = require('./writer-dispatch-cloudbase');
const ledger = require('./writer-journal-cloudbase');
const journal = require('./writer-admission-journal');
const doc = require('./writer-disposition-record');
const procedure = require('./writer-hold-disposition');
const collection = ledger.productionNamespace.collection;
function createDispositionStore({database}) {
  assert(database && typeof database.collection === 'function' && typeof database.startTransaction === 'function');
  assert(database.config && database.config.envName === plan.environment, 'explicit SDK environment required');
  assert(database.config.retries === 0 && database.config.keepalive === false, 'no SDK retries or reused-socket resend');
  const okay = r => assert(r && !r.code && typeof r.requestId === 'string' && r.requestId.length, 'ambiguous SDK acknowledgement');
  async function row(id) {
    const r = await database.collection(collection).doc(id).get();okay(r);
    assert(Array.isArray(r.data) && r.data.length <= 1);return r.data[0] || null;
  }
  // The slot is the authority on whether a disposition took effect.
  const occupying = (control, job) => Boolean(control.active && control.active.request_id === job.wire.request_id);
  async function persist(document) {
    let tx, commitAttempted = false;
    try {
      tx = await database.startTransaction();
      assert(tx && typeof tx.getTransactionId() === 'string' && tx.getTransactionId().length);
      const ack = await tx.collection(collection).doc(document._id).create(document);okay(ack);
      assert(ack.inserted === 1 && ack.ok === 1 && ack.id === document._id);
      commitAttempted = true;okay(await tx.commit());return {ok: true};
    } catch (error) {
      // Once commit was sent its outcome is unknown: no rollback, no re-submit.
      if (tx && !commitAttempted) {try {await tx.rollback();} catch (_) {}}
      return {ok: false};
    }
  }
  async function close(store, binding, job, control, record) {
    const step = procedure.closeStep({job, control});
    if (!step.ok) return {ok: false, reason: step.reason, record, applied: false, already: Boolean(record && record.already)};
    if (!step.action) return {ok: true, applied: true, record, already: Boolean(record.already)};
    const result = await journal.apply(store, binding, step.action);
    if (!result.ok) return {ok: false, reason: 'SLOT_CLOSE_FAILED', detail: result.reason, record, applied: false, already: Boolean(record && record.already)};
    const after = await store.read(binding);
    return {ok: true, applied: !occupying(after, job), record, already: Boolean(record && record.already)};
  }
  return {
    async apply({jobId, decision, now = () => Date.now()}) {
      assert(typeof now === 'function', 'injected clock required');
      const job = dispatch.decode(await row(jobId), jobId);
      if (!job) return {ok: false, reason: 'JOB_NOT_FOUND'};
      const binding = {environment: plan.environment, scope: 'production/' + job.spec.target};
      const store = ledger.createProductionStore({database, binding});
      const control = await store.read(binding);
      let existing;
      try {existing = doc.decode(await row(doc.id(jobId)), jobId, binding);}
      catch (_) {return {ok: false, reason: 'DISPOSITION_RECORD_CORRUPT'};}
      const planned = procedure.dispose({job, control, existing, binding, now,
        // A direct caller may pin the revision it saw; the admin route omits it
        // and the server binds the act to the control state it is changing.
        decision: decision && decision.control_revision === undefined ? {...decision, control_revision: control.revision} : decision});
      if (!planned.ok && planned.reason !== 'ALREADY_DISPOSED') return {ok: false, reason: planned.reason};
      if (!planned.ok) {
        // Same decision already on file: converge instead of failing forever. A
        // different payload was refused above as a conflict.
        if (!occupying(control, job)) return {ok: true, applied: true, record: existing, already: true};
        return close(store, binding, job, control, {...existing, already: true});
      }
      const document = planned.steps[0].document;
      // The record is written in its own manual transaction so a definite commit
      // acknowledgement exists before anything touches the child control.
      const persisted = await persist(document);
      if (!persisted.ok) {
        const raced = await row(document._id);
        const value = raced && doc.decode(raced, jobId, binding);
        if (!value) return {ok: false, reason: 'DISPOSITION_PERSIST_UNAVAILABLE'};
        if (!doc.sameAct(value, planned.record)) return {ok: false, reason: 'CONFLICTING_DISPOSITION'};
        return close(store, binding, job, control, {...value, already: true});
      }
      // The record exists from here on. A failure below leaves a visible partial
      // state that a retry of the same decision converges.
      return close(store, binding, job, control, planned.record);
    }
  };
}
module.exports = {collection, createDispositionStore};
