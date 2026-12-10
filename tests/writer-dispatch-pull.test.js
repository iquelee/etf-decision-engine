'use strict';
// Pull mode: a writer takes its own queued jobs on the tick it already has.
// Model-only; no SDK, no cloud call.
const assert = require('assert');
const fixtures = require('./writer-dispatch-store.test');
const plan = require('../release/writer-dispatch-plan');
const storeAdapter = require('../release/writer-dispatch-cloudbase');
const queueModule = require('../release/writer-dispatch-queue');
const entry = require('../release/writer-entry');
const {createPull} = require('../release/writer-dispatch-pull');
const key = Buffer.alloc(32, 71);
const cycle = 'scheduled:' + 'a'.repeat(64);

// The queue discovers with where/orderBy/limit plus a command.gt cursor, which
// the plain fixture database does not model. Wrap it exactly like the host test.
function withQuery(f, base) {
  const send = f.b.send.bind(f.b);
  f.b.send = async (action, params = {}) => {
    if (action === 'database.getDocument' && params.query && !params.transactionId) {
      const where = JSON.parse(params.query);
      if (!Object.prototype.hasOwnProperty.call(where, '_id')) {
        assert.strictEqual(params.collectionName, storeAdapter.collection);
        const {job_id, ...base} = where;
        const rows = f.b.rows().filter((row) => Object.entries(base).every(([k, v]) => row[k] === v) &&
          (!job_id || row.job_id > job_id.$gt)).sort((a, b) => a.job_id.localeCompare(b.job_id)).slice(0, params.limit);
        return {requestId: 'fixture:page', data: {list: rows.map((row) => JSON.stringify(row)), offset: 0, limit: params.limit}};
      }
    }
    return send(action, params);
  };
  return {...base, command: {gt: (v) => ({$gt: v})}, collection(name) {
    assert.strictEqual(name, storeAdapter.collection);
    const col = base.collection(name);
    return {...col, where: (filter) => ({orderBy: () => ({limit: (limit) => ({get: async () => {
      const r = await f.b.send('database.getDocument', {collectionName: name, query: JSON.stringify(filter), order: JSON.stringify({job_id: 1}), limit});
      return {requestId: r.requestId, data: r.data.list.map(JSON.parse)};
    }})})})};
  }};
}

async function setup(target = 'fetchDailyData', task = 'daily', options = {}) {
  const f = await fixtures.fixture(target, task);
  await (options.prepare === false ? Promise.resolve() : f.prepareAndFinish());
  f.business = 0;
  const cid = queueModule.controlIdFor(target);
  if (options.seedQueue !== false) {
    f.b.seed(cid, queueModule.encode({schema: 1, environment: plan.environment, scope: queueModule.scope,
      revision: 0, state: 'OPEN', active: null, after: null}));
  }
  const database = withQuery(f, f.database);f.database = database;
  const store = storeAdapter.createStore({database, target});f.store = store;
  const queue = queueModule.createQueue({database, target});
  const worker = entry.createWorker({store: f.childStore, binding: f.childBinding, key, target: target + 'Node24', owner: 'new',
    runtimeIdentity: () => ({environment: plan.environment, node_major: 24, function_name: target + 'Node24'}),
    loadMain: async () => async () => {f.business++;return {ok: true};}});
  const pull = createPull({store, queue, key, limit: 2});
  f.drain = (id = cycle, execute) => pull({cycle: id, context: {}, execute: execute || ((wire) => worker(wire, {}))});
  f.queueOf = (t) => queueModule.createQueue({database, target: t});
  f.state = () => queueModule.decode(f.b.rows().find((row) => row._id === cid), cid);
  return f;
}

function job(f) { return f.store.read(f.spec.id); }

async function main() {
  let cases = 0;

  const ran = await setup();
  assert.strictEqual((await job(ran)).state, 'PREPARED');
  const first = await ran.drain();
  assert.strictEqual(first.executed, 1);assert.strictEqual(first.held, false);
  assert.strictEqual((await job(ran)).state, 'COMPLETE');assert.strictEqual(ran.business, 1);
  assert.strictEqual(ran.state().state, 'OPEN');assert.strictEqual(ran.state().after, ran.spec.id);
  const childAfter = await ran.childStore.read(ran.childBinding);
  assert.strictEqual(childAfter.active, null);assert.deepStrictEqual(childAfter.receipts, []);
  cases += 1;

  const replay = await ran.drain();
  assert.strictEqual(replay.executed, 0);assert.strictEqual(replay.reason, 'CYCLE_ALREADY_SEEN');assert.strictEqual(ran.business, 1);
  cases += 1;

  const nextCycle = 'scheduled:' + 'b'.repeat(64), second = await ran.drain(nextCycle);
  assert.strictEqual(second.executed, 0);assert.strictEqual(second.held, false);assert.strictEqual(ran.state().state, 'OPEN');
  cases += 1;

  const empty = await setup('fetchRealtimeData', 'realtime', {prepare: false});
  assert.strictEqual(empty.state().revision, 0);
  const nothing = await empty.drain();
  assert.strictEqual(nothing.executed, 0);assert.strictEqual(empty.state().state, 'OPEN');assert.strictEqual(empty.business, 0);
  cases += 1;

  const denied = await setup();
  const held = await denied.drain(cycle, () => null);
  assert.strictEqual(held.executed, 1);assert.strictEqual(held.held, true);assert.strictEqual(held.reason, 'JOB_HOLD');
  assert.strictEqual((await job(denied)).state, 'HOLD');assert.strictEqual(denied.state().state, 'HOLD');
  assert.strictEqual(denied.business, 0);
  cases += 1;

  // A foreign target's job is invisible to this writer's queue.
  const isolated = await setup('fetchDailyData', 'daily');
  const foreignSpec = plan.specification((await isolated.store.read(isolated.spec.id)).spec.parent, {name: 'fetchRealtimeData', data: {force: true, task_name: 'realtime'}});
  isolated.b.seed(foreignSpec.id, storeAdapter.encode(plan.prepare(null, foreignSpec)));
  const own = await isolated.drain();
  assert.strictEqual(own.executed, 1);
  assert.strictEqual((await isolated.store.read(foreignSpec.id)).state, 'PREPARED', 'a foreign job must stay untouched');
  cases += 1;
  // The legacy shared queue still sees every target.
  isolated.b.seed(queueModule.controlId, queueModule.encode({schema: 1, environment: plan.environment,
    scope: queueModule.scope, revision: 0, state: 'OPEN', active: null, after: null}));
  const legacyQueue = isolated.queueOf(null), legacyCycle = 'scheduled:' + 'c'.repeat(64);
  const reserved = await legacyQueue.reserve(legacyCycle);
  assert.strictEqual(reserved.reserved, true);
  const legacyPage = await legacyQueue.discover(reserved.reservation, null, 10);
  assert(legacyPage.ids.includes(foreignSpec.id), 'the shared queue must still see a foreign target');
  cases += 1;

  // The envelope carries a queryable target, and an old row is corrupt.
  const row = isolated.b.rows().find((value) => value._id === foreignSpec.id);
  assert.strictEqual(row.target, 'fetchRealtimeData');
  const stripped = {...row};delete stripped.target;
  assert.throws(() => storeAdapter.decode(stripped, foreignSpec.id), /corrupt dispatch envelope/, 'a row without target must be rejected');
  cases += 1;

  // Two targets never share a control record.
  assert.notStrictEqual(queueModule.controlIdFor('fetchDailyData'), queueModule.controlIdFor('fetchRealtimeData'));
  assert.strictEqual(queueModule.controlIdFor(null), queueModule.controlId);
  assert.throws(() => queueModule.createQueue({database: isolated.database, target: 'runDecisionEngine'}), /declared dispatch target/);
  cases += 1;

  // A missing control fails closed instead of creating one.
  const unseeded = await setup('fetchFundamentalNews', 'news', {seedQueue: false});
  const missing = await unseeded.drain();
  assert.strictEqual(missing.executed, 0);assert.strictEqual(missing.reason, 'QUEUE_UNAVAILABLE', 'an unprovisioned queue must not stop the schedule');
  assert(!unseeded.b.rows().some((value) => value._id === queueModule.controlIdFor('fetchFundamentalNews')));
  cases += 1;

  // The timer path must drain before it runs its own schedule, and it must not
  // run twice when a job already did the work.
  const wired = await setup('fetchDailyData', 'daily');
  const bootstrap = require('../release/writer-worker-bootstrap').createBootstrap({
    producer: 'fetchDailyData', sdk: {getCloudbaseContext: () => ({TCB_ENV: plan.environment, TRIGGER_SRC: 'timer'}),
      init: () => ({database: () => wired.database, callFunction: async () => ({})})},
    sdkVersion: '2.11.0', databaseVersion: '1.4.1', nodeMajor: () => 24,
    readEnvironment: (name) => ['WRITER_DAILY_SIGNING_KEY_HEX', 'WRITER_MATERIALIZER_SIGNING_KEY_HEX'].includes(name) ? key.toString('hex') : undefined,
    loadMain: async () => async () => {wired.business++;return {ok: true};}});
  const timerEvent = {Type: 'Timer', TriggerName: 'dailyFetch-2200', Message: 'writer-root-timer-v1', Time: '2026-11-11T14:00:00Z'};
  const recoveryEvent = {...timerEvent, TriggerName: 'dailyFetch-retry', Time: '2026-11-11T14:10:00Z'};
  const recovered = await bootstrap.main(recoveryEvent, {function_name: 'fetchDailyDataNode24'});
  assert.deepStrictEqual(recovered, {ok: true});
  assert.strictEqual(wired.business, 1);
  assert.strictEqual((await job(wired)).state, 'PREPARED', 'the gap recovery timer must leave manual tasks queued');
  cases += 1;
  const drained = await bootstrap.main(timerEvent, {function_name: 'fetchDailyDataNode24'});
  assert.strictEqual(drained.protocol, 'writer-pull-v1');assert.strictEqual(drained.executed, 1);
  assert.strictEqual(wired.business, 2);assert.strictEqual((await job(wired)).state, 'COMPLETE');
  cases += 1;
  const quietEvent = {...timerEvent, Time: '2026-11-12T14:00:00Z'};
  const scheduled = await bootstrap.main(quietEvent, {function_name: 'fetchDailyDataNode24'});
  // The local root unwraps a completed invocation to the business payload.
  assert.deepStrictEqual(scheduled, {ok: true}, 'an empty queue must fall through to the scheduled run');
  assert.strictEqual(wired.business, 3);
  cases += 1;

  console.log(JSON.stringify({status: 'PASS_PULL_DISPATCH', cases, evidence: 'MODEL_ONLY',
    control_scope: 'PER_TARGET', envelope_target: 'REQUIRED', settle: 'IN_PROCESS_SIGNED_WIRE',
    timer_wiring: 'DRAIN_THEN_SCHEDULE', cloud_calls: 0, network_attempts: 0}));
}
if (require.main === module) main().catch((error) => {console.error(error);process.exitCode = 1;});
module.exports = {setup};
