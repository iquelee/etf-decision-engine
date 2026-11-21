'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const {PassThrough} = require('stream'), {spawnSync} = require('child_process');
const bridge = require('../probes/v3-core-budget/tool-bridge'), requests = require('../probes/v3-core-budget/requests'), oneShot = require('../probes/v3-core-budget/one-shot');
const script = path.resolve(__dirname, '../probes/v3-core-budget/tool-bridge.js');
function tty() {const input = new PassThrough(), output = new PassThrough();const modes = [];let text = '';
  input.isTTY = true;input.setRawMode = mode => modes.push(mode);output.on('data', value => {text += value;});
  return {input, output, modes, text: () => text};}
async function main() {
  const closed = spawnSync(process.execPath, [script, '--self-test'], {input: '', encoding: 'utf8'});
  assert.strictEqual(closed.status, 1);assert(closed.stdout.includes('STOPPED_BRIDGE_NO_RETRY'));
  assert(!closed.stdout.includes('INPUT_READY'));
  const secret = 'PUBLIC_SENTINEL_FOR_NON_ECHO_TEST';
  const self = tty(), pending = bridge.selfTest(self.input, self.output);
  assert(self.text().includes('INPUT_READY_NO_NETWORK'));assert.deepStrictEqual(self.modes, [true]);
  self.input.write(JSON.stringify({operation: 'ROUND_TRIP', capability: secret}) + '\n');await pending;
  assert(self.text().includes('INPUT_RECEIVED_NOT_ECHOED'));assert(!self.text().includes(secret));assert.deepStrictEqual(self.modes, [true, false]);
  const ended = tty(), waiting = bridge.selfTest(ended.input, ended.output);ended.input.end();await assert.rejects(waiting);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'core-budget-bridge-'));
  const application = {artifact: {zip_sha256: crypto.createHash('sha256').update('abc').digest('hex'), zip_bytes: 3,
    zip_md5: crypto.createHash('md5').update('abc').digest('hex')}, plan: requests.plan,
    execution_controller_source: 'c'.repeat(40), execution_bridge: {path: 'probes/v3-core-budget/tool-bridge.js',
      sha256: crypto.createHash('sha256').update(fs.readFileSync(script)).digest('hex')}};
  const applicationText = JSON.stringify(application), applicationSha = crypto.createHash('sha256').update(applicationText).digest('hex');
  const write = (name, value) => fs.writeFileSync(path.join(fixture, name), JSON.stringify(value));
  write('APPLICATION.json', application);write('AUTHORIZATION.json', {application_sha256: applicationSha, controller_source: application.execution_controller_source});
  write('EXECUTION_STATE.json', oneShot.ledger(applicationSha));
  write('CODE_SELECTION.json', {cosBucketName: requests.bucket, cosObjectName: 'fnzip-upload/fixture/writerCoreBudgetProbe20261121.zip'});
  fs.writeFileSync(path.join(fixture, requests.plan.function_name + '.zip'), 'abc');
  let puts = 0;const io = tty();
  const run = bridge.execute({out: fixture, step: 'code_upload', input: io.input, output: io.output,
    put: async ({capability, bytes}) => {puts++;assert.strictEqual(capability.uploadUrl, secret);assert.strictEqual(bytes.toString(), 'abc');
      return {http_status: 200, etag: application.artifact.zip_md5};}});
  await new Promise(resolve => setImmediate(resolve));
  assert(io.text().includes('SUBMIT'));assert.strictEqual(JSON.parse(fs.readFileSync(path.join(fixture, 'EXECUTION_STATE.json'))).steps.code_upload.status, 'INTENT');
  io.input.write(JSON.stringify({step: 'code_upload', uploadUrl: secret, uploadHeaders: {'x-fixture': secret}}) + '\n');await run;
  assert.strictEqual(puts, 1);assert(!io.text().includes(secret));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(fixture, 'EXECUTION_STATE.json'))).steps.code_upload.status, 'SUCCEEDED');
  for (const file of fs.readdirSync(fixture)) assert(!fs.readFileSync(path.join(fixture, file), 'utf8').includes(secret), 'capability never persisted');
  const repeat = tty();await assert.rejects(bridge.execute({out: fixture, step: 'code_upload', input: repeat.input, output: repeat.output,
    put: async () => {puts++;}}));assert.strictEqual(puts, 1);
  const eofDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-budget-eof-'));
  for (const name of ['APPLICATION.json', 'AUTHORIZATION.json', 'CODE_SELECTION.json']) fs.copyFileSync(path.join(fixture, name), path.join(eofDir, name));
  write('EXECUTION_STATE.json', oneShot.ledger(applicationSha));fs.copyFileSync(path.join(fixture, 'EXECUTION_STATE.json'), path.join(eofDir, 'EXECUTION_STATE.json'));
  const eof = tty(), stopped = bridge.execute({out: eofDir, step: 'code_upload', input: eof.input, output: eof.output, put: async () => {puts++;}});
  await new Promise(resolve => setImmediate(resolve));
  assert(eof.text().includes('SUBMIT'));eof.input.end();await assert.rejects(stopped);
  const state = JSON.parse(fs.readFileSync(path.join(eofDir, 'EXECUTION_STATE.json')));
  assert.strictEqual(state.phase, 'STOPPED');assert.strictEqual(state.steps.code_upload.attempts, 1);assert.strictEqual(puts, 1);
  const denied = spawnSync(process.execPath, [script, '--out', eofDir, '--step', 'code_upload'], {input: '', encoding: 'utf8'});
  assert.strictEqual(denied.status, 1);assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(eofDir, 'EXECUTION_STATE.json'))), state);
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-budget-old-app-'));
  const legacyApp = {...application};delete legacyApp.execution_controller_source;delete legacyApp.execution_bridge;
  const legacyText = JSON.stringify(legacyApp), legacySha = crypto.createHash('sha256').update(legacyText).digest('hex');
  fs.writeFileSync(path.join(legacyDir, 'APPLICATION.json'), legacyText);
  fs.writeFileSync(path.join(legacyDir, 'AUTHORIZATION.json'), JSON.stringify({application_sha256: legacySha}));
  const legacyState = oneShot.ledger(legacySha);fs.writeFileSync(path.join(legacyDir, 'EXECUTION_STATE.json'), JSON.stringify(legacyState));
  const legacyIo = tty();await assert.rejects(bridge.execute({out: legacyDir, step: 'code_upload', input: legacyIo.input, output: legacyIo.output,
    put: async () => {puts++;}}));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(legacyDir, 'EXECUTION_STATE.json'))), legacyState);assert.strictEqual(puts, 1);
  const reapplication = require('../probes/v3-core-budget/reapplication');
  const prior = require('../release/v3-core-long-child-application-20261121.json');
  assert.strictEqual(reapplication.originalSha, prior.application_sha256);assert.strictEqual(reapplication.zipSha, prior.artifact.zip_sha256);
  assert.throws(() => reapplication.make({originalText: '{}'}));
  console.log(JSON.stringify({status: 'PASS_TOOL_BRIDGE_LOCAL_ONLY', non_tty_rejected_before_intent: true,
    raw_tty_no_echo: true, eof_stops_no_upload: true, exact_once_mock_put: true, capabilities_persisted: false,
    retry_or_old_intent_resume: false, old_application_cannot_authorize_new_bridge: true, cloud_calls: 0, network_attempts: 0}));
}
if (require.main === module) main().catch(error => {console.error(error);process.exitCode = 1;});
