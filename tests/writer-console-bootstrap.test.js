'use strict';
// The console checklist must stay generated, not hand-typed: every id and
// payload has to round-trip through the module that will read it in production.
const assert = require('assert');
const {build} = require('../scripts/render-console-bootstrap');
const admission = require('../release/writer-admission');
const journal = require('../release/writer-journal-cloudbase');
const queue = require('../release/writer-dispatch-queue');
const plan = require('../release/writer-dispatch-plan');

function main() {
  let cases = 0;
  const result = build();
  assert.strictEqual(result.status, 'OFFLINE_RENDER_ONLY_NO_CLOUD_WRITE');
  assert.deepStrictEqual(result.counters, {cloud_mutations: 0, cloud_invocations: 0, network_calls: 0});
  cases += 1;

  assert.strictEqual(result.producer_controls.length, 7);
  const names = result.producer_controls.map((row) => row.function_name).sort();
  assert.deepStrictEqual(names, ['adminGateway', 'extractFundamental', 'fetchDailyData', 'fetchFundamentalNews',
    'fetchRealtimeData', 'materializeIndicators', 'runDecisionEngine']);
  cases += 1;

  for (const row of result.producer_controls) {
    const binding = {environment: result.environment, scope: 'production/' + row.function_name};
    assert.strictEqual(row.scope, binding.scope);
    assert(/^control:[a-f0-9]{64}$/.test(row.id), 'control id must be the journal hash');
    assert.strictEqual(row.id, journal.id(binding, 'control'), 'id must be derived, not chosen');
    const control = JSON.parse(row.document.payload_json);
    admission.validate(control, binding);
    assert.strictEqual(control.owner, 'new');
    assert.strictEqual(control.state, 'ACTIVE');
    assert.strictEqual(control.active, null);
    assert.deepStrictEqual(control.receipts, []);
    assert.strictEqual(row.document.schema, 2, 'V2 envelope required');
    assert.deepStrictEqual(row.document, journal.encodeControl(control, binding), 'payload must round-trip byte for byte');
    cases += 1;
  }

  assert.strictEqual(result.queue_controls.length, 4);
  assert.deepStrictEqual(result.queue_controls.map((row) => row.target), Object.keys(plan.routes));
  for (const row of result.queue_controls) {
    assert.strictEqual(row.id, queue.controlIdFor(row.target));
    const control = JSON.parse(row.document.payload_json);
    queue.validate(control);
    assert.strictEqual(control.state, 'OPEN');
    assert.strictEqual(control.active, null);
    assert.deepStrictEqual(row.document, queue.encode(control));
    cases += 1;
  }

  assert.strictEqual(result.rollout.id, 'rollout:adminGateway');
  assert.deepStrictEqual(Object.keys(result.rollout.document).sort(), ['environment', 'revision', 'schema', 'scope', 'state']);
  assert.strictEqual(result.rollout.document.state, 'OPEN');
  assert.strictEqual(result.rollout.document.scope, 'production/writer-rollout');
  cases += 1;

  const expected = [...queue.discoverKeys('fetchDailyData'), queue.cursorField];
  assert.deepStrictEqual(result.index.fields, expected);
  assert.strictEqual(result.index.collection, result.collection);
  assert.strictEqual(result.index.unique, false);
  assert.strictEqual(result.index.auto_create, false);
  cases += 1;

  // Nothing secret is ever emitted.
  const text = JSON.stringify(result);
  assert(!/FRED_API_KEY\s*[:=]\s*\S/.test(text));
  assert(!/DEEPSEEK_API_KEY\s*[:=]\s*\S/.test(text));
  assert.strictEqual(result.secrets, 'GENERATE_AND_KEEP_LOCALLY_NEVER_IN_THIS_OUTPUT');
  cases += 1;

  console.log(JSON.stringify({status: 'PASS_CONSOLE_BOOTSTRAP_RENDER', cases,
    producer_controls: result.producer_controls.length, queue_controls: result.queue_controls.length,
    rollout: result.rollout.id, index: result.index.name, cloud_calls: 0, network_attempts: 0}));
}
if (require.main === module) try { main(); } catch (error) { console.error(error); process.exitCode = 1; }
