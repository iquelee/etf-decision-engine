'use strict';
// Host-only adapter for the approved one-shot contract. Never shipped in the
// probe ZIP. Capabilities arrive through a raw, non-echoing TTY and stay in RAM.
const assert = require('assert'), fs = require('fs'), path = require('path'), crypto = require('crypto'), https = require('https');
const requests = require('./requests'), oneShot = require('./one-shot');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function channel(input, output) {
  assert(input.isTTY === true && typeof input.setRawMode === 'function', 'LIVE_NON_ECHOING_TTY_REQUIRED_BEFORE_INTENT');
  input.setRawMode(true);input.resume();
  let buffer = '', pending = null, waiter = null, failure = null, received = 0;
  const reject = () => {failure = Error('INPUT_ENDED_OR_INVALID');if (waiter) {waiter.reject(failure);waiter = null;}};
  const data = chunk => {
    buffer += chunk.toString('utf8');if (Buffer.byteLength(buffer) > 65536) {reject();return;}
    const index = buffer.search(/[\r\n]/);if (index < 0) return;
    const line = buffer.slice(0, index);buffer = buffer.slice(index).replace(/^[\r\n]+/, '');
    if (++received !== 1 || buffer.trim()) {reject();return;}
    try {const value = JSON.parse(line);if (waiter) {waiter.resolve(value);waiter = null;} else pending = value;} catch (_) {reject();}
  };
  input.on('data', data);input.on('end', reject);input.on('close', reject);input.on('error', reject);
  return {
    send(value) {output.write(JSON.stringify(value) + '\n');},
    receive() {if (failure) return Promise.reject(failure);if (pending) {const value = pending;pending = null;return Promise.resolve(value);}
      assert(!waiter);return new Promise((resolve, reject) => {waiter = {resolve, reject};});},
    check() {if (failure) throw failure;},
    close() {input.removeListener('data', data);input.removeListener('end', reject);input.removeListener('close', reject);input.removeListener('error', reject);
      input.pause();try {input.setRawMode(false);} catch (_) {}}
  };
}
function upload({capability, selection, bytes, receipt}) {
  const url = new URL(capability.uploadUrl);
  assert(url.protocol === 'https:' && url.hostname.startsWith(requests.bucket + '-') && url.hostname.endsWith('.cos.ap-shanghai.myqcloud.com'));
  assert.strictEqual(decodeURIComponent(url.pathname).replace(/^\//, ''), selection.cosObjectName);
  assert.strictEqual(digest(bytes), receipt.zip_sha256);assert.strictEqual(bytes.length, receipt.zip_bytes);
  const supplied = capability.uploadHeaders || {};
  assert(supplied && typeof supplied === 'object' && !Array.isArray(supplied));
  const headers = {...supplied, 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length)};
  return new Promise((resolve, reject) => {
    const request = https.request(url, {method: 'PUT', headers}, response => {
      response.resume();response.on('end', () => resolve({http_status: response.statusCode,
        etag: String(response.headers.etag || '').replace(/"/g, '').toLowerCase()}));
    });
    request.setTimeout(60000, () => request.destroy(Error('UPLOAD_TIMEOUT')));
    request.on('error', () => reject(Error('UPLOAD_FAILED_OR_UNKNOWN')));request.end(bytes);
  });
}
function payloadFor(step, inputs) {
  if (step === 'code_upload') return {bucket: requests.bucket, key: inputs.code.cosObjectName, zip_sha256: inputs.receipt.zip_sha256};
  if (['create_parent', 'create_worker'].includes(step)) return requests.createRequest(inputs.code, step.split('_')[1]);
  if (step.startsWith('async_')) return requests.asyncRequest(step.split('_')[1]);
  if (step.startsWith('schedule_')) return inputs.prepared.configure_schedule[step.split('_')[1]];
  return step === 'create_timer' ? inputs.prepared.create_timer : requests.closeRequest();
}
async function execute({out, step, input = process.stdin, output = process.stdout, put = upload}) {
  const io = channel(input, output); // Fail before reading any state or creating INTENT.
  try {
    out = fs.realpathSync(out);
    const read = name => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8').replace(/^\uFEFF/, ''));
    const applicationText = fs.readFileSync(path.join(out, 'APPLICATION.json'), 'utf8'), application = JSON.parse(applicationText);
    const authorization = read('AUTHORIZATION.json');assert.strictEqual(authorization.application_sha256, digest(applicationText));
    assert(/^[a-f0-9]{40}$/.test(application.execution_controller_source));
    assert.strictEqual(authorization.controller_source, application.execution_controller_source);
    assert(application.execution_bridge && application.execution_bridge.path === 'probes/v3-core-budget/tool-bridge.js');
    assert.strictEqual(application.execution_bridge.sha256, digest(fs.readFileSync(__filename)), 'new bridge must be bound by the approved new application');
    if (application.execution_mode === 'EXISTING_PARENT_CONTINUATION') {
      const continuation = require('./continuation');continuation.validate(application);
      const root = path.resolve(__dirname, '../..');
      for (const name of continuation.controllerPaths) assert.strictEqual(
        digest(fs.readFileSync(path.join(root, name))), application.execution_controller_files_sha256[name], 'approved controller bytes required');
      if (step === 'create_worker') continuation.verifyCurrent({application,
        parentProofText: fs.readFileSync(path.join(out, 'PARENT_VERIFIED.json'), 'utf8'),
        currentProof: read('CONTINUATION_PREFLIGHT.json'), nowMs: Date.now()});
    }
    const state = read('EXECUTION_STATE.json'), selection = read('CODE_SELECTION.json');
    const inputs = {receipt: application.artifact, code: selection,
      prepared: fs.existsSync(path.join(out, 'PREPARED.json')) ? read('PREPARED.json') : null};
    const payload = payloadFor(step, inputs), resultPath = path.join(out, step + '-RESULT.json'), requestPath = path.join(out, step + '-REQUEST.json');
    assert(!fs.existsSync(resultPath) && !fs.existsSync(requestPath));
    const persist = value => {
      const temporary = path.join(out, 'EXECUTION_STATE.tmp'), destination = path.join(out, 'EXECUTION_STATE.json');
      assert(path.dirname(temporary) === out && path.dirname(destination) === out);
      fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');fs.renameSync(temporary, destination);
    };
    await oneShot.run({state, step, approvedApplicationSha: authorization.application_sha256, applicationText,
      payload, inputs, nowMs: Date.now(), persist, submit: async sealed => {
        // Public approved request goes to a file; ConPTY may wrap console lines.
        // Upload URL/headers are never part of this request or any output file.
        fs.writeFileSync(requestPath, JSON.stringify(sealed, null, 2) + '\n', {flag: 'wx'});
        io.send({phase: 'SUBMIT', step});
        const message = await io.receive();assert.strictEqual(message.step, step);io.check();
        if (step !== 'code_upload') {assert(message.response);return message.response;}
        const bytes = fs.readFileSync(path.join(out, application.plan.function_name + '.zip'));
        return put({capability: message, selection, bytes, receipt: application.artifact});
      }, verify: value => {
        io.check();
        if (step === 'code_upload') assert(value.http_status === 200 && value.etag === application.artifact.zip_md5);
        else if (['create_parent', 'create_worker'].includes(step)) requests.verifyCreateResponse(value);
        else assert(value && value.verified === true);
        fs.writeFileSync(resultPath, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
      }});
    io.send({protocol: 'budget-tool-bridge-v1', phase: 'SUCCEEDED', step});
  } finally {io.close();}
}
async function selfTest(input = process.stdin, output = process.stdout) {
  const io = channel(input, output);
  try {io.send({protocol: 'budget-tool-bridge-v1', phase: 'INPUT_READY_NO_NETWORK'});
    const message = await io.receive();assert.strictEqual(message.operation, 'ROUND_TRIP');
    io.send({protocol: 'budget-tool-bridge-v1', phase: 'INPUT_RECEIVED_NOT_ECHOED', fields: Object.keys(message).length});
  } finally {io.close();}
}
module.exports = {channel, upload, payloadFor, execute, selfTest};
if (require.main === module) {
  const args = process.argv.slice(2);
  Promise.resolve().then(() => args[0] === '--self-test' ? selfTest() :
    (assert(args.length === 4 && args[0] === '--out' && args[2] === '--step'), execute({out: args[1], step: args[3]})))
    .catch(() => {process.stdout.write('STOPPED_BRIDGE_NO_RETRY\n');process.exitCode = 1;});
}
