'use strict';
// Offline maintenance candidate. No SDK/client construction, CLI, HTTP entry,
// activation, retry or business invocation. An injected database is the ONLY
// effect dependency. Separate exact approval is required before production use.
const assert = require('assert'), crypto = require('crypto');
const {isDeepStrictEqual: same} = require('util');
const ledger = require('../../release/writer-journal-cloudbase');
const admission = require('../../release/writer-admission');
const entry = require('../../release/writer-entry');
const {canonical} = require('../../release/writer-admission-cloudbase');
const environment = ledger.productionNamespace.environment;
const target = 'fetchDailyData', binding = Object.freeze({environment, scope: 'production/' + target});
const collection = ledger.productionNamespace.collection;
const protocol = 'core-natural-root-disposition-v1';
const clone = x => JSON.parse(JSON.stringify(x));
const sha = x => crypto.createHash('sha256').update(canonical(x)).digest('hex');
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const text = x => typeof x === 'string' && /^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(x);
function shape(value, fields) {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepStrictEqual(Object.keys(value).sort(), fields.split(',').sort(), 'field whitelist');
}
function instant(x) {
  assert(typeof x === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x));
  assert.strictEqual(new Date(x).toISOString().replace('.000Z', 'Z'), x.replace('.000Z', 'Z'));
  return Date.parse(x);
}
function identity(receipt) {
  return {environment: receipt.environment, scope: receipt.scope, request_id: receipt.request_id,
    token: receipt.token, owner: receipt.owner, epoch: receipt.epoch};
}
function fingerprint(receipt) {return sha(identity(receipt));}
function root(input) {
  shape(input, 'target,trigger_name,scheduled_for,request_id');
  assert.strictEqual(input.target, target, 'only the Core daily natural root is supported');
  assert.strictEqual(input.trigger_name, 'dailyFetch-2200');instant(input.scheduled_for);
  const slot = new Date(input.scheduled_for);
  assert(slot.getUTCHours() === 14 && slot.getUTCMinutes() === 0 && slot.getUTCSeconds() === 0 &&
    slot.getUTCMilliseconds() === 0 && slot.getUTCDay() >= 1 && slot.getUTCDay() <= 5, 'fixed weekday 22:00 Beijing schedule required');
  assert.strictEqual(input.request_id, entry.scheduledRequest({environment, producer: target,
    trigger_name: input.trigger_name, scheduled_for: input.scheduled_for}), 'natural identity mismatch');
  return input;
}
function id(requestId) {
  assert(typeof requestId === 'string' && /^scheduled:[a-f0-9]{64}$/.test(requestId));
  return 'root-disposition:' + sha([environment, binding.scope, requestId]);
}
function act(value) {
  shape(value, 'source,decision,root,identity_sha256,control_revision,epoch,operator_reference,evidence_reference,application_sha256,evidence_sha256,decided_at,quiescence');
  root(value.root);
  assert.strictEqual(value.source, 'MANUAL_OPERATOR', 'inspection is not an operator decision');
  assert.strictEqual(value.decision, 'CLOSE_WITHOUT_REPLAY');
  assert([value.identity_sha256, value.application_sha256, value.evidence_sha256].every(hex));
  assert(Number.isSafeInteger(value.control_revision) && value.control_revision >= 0 && value.control_revision < Number.MAX_SAFE_INTEGER);
  assert(Number.isSafeInteger(value.epoch) && value.epoch >= 0 && value.epoch < Number.MAX_SAFE_INTEGER);
  assert(text(value.operator_reference) && text(value.evidence_reference));instant(value.decided_at);
  shape(value.quiescence, 'reference,observed_at,entries_closed,executions_terminal,retries_accounted_for');
  assert(text(value.quiescence.reference));instant(value.quiescence.observed_at);
  for (const field of ['entries_closed', 'executions_terminal', 'retries_accounted_for']) assert.strictEqual(value.quiescence[field], true);
  // These attestations are required evidence references, not platform proofs
  // implemented by this module. A separately qualified operator must prove them.
  return value;
}
function fresh(value, now) {
  const clock = now();assert(Number.isFinite(clock));
  const decided = instant(value.decided_at), observed = instant(value.quiescence.observed_at);
  assert(decided <= clock && decided >= clock - 300000, 'decision must be fresh');
  assert(observed <= decided && observed >= decided - 300000, 'quiescence evidence must precede the decision and be fresh');
}
function closedState(control, request, token, decision) {
  ledger.encodeControl(control, binding); // Strict V2 snapshot shape, not only state invariants.
  assert(request && token && same(request, token), 'dual receipt indexes must agree');
  ledger.encodeReceipt(request, binding, 'request');ledger.encodeReceipt(token, binding, 'token');
  assert.strictEqual(request.request_id, decision.root.request_id);
  assert.strictEqual(request.owner, 'new');assert.strictEqual(request.epoch, decision.epoch);
  assert.strictEqual(fingerprint(request), decision.identity_sha256, 'exact token/owner/epoch fingerprint required');
  assert.strictEqual(request.status, 'UNKNOWN', 'only UNKNOWN is manually closable');
  assert.strictEqual(control.state, 'HOLD');assert.strictEqual(control.owner, 'new');
  assert.strictEqual(control.epoch, decision.epoch);assert.strictEqual(control.revision, decision.control_revision, 'stale revision');
  assert(control.active && same(control.active, {request_id: request.request_id, token: request.token, owner: request.owner, epoch: request.epoch}), 'slot identity mismatch');
  assert.deepStrictEqual(control.receipts, [{request_id: request.request_id, token: request.token, status: 'UNKNOWN'}]);
  const result = admission.transition(control, {...control.active, revision: control.revision, type: 'finish'}, binding);
  assert(result.ok, 'sealed finish transition rejected');
  const next = result.next;next.receipts = next.receipts.filter(r => r.status !== 'COMPLETE');
  assert.strictEqual(next.state, 'HOLD');assert.strictEqual(next.active, null);
  assert.strictEqual(next.epoch, control.epoch);assert.strictEqual(next.owner, control.owner);
  return {control: next, receipt: {...request, status: 'COMPLETE'}};
}
function record(decision, control, request, token) {
  act(decision);closedState(control, request, token, decision);
  return {schema: 1, protocol, environment, scope: binding.scope, decision: clone(decision),
    before_control: clone(control), before_request: clone(request), before_token: clone(token),
    execution_status: 'MANUALLY_CLOSED', business_status: 'NOT_ASSERTED'};
}
function encode(value) {
  shape(value, 'schema,protocol,environment,scope,decision,before_control,before_request,before_token,execution_status,business_status');
  assert.strictEqual(value.schema, 1);assert.strictEqual(value.protocol, protocol);
  assert.strictEqual(value.environment, environment);assert.strictEqual(value.scope, binding.scope);
  assert.strictEqual(value.execution_status, 'MANUALLY_CLOSED');assert.strictEqual(value.business_status, 'NOT_ASSERTED');
  act(value.decision);closedState(value.before_control, value.before_request, value.before_token, value.decision);
  assert(Buffer.byteLength(canonical(value)) <= 8192, 'bounded immutable audit');
  return {schema: 1, kind: 'root-disposition', environment, scope: binding.scope,
    request_id: value.decision.root.request_id, payload_json: canonical(value)};
}
function decode(row, requestId) {
  if (row === null) return null;
  assert(row && typeof row.payload_json === 'string');const value = JSON.parse(row.payload_json);
  assert.strictEqual(value.decision.root.request_id, requestId);
  assert.deepStrictEqual(row, {_id: id(requestId), ...encode(value)}, 'immutable root audit is corrupt');return value;
}
const deny = (reason, changed = false) => ({ok: false, reason, changed, activated: false, can_retry: false, reconciliation_required: true});
function projection(control, request, audit, already = false) {
  return {ok: true, request_id: request.request_id, identity_sha256: fingerprint(request),
    control_state: control.state, control_revision: control.revision, epoch: control.epoch, owner: control.owner,
    execution_status: audit ? 'MANUALLY_CLOSED' : request.status, business_status: 'NOT_ASSERTED',
    disposition_id: audit ? id(request.request_id) : null, already,
    can_close: false, can_release: false, can_retry: false, activated: false, reconciliation_required: true};
}
function createStore({database}) {
  assert(database && typeof database.startTransaction === 'function');
  assert(database.config && database.config.envName === environment);
  assert.strictEqual(database.config.retries, 0);assert.strictEqual(database.config.keepalive, false);
  const okay = ack => assert(ack && !ack.code && typeof ack.requestId === 'string' && ack.requestId.length, 'unambiguous SDK acknowledgement required');
  async function read(tx, docId) {
    const ack = await tx.collection(collection).doc(docId).get();okay(ack);
    assert(ack.data === null || (typeof ack.data === 'object' && !Array.isArray(ack.data)));
    return ack.data;
  }
  async function snapshot(tx, spec) {
    const controlId = ledger.id(binding, 'control'), requestId = ledger.id(binding, 'request', spec.request_id);
    const control = ledger.decode(await read(tx, controlId), controlId, binding, 'control');assert(control);
    const request = ledger.decode(await read(tx, requestId), requestId, binding, 'request');assert(request, 'request receipt required');
    assert.strictEqual(request.request_id, spec.request_id);
    const tokenId = ledger.id(binding, 'token', request.token);
    const token = ledger.decode(await read(tx, tokenId), tokenId, binding, 'token');
    assert(token && same(request, token), 'dual receipt indexes must agree');
    const audit = decode(await read(tx, id(spec.request_id)), spec.request_id);
    if (audit) {
      assert(same(request, {...audit.before_request, status: 'COMPLETE'}), 'manual close must have a durable terminal pair');
      assert(!control.active || (control.active.request_id !== spec.request_id && control.active.token !== request.token));
    }
    return {controlId, requestId, tokenId, control, request, token, audit};
  }
  async function transaction(operation) {
    let tx, commitAttempted = false, rollbackAttempted = false;
    try {
      tx = await database.startTransaction();assert(tx && text(tx.getTransactionId()));
      return await operation(tx, async () => {commitAttempted = true;okay(await tx.commit());},
        async () => {rollbackAttempted = true;okay(await tx.rollback());});
    } catch (_) {
      // Once commit was submitted, stop. No readback-as-ack, rollback, retry or
      // compensating write. An explicit later inspection is a separate action.
      if (commitAttempted) return deny('COMMIT_OUTCOME_UNKNOWN', 'UNKNOWN');
      if (rollbackAttempted) return deny('ROLLBACK_OUTCOME_UNKNOWN', 'UNKNOWN');
      if (tx) {try {okay(await tx.rollback());} catch (_) {return deny('ROLLBACK_OUTCOME_UNKNOWN', 'UNKNOWN');}}
      return deny('SNAPSHOT_OR_TRANSITION_REJECTED');
    }
  }
  return {
    async inspect(spec) {
      try {root(spec);} catch (_) {return deny('ROOT_SPEC_INVALID');}
      spec = clone(spec);
      return transaction(async (tx, commit, rollback) => {
        const view = await snapshot(tx, spec);
        if (!view.audit) {
          assert.strictEqual(view.request.status, 'UNKNOWN');
          closedState(view.control, view.request, view.token, {root: spec, epoch: view.request.epoch,
            control_revision: view.control.revision, identity_sha256: fingerprint(view.request)});
        }
        await rollback();return projection(view.control, view.request, view.audit);
      });
    },
    async close(decision, now = () => Date.now()) {
      try {act(decision);fresh(decision, now);} catch (_) {return deny('MANUAL_DECISION_INVALID');}
      decision = clone(decision);
      return transaction(async (tx, commit, rollback) => {
        const view = await snapshot(tx, decision.root);
        if (view.audit) {
          assert(same(view.audit.decision, decision), 'a different act cannot replace an immutable audit');
          await rollback();return projection(view.control, view.request, view.audit, true);
        }
        const next = closedState(view.control, view.request, view.token, decision);
        fresh(decision, now); // Do not write if reads exhausted the evidence window.
        const audit = record(decision, view.control, view.request, view.token), col = tx.collection(collection);
        // Every read preceded every write. Audit and three existing journal
        // updates share ONE transaction and serialize through the control row.
        const inserted = await col.doc(id(decision.root.request_id)).create(encode(audit));okay(inserted);
        assert(inserted.inserted === 1 && inserted.ok === 1 && inserted.id === id(decision.root.request_id));
        for (const [docId, value] of [[view.controlId, ledger.encodeControl(next.control, binding)],
          [view.requestId, ledger.encodeReceipt(next.receipt, binding, 'request')],
          [view.tokenId, ledger.encodeReceipt(next.receipt, binding, 'token')]]) {
          const ack = await col.doc(docId).update(value);okay(ack);assert.strictEqual(ack.updated, 1);
        }
        await commit();return projection(next.control, next.receipt, audit);
      });
    }
  };
}
module.exports = {environment, target, binding, collection, protocol, root, id, fingerprint, act, record, encode, decode, createStore};
