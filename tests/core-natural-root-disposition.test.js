'use strict';
const assert = require('assert'), path = require('path');
const doc = require('../probes/v3-core-recovery/natural-root-disposition');
const journal = require('../release/writer-admission-journal');
const ledger = require('../release/writer-journal-cloudbase');
const entry = require('../release/writer-entry');
const {backend, fakeDatabase} = require('./writer-journal-cloudbase.test');
const copy = x => JSON.parse(JSON.stringify(x));
const instant = '2026-11-21T07:00:00.000Z', now = () => Date.parse(instant);
const root = {target: 'fetchDailyData', trigger_name: 'dailyFetch-2200', scheduled_for: '2026-11-17T14:00:00Z',
  request_id: entry.scheduledRequest({environment: doc.environment, producer: 'fetchDailyData',
    trigger_name: 'dailyFetch-2200', scheduled_for: '2026-11-17T14:00:00Z'})};
const privateToken = 'fixture:private-natural-root-token';
const writes = calls => calls.filter(c => /database\.(insertDocument|modifyDocument|commitTransaction)$/.test(c.action));
async function exercise(make) {
  let cases = 0;
  async function fixture() {
    const {b, database} = make();
    b.seed(ledger.id(doc.binding, 'control'), ledger.encodeControl({...journal.initial(doc.binding), owner: 'new', epoch: 1, state: 'ACTIVE'}, doc.binding));
    b.seed('fixture:unrelated', {kind: 'preserved', value: 'historical-journal-do-not-touch'});
    const store = ledger.createProductionStore({database, binding: doc.binding});
    const identity = {request_id: root.request_id, token: privateToken, owner: 'new', epoch: 1, revision: 0};
    assert.strictEqual((await journal.execute(store, doc.binding, identity, () => {throw Error('fixture:unknown');})).outcome, 'UNKNOWN');
    const control = await store.read(doc.binding), request = JSON.parse(b.rows().find(r => r.kind === 'request').payload_json);
    const decision = {source: 'MANUAL_OPERATOR', decision: 'CLOSE_WITHOUT_REPLAY', root: copy(root),
      identity_sha256: doc.fingerprint(request), control_revision: control.revision, epoch: control.epoch,
      operator_reference: 'operator:fixture', evidence_reference: 'evidence:fixture',
      application_sha256: 'a'.repeat(64), evidence_sha256: 'b'.repeat(64), decided_at: instant,
      quiescence: {reference: 'quiescence:fixture', observed_at: instant, entries_closed: true, executions_terminal: true, retries_accounted_for: true}};
    return {b, database, store, control, request, decision, recovery: doc.createStore({database})};
  }
  const f = await fixture(), before = f.b.rows(), start = f.b.calls.length;
  const inspected = await f.recovery.inspect(root);
  assert.strictEqual(inspected.ok, true);assert.strictEqual(inspected.execution_status, 'UNKNOWN');
  assert.strictEqual(inspected.business_status, 'NOT_ASSERTED');assert.strictEqual(inspected.identity_sha256, f.decision.identity_sha256);
  assert.strictEqual(inspected.can_close, false);assert.strictEqual(inspected.can_release, false);assert.strictEqual(inspected.can_retry, false);
  assert.strictEqual(inspected.reconciliation_required, true);
  assert.deepStrictEqual(writes(f.b.calls.slice(start)), []);assert.deepStrictEqual(f.b.rows(), before);cases++;
  const closeStart = f.b.calls.length, result = await f.recovery.close(f.decision, now);
  const closeEnd = f.b.calls.length;
  assert.strictEqual(result.ok, true);assert.strictEqual(result.execution_status, 'MANUALLY_CLOSED');
  assert.strictEqual(result.business_status, 'NOT_ASSERTED');assert.strictEqual(result.control_state, 'HOLD');assert.strictEqual(result.activated, false);
  assert(!JSON.stringify(result).includes(privateToken));assert(!JSON.stringify(inspected).includes(privateToken));
  const closed = await f.store.read(doc.binding);assert.strictEqual(closed.active, null);assert.strictEqual(closed.state, 'HOLD');
  assert.strictEqual(closed.epoch, 1);assert.strictEqual(closed.revision, f.control.revision + 1);
  const rows = f.b.rows(), audit = rows.find(r => r.kind === 'root-disposition');
  assert.strictEqual(rows.length, before.length + 1);
  const value = doc.decode(audit, root.request_id);
  assert.deepStrictEqual(value.before_control, f.control);assert.deepStrictEqual(value.before_request, f.request);
  assert.deepStrictEqual(value.before_token, f.request);assert.strictEqual(value.before_request.status, 'UNKNOWN');
  assert(rows.filter(r => ['request', 'token'].includes(r.kind)).every(r => JSON.parse(r.payload_json).status === 'COMPLETE'));
  assert.deepStrictEqual(rows.find(r => r._id === 'fixture:unrelated'), before.find(r => r._id === 'fixture:unrelated'));
  const calls = f.b.calls.slice(closeStart, closeEnd), mutations = writes(calls);
  assert.strictEqual(mutations.filter(c => c.action === 'database.insertDocument').length, 1);
  assert.strictEqual(mutations.filter(c => c.action === 'database.modifyDocument').length, 3);
  assert.strictEqual(mutations.filter(c => c.action === 'database.commitTransaction').length, 1);
  assert.strictEqual(mutations[0].action, 'database.insertDocument');
  assert.strictEqual(new Set(mutations.map(c => c.params.transactionId)).size, 1, 'one atomic snapshot transaction');
  assert(!calls.slice(calls.findIndex(c => c.action === 'database.insertDocument')).some(c => c.action === 'database.getDocument'), 'all reads precede writes');cases++;
  const readback = await f.recovery.inspect(root);
  assert.strictEqual(readback.execution_status, 'MANUALLY_CLOSED');assert.strictEqual(readback.business_status, 'NOT_ASSERTED');
  const duplicateAt = f.b.calls.length;
  assert.strictEqual((await f.recovery.close(f.decision, now)).already, true);
  assert.deepStrictEqual(writes(f.b.calls.slice(duplicateAt)), []);cases++;
  const conflictAt = f.b.calls.length;
  const conflicting = copy(f.decision);conflicting.evidence_sha256 = 'c'.repeat(64);
  assert.strictEqual((await f.recovery.close(conflicting, now)).ok, false);
  assert.deepStrictEqual(writes(f.b.calls.slice(conflictAt)), []);assert.deepStrictEqual(f.b.rows(), rows);cases++;
  let executions = 0;
  for (const request_id of [root.request_id, 'scheduled:' + 'f'.repeat(64)]) {
    const outcome = await journal.execute(f.store, doc.binding, {request_id, token: request_id === root.request_id ? privateToken : 'fixture:new-token',
      revision: closed.revision, owner: 'new', epoch: 1}, () => {executions++;});
    assert.strictEqual(outcome.executed, false);
  }
  assert.strictEqual(executions, 0);assert.strictEqual((await f.store.read(doc.binding)).state, 'HOLD');cases++;
  const staleEvidence = await fixture(), staleBefore = staleEvidence.b.rows(), staleAt = staleEvidence.b.calls.length;
  let ticks = 0;
  assert.strictEqual((await staleEvidence.recovery.close(staleEvidence.decision, () => now() + (ticks++ ? 300001 : 0))).ok, false);
  assert.deepStrictEqual(writes(staleEvidence.b.calls.slice(staleAt)), []);assert.deepStrictEqual(staleEvidence.b.rows(), staleBefore);cases++;
  // Capturing arguments precedes the first awaited database operation.
  const mutation = await fixture(), approved = copy(mutation.decision), originalStart = mutation.database.startTransaction.bind(mutation.database);
  mutation.database.startTransaction = async () => {
    mutation.decision.root.request_id = 'scheduled:' + 'e'.repeat(64);mutation.decision.evidence_sha256 = 'e'.repeat(64);
    return originalStart();
  };
  assert.strictEqual((await mutation.recovery.close(mutation.decision, now)).ok, true);
  assert.deepStrictEqual(doc.decode(mutation.b.rows().find(r => r.kind === 'root-disposition'), root.request_id).decision, approved);cases++;
  // Input validation precedes every database operation, including Gen roots,
  // dispatch identities, extra fields, stale decisions and unsafe attestations.
  const invalid = await fixture();
  const mutationsOfDecision = [
    d => {d.root.target = 'runGen1ShadowEod';}, d => {d.root.target = 'runGen2ShadowEod';},
    d => {d.root.target = 'materializeIndicators';}, d => {d.root.request_id = 'dispatch:' + 'a'.repeat(64);},
    d => {d.root.trigger_name = 'other';}, d => {d.root.scheduled_for = '2026-11-18T14:00:00Z';},
    d => {d.source = 'INSPECTION';}, d => {d.decision = 'CLOSED_VERIFIED';}, d => {d.can_release = true;},
    d => {d.identity_sha256 = '';}, d => {d.application_sha256 = 'unapproved';}, d => {d.evidence_sha256 = '';},
    d => {d.control_revision = -1;}, d => {d.epoch = Number.MAX_SAFE_INTEGER;},
    d => {d.decided_at = '2026-11-20T07:00:00.000Z';}, d => {d.decided_at = '2026-11-21T07:00:01.000Z';},
    d => {d.quiescence.observed_at = '2026-11-21T07:00:01.000Z';}, d => {d.quiescence.observed_at = '2026-11-20T07:00:00.000Z';},
    d => {d.quiescence.entries_closed = false;}, d => {d.quiescence.executions_terminal = false;},
    d => {d.quiescence.retries_accounted_for = false;}, d => {d.quiescence.extra = true;},
    d => {d.operator_reference = '';}
  ];
  for (const mutate of mutationsOfDecision) {
    const d = copy(invalid.decision);mutate(d);const at = invalid.b.calls.length;
    assert.strictEqual((await invalid.recovery.close(d, now)).reason, 'MANUAL_DECISION_INVALID');
    assert.strictEqual(invalid.b.calls.length, at);
  }
  cases += mutationsOfDecision.length;
  for (const field of ['identity_sha256', 'control_revision', 'epoch']) {
    const x = await fixture(), previous = x.b.rows(), d = copy(x.decision);
    d[field] = field === 'identity_sha256' ? 'e'.repeat(64) : d[field] + 1;
    const at = x.b.calls.length;assert.strictEqual((await x.recovery.close(d, now)).ok, false);
    assert.deepStrictEqual(writes(x.b.calls.slice(at)), []);assert.deepStrictEqual(x.b.rows(), previous);cases++;
  }
  for (const corrupt of ['token', 'control', 'audit']) {
    const x = await fixture();
    if (corrupt === 'audit') x.b.seed(doc.id(root.request_id), {kind: 'root-disposition', payload_json: '{}'});
    else {
      const row = x.b.rows().find(r => r.kind === corrupt), value = JSON.parse(row.payload_json);
      if (corrupt === 'token') value.status = 'RUNNING';else value.active.token = 'fixture:wrong-slot';
      x.b.seed(row._id, {...row, payload_json: JSON.stringify(value)});
    }
    const previous = x.b.rows(), at = x.b.calls.length;
    assert.strictEqual((await x.recovery.close(x.decision, now)).ok, false);
    assert.deepStrictEqual(writes(x.b.calls.slice(at)), []);assert.deepStrictEqual(x.b.rows(), previous);cases++;
  }
  // A running receipt or a terminal legacy pair is not this manual UNKNOWN
  // operation, even if a caller supplies the right hash and revision.
  for (const status of ['RUNNING', 'COMPLETE']) {
    const x = await fixture();
    const control = copy(x.control);
    if (status === 'RUNNING') control.receipts[0].status = 'RUNNING';else {control.active = null;control.receipts = [];}
    x.b.seed(ledger.id(doc.binding, 'control'), ledger.encodeControl(control, doc.binding));
    for (const kind of ['request', 'token']) {
      const receipt = {...x.request, status}, value = kind === 'request' ? root.request_id : privateToken;
      x.b.seed(ledger.id(doc.binding, kind, value), ledger.encodeReceipt(receipt, doc.binding, kind));
    }
    const previous = x.b.rows(), at = x.b.calls.length;
    assert.strictEqual((await x.recovery.close(x.decision, now)).ok, false);
    assert.strictEqual((await x.recovery.inspect(root)).ok, false);
    assert.deepStrictEqual(writes(x.b.calls.slice(at)), []);assert.deepStrictEqual(x.b.rows(), previous);cases++;
  }
  // Every partial-write failure rolls back the audit and all journal changes.
  for (const faultKind of ['audit', 'control', 'request', 'token', 'zero-match']) {
    const x = await fixture(), previous = x.b.rows(), at = x.b.calls.length;
    const faultId = faultKind === 'audit' ? doc.id(root.request_id) : ledger.id(doc.binding,
      faultKind === 'zero-match' ? 'control' : faultKind, faultKind === 'request' ? root.request_id : faultKind === 'token' ? privateToken : '');
    x.b.fault = {action: faultKind === 'audit' ? 'database.insertDocument' : 'database.modifyDocument',
      when: p => JSON.stringify(p).includes(faultId), ...(faultKind === 'zero-match' ? {response: {requestId: 'fixture:zero', data: {updated: 0}}} : {throw: true})};
    assert.strictEqual((await x.recovery.close(x.decision, now)).ok, false);
    assert.strictEqual(x.b.fault, null, 'the selected partial-write fault must actually fire');
    assert.deepStrictEqual(x.b.rows(), previous);
    assert.strictEqual(x.b.calls.slice(at).filter(c => c.action === 'database.commitTransaction').length, 0);
    assert.strictEqual(x.b.calls.slice(at).filter(c => c.action === 'database.abortTransaction').length, 1);cases++;
  }
  for (const after of [false, true]) {
    const x = await fixture(), previous = x.b.rows(), at = x.b.calls.length;
    x.b.fault = {action: 'database.commitTransaction', after, throw: true};
    const result = await x.recovery.close(x.decision, now);
    assert.strictEqual(result.reason, 'COMMIT_OUTCOME_UNKNOWN');assert.strictEqual(result.changed, 'UNKNOWN');
    assert.strictEqual(x.b.fault, null, 'the selected commit fault must actually fire');
    const tail = x.b.calls.slice(at), commit = tail.findIndex(c => c.action === 'database.commitTransaction');
    assert.strictEqual(tail.filter(c => c.action === 'database.commitTransaction').length, 1);
    assert.strictEqual(tail.length, commit + 1, 'no readback, rollback, retry or compensation after commit submission');
    if (!after) assert.deepStrictEqual(x.b.rows(), previous);
    assert.strictEqual((await x.recovery.inspect(root)).execution_status, after ? 'MANUALLY_CLOSED' : 'UNKNOWN');cases++;
  }
  const rollback = await fixture(), rollbackAt = rollback.b.calls.length;
  rollback.b.fault = {action: 'database.abortTransaction', throw: true};
  assert.strictEqual((await rollback.recovery.inspect(root)).reason, 'ROLLBACK_OUTCOME_UNKNOWN');
  assert.strictEqual(rollback.b.fault, null);
  assert.strictEqual(rollback.b.calls.slice(rollbackAt).filter(c => c.action === 'database.abortTransaction').length, 1);cases++;
  const race = await fixture();
  const raced = await Promise.all([race.recovery.close(race.decision, now), doc.createStore({database: race.database}).close(race.decision, now)]);
  assert.strictEqual(raced.filter(r => r.ok && !r.already).length, 1);
  assert.strictEqual(race.b.rows().filter(r => r.kind === 'root-disposition').length, 1);
  assert.strictEqual((await race.store.read(doc.binding)).state, 'HOLD');cases++;
  const drift = await fixture(), originalSend = drift.b.send.bind(drift.b);let changed = false;
  drift.b.send = async (action, params) => {
    if (!changed && action === 'database.modifyDocument') {
      changed = true;
      drift.b.seed(ledger.id(doc.binding, 'control'), ledger.encodeControl({...drift.control, revision: drift.control.revision + 1}, doc.binding));
    }
    return originalSend(action, params);
  };
  assert.strictEqual((await drift.recovery.close(drift.decision, now)).ok, false);
  assert.strictEqual(drift.b.rows().some(r => r.kind === 'root-disposition'), false);
  const drifted = await drift.store.read(doc.binding);assert(drifted.active);assert.strictEqual(drifted.revision, drift.control.revision + 1);cases++;
  // Explicit later activation is outside the tool. Inspection still labels the
  // old pair as manual closure instead of inventing a successful business run.
  const control = await f.store.read(doc.binding);
  assert((await journal.apply(f.store, doc.binding, {type: 'activate', revision: control.revision, owner: 'new',
    proof: {reference: 'fixture:external-activation', entries_closed: true, executions_terminal: true, retries_accounted_for: true}})).ok);
  const activated = await f.recovery.inspect(root);
  assert.strictEqual(activated.control_state, 'ACTIVE');assert.strictEqual(activated.execution_status, 'MANUALLY_CLOSED');
  assert.strictEqual(activated.business_status, 'NOT_ASSERTED');cases++;
  for (const config of [{envName: 'other'}, {retries: 1}, {keepalive: true}]) {
    const {database} = make();Object.assign(database.config, config);assert.throws(() => doc.createStore({database}));
  }
  const builders = [require('../release/prepare-writer-workers'), require('../release/prepare-writer-six-workers')];
  assert(!JSON.stringify(builders.map(b => b.modules)).includes('natural-root-disposition'));
  return {status: 'PASS_OFFLINE_NATURAL_ROOT_DISPOSITION', cases, atomic_documents: 4,
    old_unknown_snapshots_retained: true, closes_without_activation_or_business_replay: true,
    commit_ambiguity_stops_without_readback: true, inspection_always_requires_reconciliation: true,
    production_package_wiring: 'ABSENT', platform_quiescence: 'OPERATOR_EVIDENCE_REQUIRED_NOT_PROVEN', cloud_calls: 0};
}
async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.log(JSON.stringify({...await exercise(() => {const b = backend(JSON, doc.collection);
      return {b, database: fakeDatabase(b, doc.environment, doc.collection)};}), transport: 'MODEL_ONLY'}));return;
  }
  assert(args.length === 4 && args[0] === '--package' && args[2] === '--file-map');
  const {verifyPackage} = require('../scripts/lib/verified-writer-package');
  const {root} = verifyPackage(path.resolve(args[1]), path.resolve(args[3]));
  assert.strictEqual(require(path.join(root, 'node_modules/@cloudbase/database/package.json')).version, '1.4.1');
  const {Db} = require(path.join(root, 'node_modules/@cloudbase/database')), {EJSON} = require(path.join(root, 'node_modules/bson'));
  const previous = Db.reqClass, transports = new Map();let attempts = 0;
  const deny = () => {attempts++;throw Error('OFFLINE_NETWORK_DENIED');};
  for (const name of ['http', 'https']) {const m = require(name);m.get = m.request = deny;}
  require('net').Socket.prototype.connect = deny;require('tls').connect = deny;global.fetch = deny;
  try {
    Db.reqClass = class {constructor(config) {this.transport = transports.get(config.transportKey);assert(this.transport);}
      send(action, params) {return this.transport.send(action, params);}};
    const result = await exercise(() => {
      const b = backend(EJSON, doc.collection), transportKey = 'fixture:' + transports.size;transports.set(transportKey, b);
      return {b, database: new Db({envName: doc.environment, transportKey, retries: 0, keepalive: false, throwOnCode: true})};
    });
    assert.strictEqual(attempts, 0);verifyPackage(root, path.resolve(args[3]));
    console.log(JSON.stringify({...result, transport: 'REAL_DATABASE_1_4_1_EJSON_MEMORY_WIRE', runtime: process.version, network_attempts: attempts}));
  } finally {Db.reqClass = previous;}
}
if (require.main === module) main().catch(error => {console.error(error);process.exitCode = 1;});
