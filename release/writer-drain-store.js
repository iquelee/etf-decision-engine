'use strict';
// Offline drain adapter. Reopens a held queue first, then reactivates the child
// control last, so any failure before activation leaves a retryable state.
const assert = require('assert');
const {isDeepStrictEqual} = require('util');
const plan = require('./writer-dispatch-plan');
const ledger = require('./writer-journal-cloudbase');
const journal = require('./writer-admission-journal');
const queueModule = require('./writer-dispatch-queue');
const procedure = require('./writer-hold-disposition');
const collection = ledger.productionNamespace.collection;
function createDrainStore({database}) {
  assert(database && typeof database.collection === 'function' && typeof database.startTransaction === 'function');
  assert(database.config && database.config.envName === plan.environment, 'explicit SDK environment required');
  assert(database.config.retries === 0 && database.config.keepalive === false, 'no SDK retries or reused-socket resend');
  const okay = r => assert(r && !r.code && typeof r.requestId === 'string' && r.requestId.length, 'ambiguous SDK acknowledgement');
  async function row(id) {
    const r = await database.collection(collection).doc(id).get();okay(r);
    assert(Array.isArray(r.data) && r.data.length <= 1);return r.data[0] || null;
  }
  const queue = queueModule.createQueue({database});
  return {
    async apply({target, census, dispositions, cursor, proof, owner = 'new'}) {
      assert(Object.hasOwn(plan.routes, target), 'declared dispatch target required');
      const binding = {environment: plan.environment, scope: 'production/' + target};
      const store = ledger.createProductionStore({database, binding});
      const control = await store.read(binding);
      const raw = await row(queueModule.controlId);
      const queueControl = raw === null ? null : queueModule.decode(raw);
      const planned = procedure.drain({control, queueControl, census, dispositions, cursor, proof, owner, binding});
      if (!planned.ok) return {ok: false, reason: planned.reason};
      const released = planned.steps.find(step => step.type === 'release_queue');
      if (released) {
        const result = await queue.release({revision: queueControl.revision, cursor: released.document.after});
        if (result.acknowledged !== true) return {ok: false, reason: 'QUEUE_RELEASE_UNAVAILABLE', activated: false};
        if (result.released !== true) return {ok: false, reason: 'QUEUE_' + result.reason, activated: false};
        // The plan is the expected result; refuse to report success on drift.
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
module.exports = {createDrainStore};
