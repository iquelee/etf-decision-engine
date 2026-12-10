'use strict';
// Immutable drain record. One per (target, next epoch), so replaying the same
// drain cannot create a second audit entry.
const assert = require('assert'), crypto = require('crypto');
const plan = require('./writer-dispatch-plan');
const {canonical} = require('./writer-admission-cloudbase');
const environment = plan.environment;
const fields = Object.freeze(['schema', 'environment', 'scope', 'target', 'previous_epoch', 'next_epoch', 'control_revision',
  'census_size', 'census_reference', 'evidence_reference', 'operator_reference', 'decided_at']);
const text = x => typeof x === 'string' && /^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(x);
const instant = x => typeof x === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x) &&
  new Date(x).toISOString().replace('.000Z', 'Z') === x.replace('.000Z', 'Z');
const id = (target, nextEpoch) => 'drain:' + crypto.createHash('sha256').update(canonical([environment, target, nextEpoch])).digest('hex');
function validate(value, binding) {
  assert(binding && binding.environment === environment, 'production environment required');
  assert.deepStrictEqual(Object.keys(value).sort(), [...fields].sort(), 'drain field whitelist');
  assert.strictEqual(value.schema, 1);
  assert.strictEqual(value.environment, environment);
  assert(Object.hasOwn(plan.routes, value.target), 'declared dispatch target required');
  assert.strictEqual(binding.scope, 'production/' + value.target, 'drain must bind its own target scope');
  assert.strictEqual(value.scope, binding.scope);
  assert(Number.isSafeInteger(value.previous_epoch) && value.previous_epoch >= 0);
  assert.strictEqual(value.next_epoch, value.previous_epoch + 1, 'an activation advances exactly one epoch');
  assert(Number.isSafeInteger(value.control_revision) && value.control_revision >= 0);
  assert(Number.isSafeInteger(value.census_size) && value.census_size >= 0 && value.census_size <= 64);
  assert(text(value.census_reference) && text(value.evidence_reference));
  assert(text(value.operator_reference) && value.operator_reference === 'admin:console');
  assert(instant(value.decided_at), 'exact decision instant required');
  assert(Buffer.byteLength(canonical(value)) <= 2048, 'bounded drain record');
  return value;
}
function record({binding, previous_epoch, control_revision, census_size, census_reference, evidence_reference,
  operator_reference, decided_at}) {
  return validate({schema: 1, environment, scope: binding.scope, target: binding.scope.replace(/^production\//, ''),
    previous_epoch, next_epoch: previous_epoch + 1, control_revision, census_size, census_reference,
    evidence_reference, operator_reference, decided_at}, binding);
}
function encode(value, binding) {
  validate(value, binding);
  return {schema: 1, kind: 'drain', environment, target: value.target, payload_json: canonical(value)};
}
function decode(row, target, nextEpoch, binding) {
  if (row === null) return null;
  assert(row && typeof row.payload_json === 'string');
  const value = JSON.parse(row.payload_json);
  assert.deepStrictEqual(row, {_id: id(target, nextEpoch), ...encode(value, binding)}, 'corrupt or replaced drain record');
  assert.strictEqual(value.next_epoch, nextEpoch);
  return value;
}
module.exports = {environment, fields, id, text, instant, validate, record, encode, decode};
