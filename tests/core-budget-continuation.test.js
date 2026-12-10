'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const {PassThrough} = require('stream');
const contract = require('../probes/v3-core-budget/continuation'), requests = require('../probes/v3-core-budget/requests');
const oneShot = require('../probes/v3-core-budget/one-shot'), bridge = require('../probes/v3-core-budget/tool-bridge');
const stopped = require('../release/v3-core-long-child-parent-stopped-20261121.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const controllerHashes = Object.fromEntries(contract.controllerPaths.map(p => [p, hash(fs.readFileSync(path.join(__dirname, '..', p)))]));
function application() {
  return {execution_mode: 'EXISTING_PARENT_CONTINUATION', execution_controller_source: 'f'.repeat(40), plan: requests.plan,
    artifact: {zip_sha256: contract.zipSha, zip_bytes: 3543769}, ordered_mutations: [...contract.steps], request_templates: {create_worker: requests.createRequest(contract.code, 'worker')},
    manual_probe_invocations: 0, production_recovery_authorized: false,
    execution_controller_files_sha256: controllerHashes,
    execution_bridge: {path: 'probes/v3-core-budget/tool-bridge.js', sha256: controllerHashes['probes/v3-core-budget/tool-bridge.js']},
    continuation: {prior_application_sha256: contract.priorSha, stopped_receipt_sha256: 'a'.repeat(64),
      parent_readback_sha256: 'b'.repeat(64), prior_ledger_sha256: 'c'.repeat(64), existing_parent_function_id: contract.parentId,
      existing_parent_code_sha256: contract.zipSha, code_selection: contract.code, prior_ledger_resumable: false}};
}
function tty() {
  const input = new PassThrough(), output = new PassThrough();let text = '';
  input.isTTY = true;input.setRawMode = () => {};output.on('data', chunk => {text += chunk;});
  return {input, output, text: () => text};
}
async function main() {
  const app = application();
  contract.validate(app);requests.verifyCreateResponse(stopped.create_response);
  const parent = {FunctionName: requests.plan.function_name, FunctionId: contract.parentId, Namespace: requests.plan.environment,
    Status: 'Active', Runtime: requests.plan.runtime, Timeout: 120, MemorySize: 256, Handler: 'index.main', InitTimeout: 65,
    Role: requests.role, ClsLogsetId: requests.logset, ClsTopicId: requests.topic, CodeSize: 3543769, Environment: {Variables: null}, Triggers: []};
  const proof = {observed_at: new Date().toISOString(), parent, code_sha256: contract.zipSha, totalCount: 32,
    functions: [parent, ...Array.from({length: 31}, (_, i) => ({FunctionName: 'fixture:existing:' + i}))]};
  const proofText = JSON.stringify(proof);app.continuation.parent_readback_sha256 = hash(proofText);
  const appText = JSON.stringify(app), appSha = hash(appText);
  contract.verifyCurrent({application: app, parentProofText: proofText, currentProof: proof, nowMs: Date.parse(proof.observed_at)});
  for (const change of [p => {p.code_sha256 = 'd'.repeat(64);}, p => {p.parent.FunctionId = 'wrong';},
    p => {p.functions[1].ModTime = 'changed';}, p => {p.observed_at = '2000-01-01T00:00:00Z';}]) {
    const invalid = JSON.parse(proofText);change(invalid);
    assert.throws(() => contract.verifyCurrent({application: app, parentProofText: proofText, currentProof: invalid, nowMs: Date.now()}));
  }
  requests.verifyReadback({detail: parent, zipSha256: contract.zipSha, receipt: {zip_sha256: contract.zipSha, zip_bytes: 3543769}});
  for (const variables of [undefined, {}, [{Key: 'unexpected', Value: 'public'}]]) assert.throws(() =>
    requests.verifyReadback({detail: {...parent, Environment: {Variables: variables}}, zipSha256: contract.zipSha,
      receipt: {zip_sha256: contract.zipSha, zip_bytes: 3543769}}));
  const prepared = requests.prepare(Date.parse('2026-11-21T12:00:01Z'));
  const inputs = {code: contract.code, receipt: app.artifact, prepared};
  const payloads = {create_worker: requests.createRequest(contract.code, 'worker'), async_parent: requests.asyncRequest('parent'),
    async_worker: requests.asyncRequest('worker'), schedule_parent: prepared.configure_schedule.parent,
    schedule_worker: prepared.configure_schedule.worker, create_timer: prepared.create_timer, emergency_close: requests.closeRequest()};
  let submissions = 0;
  const run = (state, step, overrides = {}) => oneShot.run({state, step, applicationText: appText, approvedApplicationSha: appSha,
    payload: payloads[step], inputs, nowMs: Date.parse(prepared.prepared_at), persist: async () => {},
    submit: async () => {submissions++;return step === 'create_worker' ? stopped.create_response : {verified: true};},
    verify: value => step === 'create_worker' ? requests.verifyCreateResponse(value) : assert.strictEqual(value.verified, true), ...overrides});
  const state = oneShot.ledger(appSha, app);
  assert.deepStrictEqual(Object.keys(state.steps), [...contract.steps, 'emergency_close']);
  for (const step of ['code_upload', 'create_parent', 'async_parent']) await assert.rejects(run(state, step));
  assert.strictEqual(submissions, 0);
  for (const step of contract.steps) await run(state, step);
  assert.strictEqual(submissions, 6);assert.strictEqual(state.phase, 'WAITING_EVIDENCE');
  await assert.rejects(run(state, 'create_worker'));await run(state, 'emergency_close');await assert.rejects(run(state, 'emergency_close'));
  const failed = oneShot.ledger(appSha, app);
  await assert.rejects(run(failed, 'create_worker', {submit: async () => {throw Error('unknown');}}));
  assert.strictEqual(failed.phase, 'STOPPED');await assert.rejects(run(failed, 'create_worker'));await assert.rejects(run(failed, 'async_parent'));
  const anchor = oneShot.ledger(appSha, app);anchor.continuation_anchor_sha256 = 'd'.repeat(64);
  await assert.rejects(run(anchor, 'create_worker'));assert.strictEqual(anchor.steps.create_worker.attempts, 0);
  const wrongObject = {...inputs, code: {...contract.code, cosObjectName: contract.code.cosObjectName.replace('1795264551', 'DIFFERENT')}};
  await assert.rejects(run(oneShot.ledger(appSha, app), 'create_worker', {inputs: wrongObject}));
  for (const change of [a => {a.continuation.prior_ledger_resumable = true;}, a => {a.continuation.existing_parent_function_id = 'wrong';},
    a => {a.ordered_mutations.unshift('create_parent');}, a => {a.request_templates.upload_url = {};},
    a => {delete a.execution_controller_files_sha256['probes/v3-core-budget/requests.js'];}]) {
    const invalid = JSON.parse(appText);change(invalid);assert.throws(() => oneShot.ledger(appSha, invalid));
  }
  // Replay ALL six host bridge steps using the actual native CreateFunction
  // response shape. No upload path, SDK, network or credentials are involved.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-continuation-'));
  const write = (name, value) => fs.writeFileSync(path.join(out, name), JSON.stringify(value));
  write('APPLICATION.json', app);write('AUTHORIZATION.json', {application_sha256: appSha, controller_source: app.execution_controller_source});
  write('EXECUTION_STATE.json', oneShot.ledger(appSha, app));write('CODE_SELECTION.json', contract.code);
  fs.writeFileSync(path.join(out, 'PARENT_VERIFIED.json'), proofText);write('CONTINUATION_PREFLIGHT.json', proof);
  // Host bridge uses the real wall clock for minimum timer lead. One prepared
  // time is created for the whole in-memory submission replay, with no replan.
  write('PREPARED.json', requests.prepare(Date.now()));
  let puts = 0;
  for (const step of contract.steps) {
    const io = tty(), pending = bridge.execute({out, step, input: io.input, output: io.output, put: async () => {puts++;throw Error('forbidden');}});
    await new Promise(resolve => setImmediate(resolve));assert(io.text().includes('SUBMIT'));
    const response = step === 'create_worker' ? stopped.create_response : {verified: true};
    io.input.write(JSON.stringify({step, response}) + '\r');await pending;
    assert(io.text().includes('SUCCEEDED'));assert(fs.existsSync(path.join(out, step + '-RESULT.json')));
  }
  assert.strictEqual(puts, 0);assert.strictEqual(JSON.parse(fs.readFileSync(path.join(out, 'EXECUTION_STATE.json'))).phase, 'WAITING_EVIDENCE');
  for (const step of ['code_upload', 'create_parent']) {
    const io = tty();await assert.rejects(bridge.execute({out, step, input: io.input, output: io.output}));assert(!io.text().includes('SUBMIT'));
  }
  assert.throws(() => contract.make({priorText: '{}'}));
  console.log(JSON.stringify({status: 'PASS_SIX_STEP_CONTINUATION_LOCAL_ONLY', actual_native_response_replayed: true,
    host_bridge_six_steps: true, uploads: puts, cloud_calls: 0, stopped_ledgers_resumed: false, forbidden_parent_recreate: true}));
}
if (require.main === module) main().catch(error => {console.error(error);process.exitCode = 1;});
