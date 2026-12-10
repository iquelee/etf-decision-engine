'use strict';
// Pure application assembly. This never grants approval or submits a request.
const assert = require('assert');
const requests = require('./requests'), {steps} = require('./one-shot');
function make({artifact, localSdkReport, localSdkReportSha256, preflight, preflightSha256, controllerHashes, stageA}) {
  const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
  assert(artifact.status === 'OFFLINE_NOT_AUTHORIZED' && artifact.function_name === requests.plan.function_name && artifact.worker_name === requests.plan.worker_name);
  assert(/^[a-f0-9]{40}$/.test(artifact.source_commit) && artifact.protocol_source === requests.plan.protocol_source && hex(artifact.zip_sha256));
  assert(localSdkReport.status === 'PASS_ACTUAL_SDK_MEMORY_TRANSPORT' && localSdkReport.timing === 'LOCAL_WALL_CLOCK');
  assert(localSdkReport.source_commit === artifact.source_commit && localSdkReport.cloud_calls === 0 && localSdkReport.network_attempts === 0);
  assert(localSdkReport.parent_elapsed_ms >= 73900 && localSdkReport.child_wait_ms >= 18900 && localSdkReport.actual_sdk_timeout_ms > 19000);
  assert(hex(localSdkReportSha256) && hex(preflightSha256));
  assert(preflight.status === 'PASS_READONLY_PREFLIGHT' && preflight.function_absent === true);
  assert(stageA.passed === 136 && stageA.total === 136);
  const required = ['application.js', 'one-shot.js', 'requests.js', 'prepare.js'].map(f => 'probes/v3-core-budget/' + f);
  assert.deepStrictEqual(Object.keys(controllerHashes).sort(), [...required, 'release/entry-proof-schedule.js'].sort());
  assert(Object.values(controllerHashes).every(hex));
  const placeholder = {cosBucketName: requests.bucket, cosObjectName: 'fnzip-upload/RETURNED_ONCE/writerCoreBudgetProbe20261121.zip'};
  return {schema: 1, status: 'SEALED_APPLICATION_NOT_AUTHORIZED', scope: requests.plan.scope, source_commit: artifact.source_commit,
    artifact, plan: requests.plan, controller_sources_sha256: controllerHashes,
    local_qualification: {report_sha256: localSdkReportSha256, timing: 'LOCAL_WALL_CLOCK_MEMORY_TRANSPORT', stage_a: stageA, native_platform_timing: 'NOT_PROVEN'},
    readonly_preflight: {report_sha256: preflightSha256, ...preflight, recheck_before_first_mutation: true},
    request_templates: {upload_url: {action: 'getFunctionUploadUrl', functionName: requests.plan.function_name},
      create_parent: requests.createRequest(placeholder, 'parent'), create_worker: requests.createRequest(placeholder, 'worker'),
      async_parent: {service: 'scf', action: 'UpdateFunctionEventInvokeConfig', version: '2018-04-16', region: requests.plan.region, params: requests.asyncRequest('parent')},
      async_worker: {service: 'scf', action: 'UpdateFunctionEventInvokeConfig', version: '2018-04-16', region: requests.plan.region, params: requests.asyncRequest('worker')},
      emergency_close: requests.closeRequest()},
    dynamic_values: {cos_object: 'only the fnzip-upload key returned by one upload-URL lookup, with the exact approved ZIP bytes',
      schedule: 'one prepare after both functions/async readbacks pass; existing oneOff algorithm 180..under240 seconds; minimum60 seconds at timer creation',
      public_environment: 'one CORE_BUDGET_SCHEDULED_FOR value on each NEW function; preserve all production values without reading them'},
    ordered_mutations: steps, default_retries: 0, resource_432_retries: 'MAY_CONTINUE_UNTIL_TTL600_NOT_A_HARD_INVOCATION_CAP',
    nominal_invocations: 2, native_sources: {parent: 'TRIGGER_TIMER', worker: 'TCB_API'}, manual_probe_invocations: 0,
    read_only_observation: 'all pages for BOTH new functions through scheduled+900 seconds; stop on extra IDs, nonterminal executions or non200/0',
    emergency_policy: 'at most one CLOSE for the new attempted timer; CLOSE does not cancel queued/running work; continue read-only observation',
    prohibited: ['production deployment/call/write/unlock', 'Gen1/Gen2 changes', 'existing probe changes', 'IAM/CLS provisioning',
      'code update', 'resource overwrite', 'resubmit', 'alternate service/channel', 'reschedule', 'delete/cleanup', 'production signing key reads'],
    approval_required_by: 'release/runtime24-v3-core-scope.json: SEPARATE_EXACT_SOURCE_SHA_APPROVAL_STILL_REQUIRED',
    approval_granted: false, cloud_mutations: 0, cloud_invocations: 0, production_recovery_authorized: false};
}
module.exports = {make};
