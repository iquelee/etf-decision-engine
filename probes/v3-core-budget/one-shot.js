'use strict';
// Injected one-shot control ledger. No credentials, filesystem or cloud client.
const assert = require('assert'), crypto = require('crypto');
const {canonical} = require('../../release/writer-admission-cloudbase');
const requests = require('./requests');
const steps = Object.freeze(['code_upload', 'create_parent', 'create_worker', 'async_parent', 'async_worker', 'schedule_parent', 'schedule_worker', 'create_timer']);
const sha = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function ledger(applicationSha, application) {
  assert(hex(applicationSha));
  const continuation = application?.execution_mode === 'EXISTING_PARENT_CONTINUATION' ? require('./continuation') : null;
  if (continuation) continuation.validate(application);
  return {application_sha256: applicationSha, phase: 'READY',
    ...(continuation ? {continuation_anchor_sha256: sha(application.continuation)} : {}),
    steps: Object.fromEntries([...(continuation ? continuation.steps : steps), 'emergency_close'].map(step => [step, {status: 'PENDING', attempts: 0}]))};
}
function validatePayload(step, payload, {receipt, code, prepared}) {
  if (step === 'code_upload') {
    assert.deepStrictEqual(payload, {bucket: requests.bucket, key: code.cosObjectName, zip_sha256: receipt.zip_sha256});requests.createRequest(code);
  } else if (['create_parent', 'create_worker'].includes(step)) assert.deepStrictEqual(payload, requests.createRequest(code, step.split('_')[1]));
  else if (['async_parent', 'async_worker'].includes(step)) assert.deepStrictEqual(payload, requests.asyncRequest(step.split('_')[1]));
  else if (step === 'emergency_close') assert.deepStrictEqual(payload, requests.closeRequest());
  else {assert.deepStrictEqual(prepared, requests.prepare(Date.parse(prepared.prepared_at)));
    assert.deepStrictEqual(payload, step.startsWith('schedule_') ? prepared.configure_schedule[step.split('_')[1]] : prepared.create_timer);}
}
async function run({state, step, approvedApplicationSha, applicationText, payload, inputs, persist, submit, verify, nowMs}) {
  assert(hex(approvedApplicationSha) && approvedApplicationSha === state.application_sha256, 'exact new approval required');
  assert(typeof applicationText === 'string' && crypto.createHash('sha256').update(applicationText).digest('hex') === approvedApplicationSha);
  const application = JSON.parse(applicationText);
  let ordered = steps;
  if (application.execution_mode === 'EXISTING_PARENT_CONTINUATION') {
    const continuation = require('./continuation');continuation.validate(application);ordered = continuation.steps;
    assert.strictEqual(state.continuation_anchor_sha256, sha(application.continuation));
    assert.deepStrictEqual(inputs.code, application.continuation.code_selection);
  }
  assert.deepStrictEqual(application.artifact, inputs.receipt, 'approved ZIP/build identity required');
  assert.deepStrictEqual(application.plan, requests.plan, 'approved scope and timing policy required');
  assert([...ordered, 'emergency_close'].includes(step) && state.steps[step].attempts === 0 && state.steps[step].status === 'PENDING');
  if (step === 'emergency_close') assert(state.steps.create_timer.attempts === 1, 'only the newly attempted timer may be closed');
  else {
    assert(state.phase === 'READY');
    const index = ordered.indexOf(step);assert(ordered.slice(0, index).every(name => state.steps[name].status === 'SUCCEEDED'));
    if (step === 'create_timer') requests.assertLead(inputs.prepared, nowMs);
  }
  validatePayload(step, payload, inputs);
  if (step.startsWith('schedule_') || step === 'create_timer') {
    if (step === 'schedule_parent') {assert(!state.prepared_sha256);state.prepared_sha256 = sha(inputs.prepared);}
    else assert.strictEqual(state.prepared_sha256, sha(inputs.prepared), 'one prepared schedule only; no rescheduling');
  }
  assert([persist, submit, verify].every(fn => typeof fn === 'function'));
  const sealed = JSON.parse(JSON.stringify(payload));
  const row = state.steps[step];row.status = 'INTENT';row.attempts = 1;row.payload_sha256 = sha(sealed);
  try {await persist(JSON.parse(JSON.stringify(state)));} catch (_) {
    state.phase = 'STOPPED';throw Error('INTENT_PERSIST_FAILED_NO_SUBMISSION');
  }
  try {
    const response = await submit(sealed);await verify(response);
    row.status = 'SUCCEEDED';
    state.phase = step === 'emergency_close' ? 'STOPPED_EMERGENCY_CLOSED' : step === 'create_timer' ? 'WAITING_EVIDENCE' : 'READY';
  } catch (_) {row.status = 'FAILED_OR_UNKNOWN';state.phase = 'STOPPED';}
  try {await persist(JSON.parse(JSON.stringify(state)));} catch (_) {
    state.phase = 'STOPPED';throw Error('RESULT_PERSIST_FAILED_NO_FURTHER_MUTATIONS');
  }
  assert(row.status === 'SUCCEEDED', 'STOPPED_NO_RETRY_OR_CHANNEL_FALLBACK');
}
module.exports = {steps, ledger, validatePayload, run};
