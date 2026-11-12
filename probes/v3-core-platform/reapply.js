'use strict';
// OFFLINE reapplication only. No credentials, network, executor or retry.
// Original STOPPED ledger stays immutable; this requires a NEW exact approval.
const assert = require('assert');
const plan = require('./plan.json');
const original = require('../../release/runtime24-core-platform-probe-execution-20261112.json');
const bucket = '7472-tradingview-etf-d0fa42yy57cbc11b';
const object = 'fnzip-upload/1794453175-55c671a765e3a99a/writerCorePlatformProbe20261112.zip';
const logset = 'f106faa0-4078-463e-87d5-716620dafffa';
const topic = '11f034ac-fcc5-4358-9165-a9c4d7ae7d0d';
const role = 'TCB_QcsRole';
const zipSha = 'c8890a73682116556fa28a63dbf9c1d5f67ffa0c067302bc47ed32dd004cc017';
const zipMd5 = 'df1852b291e7c938824ad83e51541907';
function request() {
  assert.strictEqual(original.status, 'STOPPED_AFTER_CREATE_TOOL_REJECTION');
  assert(original.function_absent && original.approval_consumed_for_original_attempt && original.cloud_function_invocations === 0);
  assert(original.upload.bucket === bucket && original.upload.key === object && original.upload.zip_sha256 === zipSha);
  return {service: 'tcb', action: 'CreateFunction', version: '2018-06-08', region: plan.region,
    params: {EnvId: plan.environment, FunctionName: plan.function_name, Runtime: plan.runtime,
      Type: 'Event', Handler: 'index.main', Timeout: 10, MemorySize: 256, InstallDependency: 'FALSE',
      CodeSource: 'Cos', Code: {CosBucketName: bucket, CosObjectName: '/' + object},
      Environment: {Variables: []}, Role: role, ClsLogsetId: logset, ClsTopicId: topic,
      AutoCreateClsTopic: 'FALSE', AutoDeployClsTopicIndex: 'FALSE', AsyncRunEnable: 'FALSE'}};
}
function verifyPreflight({functions, totalCount, objectInfo, localSha256, localMd5, existingLogBinding}) {
  assert(Array.isArray(functions) && Number.isSafeInteger(totalCount) && functions.length === totalCount,
    'complete inventory required');
  assert(!functions.some(f => f.FunctionName === plan.function_name), 'name must remain absent; do not overwrite');
  assert(localSha256 === zipSha && localMd5 === zipMd5, 'approved ZIP changed');
  assert(objectInfo && objectInfo.ETag && objectInfo.ETag.replace(/^"|"$/g, '') === zipMd5, 'existing object ETag differs; do not reupload');
  assert(existingLogBinding && existingLogBinding.FunctionName === 'writerEntryWorker24' && existingLogBinding.Runtime === plan.runtime &&
    existingLogBinding.Namespace === plan.environment && existingLogBinding.Status === 'Active' &&
    existingLogBinding.Role === role && existingLogBinding.ClsLogsetId === logset && existingLogBinding.ClsTopicId === topic,
  'pre-existing role/log binding changed; no implicit resource provisioning');
  return {status: 'PASS_READONLY_REAPPLICATION_PREFLIGHT', upload_required: false, original_execution_resumable: false};
}
function verifyCreateResponse(response) {
  assert(response && response.success !== false && !response.error, 'create failed; no retry');
  const d = response.Response || response.data?.Response || response.data;
  assert(d && typeof (d.RequestId || d.requestId) === 'string' && (d.RequestId || d.requestId).length,
    'missing API request ID; stop for read-only reconciliation');
  assert(!d.Error && !d.error && (!d.SCFErrorCode) && (!d.SCFErrorMsg), 'nested SCF failure is not success');
}
function verifyReadback({detail, codeSha256}) {
  const p = request().params;
  assert(detail && detail.FunctionName === p.FunctionName && detail.Namespace === p.EnvId && detail.Status === 'Active');
  assert(detail.Runtime === p.Runtime && detail.Handler === p.Handler && detail.Timeout === p.Timeout &&
    detail.MemorySize === p.MemorySize && detail.CodeSize === 3530407 && codeSha256 === zipSha, 'new function identity differs');
  assert(detail.Role === role && detail.ClsLogsetId === logset && detail.ClsTopicId === topic, 'new function role/log binding differs');
  assert(Array.isArray(detail.Environment?.Variables) && detail.Environment.Variables.length === 0, 'unexpected environment names; never reveal values');
  return {status: 'PASS_NEW_FUNCTION_READBACK', no_code_update_required: true};
}
module.exports = {request, verifyPreflight, verifyCreateResponse, verifyReadback};
