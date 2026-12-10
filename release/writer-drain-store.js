'use strict';
// Offline drain adapter. It reads the census and the dispositions itself, records
// the audit entry, reopens the queue, and activates the control last.
const assert = require('assert');
const {isDeepStrictEqual} = require('util');
const plan = require('./writer-dispatch-plan');
const ledger = require('./writer-journal-cloudbase');
const journal = require('./writer-admission-journal');
const queueModule = require('./writer-dispatch-queue');
const procedure = require('./writer-hold-disposition');
const dispositionDoc = require('./writer-disposition-record');
const drainDoc = require('./writer-drain-record');
const collection = ledger.productionNamespace.collection;
const maxCensus = 64;
function createDrainStore({database}) {
  assert(database && typeof database.collection === 'function' && typeof database.startTransaction === 'function');
  assert(database.config && database.config.envName === plan.environment, 'explicit SDK environment required');
  assert(database.config.retries === 0 && database.config.keepalive === false, 'no SDK retries or reused-socket resend');
  const okay = r => assert(r && !r.code && typeof r.requestId === 'string' && r.requestId.length, 'ambiguous SDK acknowledgement');
  async function row(id) {
    const r = await database.collection(collection).doc(id).get();okay(r);
    assert(Array.isArray(r.data) && r.data.length <= 1);return r.data[0] || null;
  }
  async function persist(document) {
    let tx, commitAttempted = false;
    try {
      tx = await database.startTransaction();
      assert(tx && typeof tx.getTransactionId() === 'string' && tx.getTransactionId().length);
      const ack = await tx.collection(collection).doc(document._id).create(document);okay(ack);
      assert(ack.inserted === 1 && ack.ok === 1 && ack.id === document._id);
      commitAttempted = true;okay(await tx.commit());return {ok: true};
    } catch (error) {
      if (tx && !commitAttempted) {try {await tx.rollback();} catch (_) {}}
      return {ok: false};
    }
  }
  return {
    async apply({target, job_ids, census_reference, evidence_reference, cursor, proof, owner = 'new',
      operator_reference, now = () => Date.now()}) {
      assert(Array.isArray(job_ids) && job_ids.length >= 1 && job_ids.length <= maxCensus, 'bounded census required');
      assert(Object.hasOwn(plan.routes, target), 'declared dispatch target required');
      const queueId = queueModule.controlIdFor(target);
      const queue = queueModule.createQueue({database, target});
      const binding = {environment: plan.environment, scope: 'production/' + target};
      const store = ledger.createProductionStore({database, binding});
      const jobs = [];
      for (const jobId of job_ids) {
        const job = require('./writer-dispatch-cloudbase').decode(await row(jobId), jobId);
        if (!job) return {ok: false, reason: 'CENSUS_JOB_NOT_FOUND'};
        if (job.spec.target !== target) return {ok: false, reason: 'CENSUS_FOREIGN_TARGET'};
        jobs.push(job);
      }
      const control = await store.read(binding);
      if (!control) return {ok: false, reason: 'CONTROL_MISSING'};
      // Replay of a drain that already advanced this epoch is a success, not a
      // new decision: the audit record and the epoch already agree.
      if (control.state === 'ACTIVE') {
        const done = drainDoc.decode(await row(drainDoc.id(target, control.epoch)), target, control.epoch, binding);
        if (done && done.previous_epoch === control.epoch - 1)
          return {ok: true, activated: true, already: true, epoch: control.epoch, revision: control.revision, queue_released: false};
      }
      // Coverage is checked only for listed HOLD jobs. The caller must provide
      // independently verified complete census evidence; exact-ID reads cannot
      // discover omitted jobs. This does not establish legacy writer quiescence.
      const dispositions = [];
      for (const job of jobs) {
        if (job.state !== 'HOLD') continue;
        let value;
        try {value = dispositionDoc.decode(await row(dispositionDoc.id(job.spec.id)), job.spec.id, binding);}
        catch (_) {return {ok: false, reason: 'DISPOSITION_RECORD_CORRUPT'};}
        if (value) dispositions.push({job_id: job.spec.id});
      }
      const raw = await row(queueId);
      if (raw === null) return {ok: false, reason: 'QUEUE_CONTROL_MISSING'};
      const queueControl = queueModule.decode(raw, queueId);
      const planned = procedure.drain({control, queueControl, census: {jobs, complete: true, reference: census_reference},
        dispositions, cursor, proof, owner, binding});
      if (!planned.ok) return {ok: false, reason: planned.reason};
      const value = drainDoc.record({binding, previous_epoch: control.epoch, control_revision: control.revision,
        census_size: jobs.length, census_reference, evidence_reference, operator_reference, decided_at: new Date(now()).toISOString()});
      const document = {_id: drainDoc.id(target, value.next_epoch), ...drainDoc.encode(value, binding)};
      // The audit entry lands before any state changes; a retry sees it and skips.
      const persisted = await persist(document);
      if (!persisted.ok) {
        let raced;
        try {raced = drainDoc.decode(await row(document._id), target, value.next_epoch, binding);}
        catch (_) {return {ok: false, reason: 'DRAIN_RECORD_CORRUPT'};}
        if (!raced) return {ok: false, reason: 'DRAIN_RECORD_UNAVAILABLE'};
        if (raced.previous_epoch !== value.previous_epoch || raced.census_size !== value.census_size)
          return {ok: false, reason: 'CONFLICTING_DRAIN_RECORD'};
      }
      const released = planned.steps.find(step => step.type === 'release_queue');
      if (released) {
        const result = await queue.release({revision: queueControl.revision, cursor: released.document.after});
        if (result.acknowledged !== true) return {ok: false, reason: 'QUEUE_RELEASE_UNAVAILABLE', activated: false};
        if (result.released !== true) return {ok: false, reason: 'QUEUE_' + result.reason, activated: false};
        if (result.revision !== released.document.revision || result.state !== 'OPEN' || result.after !== released.document.after)
          return {ok: false, reason: 'QUEUE_RELEASE_DRIFT', activated: false};
      }
      const activate = planned.steps.find(step => step.type === 'activate_child');
      const result = await journal.apply(store, binding, activate.action);
      if (!result.ok) return {ok: false, reason: 'ACTIVATION_FAILED', detail: result.reason, activated: false, queue_released: Boolean(released)};
      const after = await store.read(binding);
      assert(isDeepStrictEqual(after, planned.next.next), 'activation result must match the sealed transition');
      return {ok: true, activated: true, epoch: after.epoch, revision: after.revision, queue_released: Boolean(released)};
    }
  };
}
module.exports = {createDrainStore, maxCensus};
