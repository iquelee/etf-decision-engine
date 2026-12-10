'use strict';
// Offline-only control-plane payloads, bounded one-shot ledger executor, and
// post-TTL paginated CLS log/causal evaluation for writerCoreCausalProbe20261113.
// No SDK credentials, secret reads, or cloud/network operations.
const assert = require('assert');
const {isDeepStrictEqual} = require('util');
const causalPlan = require('./causal-plan.json');
const {oneOff} = require('../../release/entry-proof-schedule');
const {verifyReadback: verifyAsyncReadback} = require('../../release/entry-proof-async-config');
const requests = require('./requests');
const parseLogs = require('./parse-provider-logs');
const causalEvidence = require('./causal-evidence');

const region = 'ap-shanghai';
const payloadSourceCommit = 'd2132c4c4dce3b3e63aac47ebb9a454132338781';
const zipSha256 = '83e0a00ca42c55bdbb2f5a2f3f3252b87bda852aad2d8c862cdeacfce0e7dfea';
const zipMd5 = 'cf516d64de7e6bda628a8a65c2abfac3';
const zipBytes = 3531944;
const mapSha256 = 'fc58fc1e9ef7e9810f63b2ed6b2493380ffffbd3056418d19dd380cc3cdbc1b1';
const filesCount = 1712;
const unchangedDependencyFiles = 1703;
const bucket = '7472-tradingview-etf-d0fa42yy57cbc11b';
const role = 'TCB_QcsRole';
const logset = 'f106faa0-4078-463e-87d5-716620dafffa';
const topic = '11f034ac-fcc5-4358-9165-a9c4d7ae7d0d';
const stoppedLedgers = Object.freeze({
  eff3bf6_sha256: '967955d366e36b69d0b7b8f7e6fe5bae55c7dc1527250f1ed14f68b03096fbf8',
  reapplication_95aea86_sha256: '9901ae10c36c94a12e519aa568a990903bd928819c9608185485f0089b614593'
});
const postTimerDelayMs = 5000;
const maxPostTimerDelayMs = 15000;
const minimumLeadSeconds = 60;
const ttlSeconds = 600;
const timeoutSeconds = 10;
const memoryMb = 256;

const orderedSteps = Object.freeze([
  'code_upload',
  'create_function',
  'async_config',
  'schedule_config',
  'sdk_before',
  'create_timer',
  'sdk_after',
  'emergency_close'
]);

const LOG_LINE_PREFIX = 'V3_CORE_CAUSAL_QUAL_V1 ';

function verifyStoppedLedgers({eff3bf6Sha256, reapplication95aea86Sha256}) {
  assert.strictEqual(eff3bf6Sha256, stoppedLedgers.eff3bf6_sha256, 'historical eff3bf6 STOPPED ledger changed');
  assert.strictEqual(reapplication95aea86Sha256, stoppedLedgers.reapplication_95aea86_sha256, 'historical 95aea86 STOPPED ledger changed');
  return {status: 'PASS_STOPPED_LEDGERS_PRESERVED', ...stoppedLedgers};
}

function verifyPreflight({functions, totalCount, localSha256, localMd5, localBytes, localMapSha256, existingLogBinding}) {
  assert(Array.isArray(functions) && Number.isSafeInteger(totalCount) && functions.length === totalCount && totalCount >= 23,
    'complete inventory (>=23 functions) required');
  assert(!functions.some(f => f && f.FunctionName === causalPlan.function_name),
    'target causal probe function already exists; do not overwrite');
  assert(functions.some(f => f && f.FunctionName === 'writerCorePlatformProbe20261112'),
    'previous isolated probe must remain preserved');
  assert.strictEqual(localSha256, zipSha256, 'causal probe ZIP sha256 mismatch');
  assert.strictEqual(localMd5, zipMd5, 'causal probe ZIP md5 mismatch');
  assert.strictEqual(localBytes, zipBytes, 'causal probe ZIP byte size mismatch');
  assert.strictEqual(localMapSha256, mapSha256, 'causal probe candidate map sha256 mismatch');
  assert(existingLogBinding && existingLogBinding.FunctionName === 'writerEntryWorker24' &&
    existingLogBinding.Runtime === causalPlan.runtime &&
    existingLogBinding.Namespace === causalPlan.environment &&
    existingLogBinding.Status === 'Active' &&
    existingLogBinding.Role === role &&
    existingLogBinding.ClsLogsetId === logset &&
    existingLogBinding.ClsTopicId === topic,
    'pre-existing role/log binding changed; no implicit resource provisioning');
  return {status: 'PASS_CAUSAL_PREFLIGHT', function_absent: true, zip_sha256: zipSha256, map_sha256: mapSha256};
}

function uploadUrlRequest() {
  return {action: 'getFunctionUploadUrl', functionName: causalPlan.function_name};
}

function createRequest({cosBucketName, cosObjectName}) {
  assert.strictEqual(cosBucketName, bucket, 'exact environment COS bucket required');
  assert(typeof cosObjectName === 'string' &&
    /^fnzip-upload\/[A-Za-z0-9_.\/-]+\/writerCoreCausalProbe20261113\.zip$/.test(cosObjectName) &&
    !cosObjectName.includes('..'),
    'fresh causal probe upload object key required');
  return {
    service: 'tcb',
    action: 'CreateFunction',
    version: '2018-06-08',
    region,
    params: {
      EnvId: causalPlan.environment,
      FunctionName: causalPlan.function_name,
      Runtime: causalPlan.runtime,
      Type: 'Event',
      Handler: 'index.main',
      Timeout: timeoutSeconds,
      MemorySize: memoryMb,
      InstallDependency: 'FALSE',
      CodeSource: 'Cos',
      Code: {CosBucketName: bucket, CosObjectName: '/' + cosObjectName},
      Environment: {Variables: []},
      Role: role,
      ClsLogsetId: logset,
      ClsTopicId: topic,
      AutoCreateClsTopic: 'FALSE',
      AutoDeployClsTopicIndex: 'FALSE',
      AsyncRunEnable: 'FALSE'
    }
  };
}

function verifyCreateResponse(response) {
  assert(response && response.success !== false && !response.error, 'create failed; no retry');
  const d = response.Response || (response.data && response.data.Response) || response.data;
  assert(d && typeof (d.RequestId || d.requestId) === 'string' && (d.RequestId || d.requestId).length,
    'missing API request ID; stop for read-only reconciliation');
  assert(!d.Error && !d.error && !d.SCFErrorCode && !d.SCFErrorMsg, 'nested SCF failure is not success');
  return d.RequestId || d.requestId;
}

function verifyReadback({detail, codeSha256, triggers = []}) {
  assert(detail && detail.FunctionName === causalPlan.function_name &&
    detail.Namespace === causalPlan.environment && detail.Status === 'Active', 'new function not active');
  assert.strictEqual(detail.Runtime, causalPlan.runtime);
  assert.strictEqual(detail.Handler, 'index.main');
  assert.strictEqual(detail.Timeout, timeoutSeconds);
  assert.strictEqual(detail.MemorySize, memoryMb);
  assert.strictEqual(detail.CodeSize, zipBytes);
  assert.strictEqual(codeSha256, zipSha256);
  assert.strictEqual(detail.Role, role);
  assert.strictEqual(detail.ClsLogsetId, logset);
  assert.strictEqual(detail.ClsTopicId, topic);
  assert(detail.Environment && Array.isArray(detail.Environment.Variables) && detail.Environment.Variables.length === 0,
    'unexpected environment variables on new probe');
  assert(Array.isArray(triggers) && triggers.length === 0, 'new probe must start with zero triggers');
  return {status: 'PASS_CAUSAL_FUNCTION_READBACK', runtime: detail.Runtime, code_sha256: codeSha256};
}

function asyncRequest() {
  return {
    FunctionName: causalPlan.function_name,
    Namespace: causalPlan.environment,
    AsyncTriggerConfig: {MsgTTL: ttlSeconds, RetryConfig: [{RetryNum: 0}]}
  };
}

function verifyAsync(response) {
  const expected = verifyAsyncReadback('worker', response);
  assert.strictEqual(expected.ttl_seconds, ttlSeconds);
  assert.strictEqual(expected.default_retry_num, 0);
  return expected;
}

function prepare(nowMs) {
  const schedule = oneOff(nowMs);
  const scheduledMs = Date.parse(schedule.scheduled_for);
  const event = {Type: 'Timer', TriggerName: causalPlan.timer_name, Time: schedule.scheduled_for, Message: ''};
  return {
    prepared_at: new Date(nowMs).toISOString(),
    schedule,
    event,
    post_delay_ms: postTimerDelayMs,
    post_submit_at: new Date(scheduledMs + postTimerDelayMs).toISOString(),
    post_deadline_at: new Date(scheduledMs + maxPostTimerDelayMs).toISOString(),
    ttl_observe_after: new Date(scheduledMs + ttlSeconds * 1000).toISOString(),
    configure_schedule: {
      action: 'updateFunctionConfig',
      functionName: causalPlan.function_name,
      envVariables: {[causalPlan.schedule_env_name]: schedule.scheduled_for}
    },
    create_timer: {
      action: 'createFunctionTrigger',
      functionName: causalPlan.function_name,
      triggers: [{name: causalPlan.timer_name, type: 'timer', config: schedule.cron}]
    },
    sdk_before: {action: 'invokeFunction', functionName: causalPlan.function_name, params: event},
    sdk_after: {action: 'invokeFunction', functionName: causalPlan.function_name, params: event}
  };
}

function assertLead(prepared, nowMs) {
  assert(prepared && typeof prepared === 'object');
  assert.deepStrictEqual(prepared, prepare(Date.parse(prepared.prepared_at)), 'prepared request changed');
  assert(Number.isSafeInteger(nowMs) && nowMs >= Date.parse(prepared.prepared_at), 'invalid clock vs prepared_at');
  assert(Date.parse(prepared.schedule.scheduled_for) - nowMs >= minimumLeadSeconds * 1000,
    'too late; stop without rescheduling');
}

function assertPostWindow(prepared, nowMs) {
  assert(prepared && typeof prepared === 'object');
  assert.deepStrictEqual(prepared, prepare(Date.parse(prepared.prepared_at)), 'prepared request changed');
  assert(Number.isSafeInteger(nowMs), 'valid clock required');
  const start = Date.parse(prepared.post_submit_at);
  const end = Date.parse(prepared.post_deadline_at);
  assert(nowMs >= start && nowMs <= end, 'outside fixed post-timer submission window');
}

function closeRequest() {
  return {
    FunctionName: causalPlan.function_name,
    Namespace: causalPlan.environment,
    TriggerName: causalPlan.timer_name,
    Type: 'timer',
    Enable: 'CLOSE'
  };
}

function assertCausalShape(row) {
  assert(row && row.causal && typeof row.causal === 'object' && !Array.isArray(row.causal), 'missing causal payload');
  assert.deepStrictEqual(Object.keys(row.causal).sort(), ['ambiguous', 'timer_request_id']);
  assert.strictEqual(typeof row.causal.ambiguous, 'boolean');
  assert(row.causal.timer_request_id === null ||
    (typeof row.causal.timer_request_id === 'string' && row.causal.timer_request_id.length > 0),
    'invalid causal timer_request_id');
}

function verifyCausalObservation(row, kind, prepared) {
  requests.verifyObservation(row, kind, prepared);
  assertCausalShape(row);
  assert.strictEqual(row.causal.ambiguous, false, 'ambiguous timer marker observed');
  if (kind === 'before') {
    assert.strictEqual(row.causal.timer_request_id, null, 'pre-timer causal marker must be null');
  } else if (kind === 'native') {
    assert.strictEqual(row.causal.timer_request_id, row.observation.request_id, 'native causal marker must equal timer request_id');
  } else {
    assert(typeof row.causal.timer_request_id === 'string' && row.causal.timer_request_id.length > 0,
      'post-timer causal marker must record timer request_id');
  }
}

function createLedger({applicationSha256, nowMs}) {
  assert(typeof applicationSha256 === 'string' && /^[a-f0-9]{64}$/.test(applicationSha256), 'bound application sha256 required');
  assert(Number.isSafeInteger(nowMs) && nowMs > 0);
  return {
    schema: 1,
    phase: 'READY',
    application_sha256: applicationSha256,
    payload_source_commit: payloadSourceCommit,
    zip_sha256: zipSha256,
    map_sha256: mapSha256,
    function_name: causalPlan.function_name,
    timer_name: causalPlan.timer_name,
    created_at: new Date(nowMs).toISOString(),
    stop_reason: null,
    steps: {}
  };
}

async function executeStep({ledger, step, nowMs, persist, submit, validate}) {
  assert(ledger && typeof ledger === 'object' && ledger.steps && typeof ledger.steps === 'object' && !Array.isArray(ledger.steps),
    'valid persistent ledger required');
  assert(orderedSteps.includes(step), 'undeclared step: ' + step);
  assert(Number.isSafeInteger(nowMs) && nowMs > 0, 'valid timestamp required');
  assert.strictEqual(typeof persist, 'function', 'persistent ledger writer required');
  assert.strictEqual(typeof submit, 'function', 'single-submission function required');
  assert(validate === undefined || typeof validate === 'function', 'optional validator must be function');
  assert(!Object.prototype.hasOwnProperty.call(ledger.steps, step), 'step already consumed; no retry or resubmit: ' + step);

  if (step === 'emergency_close') {
    assert(['READY', 'RUNNING', 'STOPPED_ON_FAILURE'].includes(ledger.phase), 'ledger phase does not permit emergency_close');
    assert(Boolean(ledger.steps.create_timer), 'emergency_close allowed only if this new timer was attempted');
  } else {
    assert(['READY', 'RUNNING'].includes(ledger.phase), 'ledger is stopped; cannot execute step: ' + step);
    const failedPrior = Object.values(ledger.steps).some(entry => entry && entry.status !== 'SUCCEEDED');
    assert(!failedPrior, 'prior step did not succeed; ledger halted');
    ledger.phase = 'RUNNING';
  }

  // Consume local quota BEFORE any cloud submission; failed persist aborts before submit.
  ledger.steps[step] = {
    status: 'CONSUMED_BEFORE_SUBMIT',
    consumed_at: new Date(nowMs).toISOString()
  };
  await persist(ledger);

  let response;
  try {
    response = await submit();
    if (validate) await validate(response);
  } catch (error) {
    ledger.steps[step].status = 'FAILED_OR_UNKNOWN';
    ledger.steps[step].error = error && error.message ? String(error.message).slice(0, 200) : 'UNKNOWN_ERROR';
    ledger.phase = 'STOPPED_ON_FAILURE';
    ledger.stop_reason = step + ':FAILED_OR_UNKNOWN';
    await persist(ledger);
    throw error;
  }

  ledger.steps[step].status = 'SUCCEEDED';
  ledger.steps[step].completed_at = new Date(nowMs).toISOString();
  await persist(ledger);
  return response;
}

function collectAndEvaluate({pages, prepared, beforeResult, afterResult, observedAtMs}) {
  assert(prepared && typeof prepared === 'object');
  assert.deepStrictEqual(prepared, prepare(Date.parse(prepared.prepared_at)), 'prepared metadata tampered');
  assert(Number.isSafeInteger(observedAtMs) && observedAtMs >= Date.parse(prepared.ttl_observe_after),
    'must observe full TTL600 window after scheduled trigger before evaluating');
  requests.verifyObservation(beforeResult, 'before', prepared);
  requests.verifyObservation(afterResult, 'after', prepared);
  assertCausalShape(beforeResult);
  assertCausalShape(afterResult);
  assert(beforeResult.observation.request_id !== afterResult.observation.request_id,
    'before and after request IDs must differ');

  assert(Array.isArray(pages) && pages.length > 0, 'non-empty CLS query pages required');
  const allLogs = [];
  let prevOffset = -1;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    assert(page && page.success === true, 'CLS page query must succeed');
    assert.strictEqual(page.functionName, causalPlan.function_name, 'CLS query function mismatch');
    assert.strictEqual(page.environment, causalPlan.environment, 'CLS query environment mismatch');
    assert(typeof page.queryRequestId === 'string' && page.queryRequestId.length > 0, 'queryRequestId required');
    assert(Number.isSafeInteger(page.windowStartMs) && page.windowStartMs <= Date.parse(prepared.prepared_at),
      'CLS query window must start at or before preparation');
    assert(Number.isSafeInteger(page.windowEndMs) && page.windowEndMs >= Date.parse(prepared.ttl_observe_after),
      'CLS query window must cover full TTL600 horizon');
    assert(Number.isSafeInteger(page.offset) && page.offset > prevOffset, 'strictly increasing pagination offset required');
    prevOffset = page.offset;
    assert(page.data && Array.isArray(page.data.logs) && page.data.count === page.data.logs.length,
      'CLS page data.count must match logs length');
    if (i < pages.length - 1) assert.strictEqual(page.data.hasMore, true, 'non-final page must indicate hasMore=true');
    else assert.strictEqual(page.data.hasMore, false, 'final page must indicate hasMore=false');
    allLogs.push(...page.data.logs);
  }

  const extracted = [];
  for (const row of allLogs) {
    if (row && typeof row.log === 'string' && row.log.startsWith(LOG_LINE_PREFIX)) {
      const payload = JSON.parse(row.log.slice(LOG_LINE_PREFIX.length));
      assert(payload && payload.observation && payload.observation.request_id === row.requestId,
        'logged observation request_id must match provider row.requestId');
      extracted.push(payload);
    }
  }
  assert.strictEqual(extracted.length, 3, 'expected exactly 3 logged causal observations across window');

  const beforeId = beforeResult.observation.request_id;
  const afterId = afterResult.observation.request_id;
  const loggedBefore = extracted.filter(x => x.observation.request_id === beforeId);
  const loggedAfter = extracted.filter(x => x.observation.request_id === afterId);
  const loggedNative = extracted.filter(x => x.observation.request_id !== beforeId && x.observation.request_id !== afterId);
  assert.strictEqual(loggedBefore.length, 1, 'missing or duplicate before observation in logs');
  assert.strictEqual(loggedAfter.length, 1, 'missing or duplicate after observation in logs');
  assert.strictEqual(loggedNative.length, 1, 'missing or duplicate native timer observation in logs');

  assert.deepStrictEqual(loggedBefore[0], beforeResult, 'logged before observation differs from SDK response');
  assert.deepStrictEqual(loggedAfter[0], afterResult, 'logged after observation differs from SDK response');
  const native = loggedNative[0];
  requests.verifyObservation(native, 'native', prepared);
  assertCausalShape(native);

  const ids = [beforeId, native.observation.request_id, afterId];
  const provider = parseLogs.parse({success: true, data: {count: allLogs.length, hasMore: false, logs: allLogs}}, ids);
  const evaluated = causalEvidence.evaluate({before: beforeResult, native, after: afterResult, prepared, provider});

  return {
    status: evaluated.status === 'CAUSAL_MODEL_CANDIDATE_ONLY'
      ? 'PASS_ISOLATED_CAUSAL_PROVENANCE_QUALIFIED'
      : 'NOT_QUALIFIED',
    causal_model: evaluated.status,
    provider_complete_past_ttl: true,
    request_ids: ids,
    total_log_rows: allLogs.length,
    production_entry_qualified: false,
    runtime_update_supported: false
  };
}

module.exports = {
  causalPlan,
  region,
  payloadSourceCommit,
  zipSha256,
  zipMd5,
  zipBytes,
  mapSha256,
  filesCount,
  unchangedDependencyFiles,
  bucket,
  role,
  logset,
  topic,
  stoppedLedgers,
  postTimerDelayMs,
  maxPostTimerDelayMs,
  minimumLeadSeconds,
  ttlSeconds,
  orderedSteps,
  verifyStoppedLedgers,
  verifyPreflight,
  uploadUrlRequest,
  createRequest,
  verifyCreateResponse,
  verifyReadback,
  asyncRequest,
  verifyAsync,
  prepare,
  assertLead,
  assertPostWindow,
  closeRequest,
  verifyCausalObservation,
  createLedger,
  executeStep,
  collectAndEvaluate
};
