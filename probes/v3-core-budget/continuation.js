'use strict';
// Offline continuation contract. Never resets a stopped ledger or submits a call.
const assert = require('assert'), crypto = require('crypto');
const requests = require('./requests');
const priorSha = '752ec53ba34c5f3ae1bb5befd1c92d3e4d578d964f5da5882cf2896ad99d4057';
const zipSha = '6ae6099096a6d35760b31a88c6044dbf8d0a820a45200340f79dde4bbc43f5cb';
const parentId = 'lam-jd0r2nc1';
const code = Object.freeze({cosBucketName: requests.bucket, cosBucketRegion: requests.plan.region,
  cosObjectName: 'fnzip-upload/1795264551-0b5511b44c274209/writerCoreBudgetProbe20261121.zip'});
const steps = Object.freeze(['create_worker', 'async_parent', 'async_worker', 'schedule_parent', 'schedule_worker', 'create_timer']);
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const controllerPaths = Object.freeze(['probes/v3-core-budget/continuation.js', 'probes/v3-core-budget/one-shot.js',
  'probes/v3-core-budget/requests.js', 'probes/v3-core-budget/tool-bridge.js', 'release/entry-proof-schedule.js']);
function validate(application) {
  assert(application.execution_mode === 'EXISTING_PARENT_CONTINUATION');
  assert(application.artifact.zip_sha256 === zipSha);
  assert.deepStrictEqual(application.plan, requests.plan);
  assert.deepStrictEqual(application.ordered_mutations, steps);
  const c = application.continuation;
  assert(c && c.prior_application_sha256 === priorSha && c.existing_parent_function_id === parentId &&
    c.existing_parent_code_sha256 === zipSha && c.prior_ledger_resumable === false);
  assert([c.stopped_receipt_sha256, c.parent_readback_sha256, c.prior_ledger_sha256].every(hex));
  assert.deepStrictEqual(c.code_selection, code);
  assert(application.request_templates && !application.request_templates.upload_url && !application.request_templates.create_parent);
  assert(application.production_recovery_authorized === false && application.manual_probe_invocations === 0);
  assert.deepStrictEqual(Object.keys(application.execution_controller_files_sha256).sort(), [...controllerPaths].sort());
  assert(Object.values(application.execution_controller_files_sha256).every(hex));
  return c;
}
function verifyCurrent({application, parentProofText, currentProof, nowMs}) {
  const c = validate(application);assert.strictEqual(digest(parentProofText), c.parent_readback_sha256);
  const prior = JSON.parse(parentProofText), observed = Date.parse(currentProof.observed_at);
  assert(Number.isSafeInteger(nowMs) && Number.isSafeInteger(observed) && nowMs >= observed && nowMs - observed <= 300000,
    'fresh read-only census required before worker creation');
  const sort = rows => [...rows].sort((a, b) => a.FunctionName.localeCompare(b.FunctionName));
  assert(currentProof.totalCount === 32 && currentProof.functions.length === 32);
  assert.deepStrictEqual(sort(currentProof.functions), sort(prior.functions));
  assert.deepStrictEqual(currentProof.parent, prior.parent);
  assert(currentProof.code_sha256 === zipSha && currentProof.parent.FunctionId === parentId);
  requests.verifyReadback({detail: currentProof.parent, zipSha256: currentProof.code_sha256, receipt: application.artifact});
  return {status: 'PASS_EXISTING_PARENT_CONTINUATION_PREFLIGHT', worker_absent: true, existing_parent_verified: true};
}
function make({priorText, stoppedText, stateText, readbackText, controllerSource, controllerHashes, ttyReport}) {
  assert.strictEqual(digest(priorText), priorSha);
  const prior = JSON.parse(priorText), stopped = JSON.parse(stoppedText), state = JSON.parse(stateText), readback = JSON.parse(readbackText);
  assert(stopped.application_sha256 === priorSha && stopped.status === 'STOPPED_AFTER_PARENT_CREATE_RESPONSE_SCHEMA_MISMATCH');
  assert(stopped.cos_put_successes === 1 && stopped.cos_put_submissions === 1 && stopped.functions_created === 1 &&
    stopped.timers_created === 0 && stopped.cloud_mutations_submitted === 2 && stopped.cloud_function_invocations_submitted === 0 &&
    stopped.old_state_resumable === false && stopped.old31_metadata_unchanged === true);
  assert(state.application_sha256 === priorSha && state.phase === 'STOPPED' && state.steps.code_upload.status === 'SUCCEEDED' &&
    state.steps.code_upload.attempts === 1 && state.steps.create_parent.status === 'FAILED_OR_UNKNOWN' && state.steps.create_parent.attempts === 1);
  for (const step of [...steps, 'emergency_close']) assert(state.steps[step].status === 'PENDING' && state.steps[step].attempts === 0);
  assert(readback.parent.FunctionId === parentId && readback.code_sha256 === zipSha && readback.old31_metadata_unchanged === true &&
    readback.totalCount === 32 && readback.functions.length === 32 && readback.baseline_functions.length === 31 &&
    !readback.functions.some(f => f.FunctionName === requests.plan.worker_name));
  const sort = rows => [...rows].sort((a, b) => a.FunctionName.localeCompare(b.FunctionName));
  assert.deepStrictEqual(sort(readback.functions.filter(f => f.FunctionName !== requests.plan.function_name)), sort(readback.baseline_functions));
  assert.deepStrictEqual(readback.code_selection, code);
  requests.verifyReadback({detail: readback.parent, zipSha256: readback.code_sha256, receipt: prior.artifact});
  requests.verifyCreateResponse(stopped.create_response);
  assert(/^[a-f0-9]{40}$/.test(controllerSource) && controllerSource !== prior.execution_controller_source);
  assert(ttyReport.completed === true && ttyReport.sentinel_echoed === false && ttyReport.cloud_calls === 0 &&
    ttyReport.transport === 'ACTUAL_EXEC_COMMAND_TTY' && ttyReport.bridge_sha256 === controllerHashes['probes/v3-core-budget/tool-bridge.js']);
  const templates = {...prior.request_templates};delete templates.upload_url;delete templates.create_parent;
  templates.create_worker = requests.createRequest(code, 'worker');
  const result = {...prior, status: 'SEALED_EXISTING_PARENT_CONTINUATION_NOT_AUTHORIZED',
    execution_mode: 'EXISTING_PARENT_CONTINUATION', execution_controller_source: controllerSource,
    execution_controller_files_sha256: controllerHashes,
    controller_sources_sha256: controllerHashes,
    execution_bridge: {...prior.execution_bridge, sha256: controllerHashes['probes/v3-core-budget/tool-bridge.js']},
    continuation: {prior_application_sha256: priorSha, stopped_receipt_sha256: digest(stoppedText),
      parent_readback_sha256: digest(readbackText), prior_ledger_sha256: digest(stateText),
      existing_parent_function_id: parentId, existing_parent_code_sha256: zipSha, code_selection: code, prior_ledger_resumable: false},
    request_templates: templates, ordered_mutations: [...steps], tty_qualification: ttyReport,
    readonly_preflight: {report_sha256: digest(readbackText), total_functions: 32, existing_parent_verified: true,
      worker_absent: true, recheck_before_first_mutation: true, secret_values_revealed: false},
    new_permission: 'NEW six-step ledger only; reuse the verified existing parent and uploaded ZIP; zero upload-URL lookup/PUT/parent create/code update',
    dynamic_values: {...prior.dynamic_values, cos_object: 'fixed existing object; no upload or replacement',
      public_environment: 'one CORE_BUDGET_SCHEDULED_FOR value on the campaign parent and new worker'},
    prohibited: [...prior.prohibited.filter(x => x !== 'existing probe changes'), 'unrelated existing probe changes',
      'upload-URL lookup', 'code upload', 'parent creation', 'reset either stopped ledger'],
    approval_granted: false, cloud_mutations: 0, cloud_invocations: 0};
  delete result.supersedes_for_execution_only;delete result.fresh_preflight_sha256;
  delete result.execution_bridge.reapplication_contract_sha256;
  validate(result);return result;
}
module.exports = {make, validate, verifyCurrent, steps, code, priorSha, zipSha, parentId, controllerPaths};
