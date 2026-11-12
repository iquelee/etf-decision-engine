'use strict';
const assert = require('assert');
const reapply = require('../probes/v3-core-platform/reapply');
const plan = require('../probes/v3-core-platform/plan.json');
const original = require('../release/runtime24-core-platform-probe-execution-20261112.json');
const request = reapply.request(), p = request.params;
assert.deepStrictEqual([request.service, request.action, request.version, request.region], ['tcb', 'CreateFunction', '2018-06-08', 'ap-shanghai']);
assert.strictEqual(p.FunctionName, plan.function_name);assert.strictEqual(p.Runtime, 'Nodejs24.11');
assert.strictEqual(p.Code.CosObjectName, '/' + original.upload.key);assert.strictEqual(p.Code.CosBucketName, original.upload.bucket);
assert.strictEqual(p.CodeSource, 'Cos');assert.strictEqual(p.InstallDependency, 'FALSE');assert.strictEqual(p.AutoCreateClsTopic, 'FALSE');
assert.deepStrictEqual(p.Environment, {Variables: []});assert(!('Force' in p) && !('ZipFile' in p.Code));
const copy = x => JSON.parse(JSON.stringify(x));
const pre = {functions: [{FunctionName: 'fetchRealtimeData'}], totalCount: 1, objectInfo: {ETag: '"df1852b291e7c938824ad83e51541907"'},
  localSha256: original.zip_sha256, localMd5: 'df1852b291e7c938824ad83e51541907', existingLogBinding: {
    FunctionName: 'writerEntryWorker24', Runtime: plan.runtime, Namespace: plan.environment, Status: 'Active', Role: p.Role,
    ClsLogsetId: p.ClsLogsetId, ClsTopicId: p.ClsTopicId}};
assert.strictEqual(reapply.verifyPreflight(pre).upload_required, false);
for (const mutate of [x => {x.functions.push({FunctionName: plan.function_name});x.totalCount++;}, x => x.totalCount++, x => x.objectInfo.ETag = 'changed',
  x => x.localSha256 = 'changed', x => x.localMd5 = 'changed', x => x.existingLogBinding.ClsTopicId = 'new-topic',
  x => x.existingLogBinding.Role = 'new-role', x => x.existingLogBinding.Namespace = 'other']) {
  const changed = copy(pre);mutate(changed);assert.throws(() => reapply.verifyPreflight(changed));
}
reapply.verifyCreateResponse({success: true, data: {RequestId: 'fixture:request', SCFErrorCode: '', SCFErrorMsg: ''}});
for (const response of [{success: false}, {success: true, data: {}}, {success: true, data: {RequestId: 'r', SCFErrorCode: 'Denied'}},
  {success: true, data: {RequestId: 'r', SCFErrorMsg: 'failed'}}, {Response: {RequestId: 'r', Error: {Code: 'Denied'}}}])
  assert.throws(() => reapply.verifyCreateResponse(response));
const readback = {detail: {FunctionName: p.FunctionName, Namespace: p.EnvId, Status: 'Active', Runtime: p.Runtime, Handler: p.Handler,
  Timeout: 10, MemorySize: 256, CodeSize: 3530407, Role: p.Role, ClsLogsetId: p.ClsLogsetId, ClsTopicId: p.ClsTopicId,
  Environment: {Variables: []}}, codeSha256: original.zip_sha256};
assert.strictEqual(reapply.verifyReadback(readback).no_code_update_required, true);
for (const mutate of [x => x.detail.Runtime = 'Nodejs22.21', x => x.detail.MemorySize = 128, x => x.codeSha256 = 'changed',
  x => x.detail.Environment.Variables.push({Key: 'unexpected', Value: 'masked'}), x => x.detail.Role = 'new-role']) {
  const changed = copy(readback);mutate(changed);assert.throws(() => reapply.verifyReadback(changed));
}
assert.strictEqual(original.outcome.new_functions, 0);assert.strictEqual(original.outcome.new_timers, 0);
console.log(JSON.stringify({status: 'PASS_OFFLINE_REAPPLICATION', source_transport: 'TCB_CREATE_FUNCTION', reused_upload: true,
  nested_scf_errors_fail_closed: true, original_stop_preserved: true, cloud_calls: 0}));
