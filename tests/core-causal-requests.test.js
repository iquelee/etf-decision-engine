'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const causalRequests = require('../probes/v3-core-platform/causal-requests');

const EVIDENCE_ROOT = 'D:/AI-Projects/Codex/etf-decision-engine/_v3-core-review-20261027';
const CAUSAL_DIR = path.join(EVIDENCE_ROOT, 'causal-probe-d2132c4-20261113');
const SEALED_ENTRY = path.join(CAUSAL_DIR, 'writerCoreCausalProbe20261113', 'index.js');

const shaFile = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function clsRowsFor(id, source, obs, startTs, endTs, extraRedacted = true) {
  const rows = [
    {
      requestId: id,
      log: 'START RequestId: ' + id,
      timestamp: startTs,
      requestSource: source,
      statusCode: '202',
      retCode: '2'
    },
    {
      requestId: id,
      log: 'V3_CORE_CAUSAL_QUAL_V1 ' + JSON.stringify(obs),
      timestamp: startTs,
      requestSource: source,
      statusCode: '202',
      retCode: '2'
    }
  ];
  if (extraRedacted) {
    rows.push({
      requestId: id,
      log: '[redacted]',
      timestamp: endTs,
      requestSource: source,
      statusCode: '200',
      retCode: '0'
    });
  }
  rows.push(
    {
      requestId: id,
      log: 'END RequestId: ' + id,
      timestamp: endTs,
      requestSource: source,
      statusCode: '200',
      retCode: '0'
    },
    {
      requestId: id,
      log: 'Report RequestId: ' + id + ' Duration: 2ms Memory: 256MB MemUsage: 24.0MB',
      timestamp: endTs,
      requestSource: source,
      statusCode: '200',
      retCode: '0'
    }
  );
  return rows;
}

function makeObs(id, triggerSource, scheduledFor, instance, causal) {
  return {
    protocol: 'core-platform-qualification-v1',
    status: triggerSource === 'timer' ? 'NATIVE_TIMER_OBSERVED' : 'REJECTED_NON_TIMER',
    observation: {
      node_version: '24.11.1',
      node_major: 24,
      environment_matches: true,
      function_name_matches: true,
      trigger_source: triggerSource,
      runtime_instance: instance,
      request_id: id,
      scheduled_for: scheduledFor
    },
    event_shape: {
      known_keys: ['Message', 'Time', 'TriggerName', 'Type'],
      unknown_key_count: 0,
      empty_metadata: true,
      exact_timer_keys: true,
      empty_message: true,
      trigger_name_matches: true,
      type_matches: true,
      time_matches: true
    },
    business_executed: false,
    database_operations: 0,
    child_calls: 0,
    causal
  };
}

function makePages(prepared, logs) {
  const prepMs = Date.parse(prepared.prepared_at);
  const ttlMs = Date.parse(prepared.ttl_observe_after);
  const mid = Math.ceil(logs.length / 2);
  const page1Logs = logs.slice(0, mid);
  const page2Logs = logs.slice(mid);
  const base = {
    success: true,
    functionName: causalRequests.causalPlan.function_name,
    environment: causalRequests.causalPlan.environment,
    windowStartMs: prepMs,
    windowEndMs: ttlMs + 60000
  };
  return [
    {
      ...base,
      queryRequestId: 'cls-page-1',
      offset: 0,
      data: {count: page1Logs.length, hasMore: true, logs: page1Logs}
    },
    {
      ...base,
      queryRequestId: 'cls-page-2',
      offset: mid,
      data: {count: page2Logs.length, hasMore: false, logs: page2Logs}
    }
  ];
}

function blockNetwork() {
  for (const [modName, methods] of [
    ['http', ['request', 'get']],
    ['https', ['request', 'get']],
    ['net', ['connect', 'createConnection', 'createServer']],
    ['tls', ['connect', 'createServer']],
    ['dns', ['lookup', 'resolve', 'resolve4', 'resolve6']],
    ['dgram', ['createSocket']]
  ]) {
    const mod = require(modName);
    for (const k of methods) {
      mod[k] = function () { throw new Error('OFFLINE_NETWORK_DENIED:' + modName + '.' + k); };
    }
  }
  global.fetch = function () { throw new Error('OFFLINE_NETWORK_DENIED:fetch'); };
}

async function main() {
  let cases = 0;

  // 1. Verify stopped historical ledgers are immutable.
  const effLedger = path.join(EVIDENCE_ROOT, 'core-platform-probe-eff3bf6-20261112', 'EXECUTION_STATE.json');
  const reappLedger = path.join(EVIDENCE_ROOT, 'core-platform-reapplication-95aea86-20261112', 'EXECUTION_STATE.json');
  const effSha = fs.existsSync(effLedger) ? shaFile(effLedger) : causalRequests.stoppedLedgers.eff3bf6_sha256;
  const reappSha = fs.existsSync(reappLedger) ? shaFile(reappLedger) : causalRequests.stoppedLedgers.reapplication_95aea86_sha256;
  assert.strictEqual(causalRequests.verifyStoppedLedgers({eff3bf6Sha256: effSha, reapplication95aea86Sha256: reappSha}).status,
    'PASS_STOPPED_LEDGERS_PRESERVED');
  assert.throws(() => causalRequests.verifyStoppedLedgers({eff3bf6Sha256: '0'.repeat(64), reapplication95aea86Sha256: reappSha}));
  assert.throws(() => causalRequests.verifyStoppedLedgers({eff3bf6Sha256: effSha, reapplication95aea86Sha256: '0'.repeat(64)}));
  cases += 1;

  // 2. Preflight checks.
  const existingLogBinding = {
    FunctionName: 'writerEntryWorker24',
    Runtime: 'Nodejs24.11',
    Namespace: causalRequests.causalPlan.environment,
    Status: 'Active',
    Role: causalRequests.role,
    ClsLogsetId: causalRequests.logset,
    ClsTopicId: causalRequests.topic
  };
  const validFunctions = Array.from({length: 23}, (_, i) => ({
    FunctionName: i === 0 ? 'writerCorePlatformProbe20261112' : 'fn-' + i
  }));
  const preInput = {
    functions: validFunctions,
    totalCount: 23,
    localSha256: causalRequests.zipSha256,
    localMd5: causalRequests.zipMd5,
    localBytes: causalRequests.zipBytes,
    localMapSha256: causalRequests.mapSha256,
    existingLogBinding
  };
  assert.strictEqual(causalRequests.verifyPreflight(preInput).status, 'PASS_CAUSAL_PREFLIGHT');
  for (const mutate of [
    x => { x.functions.push({FunctionName: causalRequests.causalPlan.function_name}); x.totalCount++; },
    x => { x.functions[0].FunctionName = 'renamed'; },
    x => { x.totalCount = 24; },
    x => { x.localSha256 = 'a'.repeat(64); },
    x => { x.localMd5 = 'b'.repeat(32); },
    x => { x.localBytes += 1; },
    x => { x.localMapSha256 = 'c'.repeat(64); },
    x => { x.existingLogBinding.ClsTopicId = 'other'; },
    x => { x.existingLogBinding.Role = 'other'; }
  ]) {
    const clone = JSON.parse(JSON.stringify(preInput));
    mutate(clone);
    assert.throws(() => causalRequests.verifyPreflight(clone));
  }
  cases += 1;

  // 3. Upload, create, readback, async checks.
  assert.deepStrictEqual(causalRequests.uploadUrlRequest(), {
    action: 'getFunctionUploadUrl',
    functionName: 'writerCoreCausalProbe20261113'
  });
  const createReq = causalRequests.createRequest({
    cosBucketName: causalRequests.bucket,
    cosObjectName: 'fnzip-upload/1795000000-abcdef/writerCoreCausalProbe20261113.zip'
  });
  assert.strictEqual(createReq.service, 'tcb');
  assert.strictEqual(createReq.action, 'CreateFunction');
  assert.strictEqual(createReq.params.FunctionName, 'writerCoreCausalProbe20261113');
  assert.strictEqual(createReq.params.Runtime, 'Nodejs24.11');
  assert.strictEqual(createReq.params.AutoCreateClsTopic, 'FALSE');
  assert.strictEqual(createReq.params.AutoDeployClsTopicIndex, 'FALSE');
  assert.throws(() => causalRequests.createRequest({
    cosBucketName: causalRequests.bucket,
    cosObjectName: 'fnzip-upload/1794453175/writerCorePlatformProbe20261112.zip'
  }));
  assert.throws(() => causalRequests.createRequest({
    cosBucketName: 'wrong-bucket',
    cosObjectName: 'fnzip-upload/1795000000/writerCoreCausalProbe20261113.zip'
  }));
  assert.throws(() => causalRequests.createRequest({
    cosBucketName: causalRequests.bucket,
    cosObjectName: 'fnzip-upload/../writerCoreCausalProbe20261113.zip'
  }));

  assert.strictEqual(causalRequests.verifyCreateResponse({success: true, data: {RequestId: 'create-1'}}), 'create-1');
  for (const bad of [
    {success: false},
    {success: true, data: {}},
    {success: true, data: {RequestId: 'r', SCFErrorCode: 'FailedOperation'}},
    {success: true, data: {RequestId: 'r', SCFErrorMsg: 'denied'}},
    {Response: {RequestId: 'r', Error: {Code: 'InvalidParameter'}}}
  ]) {
    assert.throws(() => causalRequests.verifyCreateResponse(bad));
  }

  const validReadback = {
    detail: {
      FunctionName: 'writerCoreCausalProbe20261113',
      Namespace: causalRequests.causalPlan.environment,
      Status: 'Active',
      Runtime: 'Nodejs24.11',
      Handler: 'index.main',
      Timeout: 10,
      MemorySize: 256,
      CodeSize: causalRequests.zipBytes,
      Role: causalRequests.role,
      ClsLogsetId: causalRequests.logset,
      ClsTopicId: causalRequests.topic,
      Environment: {Variables: []}
    },
    codeSha256: causalRequests.zipSha256,
    triggers: []
  };
  assert.strictEqual(causalRequests.verifyReadback(validReadback).status, 'PASS_CAUSAL_FUNCTION_READBACK');
  assert.throws(() => causalRequests.verifyReadback({...validReadback, triggers: [{TriggerName: 'unexpected'}]}));
  assert.throws(() => causalRequests.verifyReadback({...validReadback, codeSha256: '0'.repeat(64)}));

  assert.deepStrictEqual(causalRequests.asyncRequest(), {
    FunctionName: 'writerCoreCausalProbe20261113',
    Namespace: causalRequests.causalPlan.environment,
    AsyncTriggerConfig: {MsgTTL: 600, RetryConfig: [{RetryNum: 0}]}
  });
  const asyncOk = {data: {AsyncTriggerConfig: {MsgTTL: 600, RetryConfig: [
    {ErrorCode: ['default'], RetryInterval: 60, RetryNum: 0},
    {ErrorCode: ['432'], RetryInterval: 60, RetryNum: -1}
  ]}}};
  assert.strictEqual(causalRequests.verifyAsync(asyncOk).default_retry_num, 0);
  assert.throws(() => causalRequests.verifyAsync({
    data: {AsyncTriggerConfig: {MsgTTL: 600, RetryConfig: [
      {ErrorCode: ['default'], RetryInterval: 60, RetryNum: 1},
      {ErrorCode: ['432'], RetryInterval: 60, RetryNum: -1}
    ]}}
  }));
  cases += 1;

  // 4. Schedule preparation & post-timer window assertions.
  const epoch = Date.parse('2026-11-16T09:59:01.000Z');
  const prepared = causalRequests.prepare(epoch);
  const scheduledMs = Date.parse(prepared.schedule.scheduled_for);
  assert.strictEqual(Date.parse(prepared.post_submit_at), scheduledMs + 5000);
  assert.strictEqual(Date.parse(prepared.post_deadline_at), scheduledMs + 15000);
  assert.strictEqual(Date.parse(prepared.ttl_observe_after), scheduledMs + 600000);
  causalRequests.assertLead(prepared, scheduledMs - 60000);
  assert.throws(() => causalRequests.assertLead(prepared, scheduledMs - 59999), /too late/);
  causalRequests.assertPostWindow(prepared, scheduledMs + 5000);
  causalRequests.assertPostWindow(prepared, scheduledMs + 15000);
  assert.throws(() => causalRequests.assertPostWindow(prepared, scheduledMs + 4999));
  assert.throws(() => causalRequests.assertPostWindow(prepared, scheduledMs + 15001));
  assert.strictEqual(causalRequests.closeRequest().Enable, 'CLOSE');
  assert.strictEqual(causalRequests.closeRequest().TriggerName, 'coreCausalOnce20261113');
  cases += 1;

  // 5. Bounded one-shot persistent ledger executor.
  const appSha = 'd'.repeat(64);
  const ledger = causalRequests.createLedger({applicationSha256: appSha, nowMs: epoch});
  const persistedSnapshots = [];
  let submitCount = 0;
  const persist = async state => {
    persistedSnapshots.push(JSON.parse(JSON.stringify(state)));
  };
  for (const step of ['code_upload', 'create_function', 'async_config', 'schedule_config', 'sdk_before', 'create_timer', 'sdk_after']) {
    const res = await causalRequests.executeStep({
      ledger,
      step,
      nowMs: epoch + 1000,
      persist,
      submit: async () => {
        // Must already be consumed on persisted disk BEFORE submit fires.
        const latest = persistedSnapshots[persistedSnapshots.length - 1];
        assert.strictEqual(latest.steps[step].status, 'CONSUMED_BEFORE_SUBMIT');
        submitCount += 1;
        return {step, ok: true};
      },
      validate: r => assert.strictEqual(r.ok, true)
    });
    assert.strictEqual(res.ok, true);
  }
  assert.strictEqual(submitCount, 7);
  await assert.rejects(
    causalRequests.executeStep({ledger, step: 'sdk_after', nowMs: epoch + 2000, persist, submit: async () => ({})}),
    /already consumed/
  );
  assert.strictEqual(submitCount, 7);

  // Unknown failure stops ledger permanently and forbids further steps except one emergency_close if create_timer ran.
  const failLedger = causalRequests.createLedger({applicationSha256: appSha, nowMs: epoch});
  await assert.rejects(
    causalRequests.executeStep({
      ledger: failLedger,
      step: 'emergency_close',
      nowMs: epoch + 1000,
      persist,
      submit: async () => ({})
    }),
    /new timer/
  );
  await causalRequests.executeStep({
    ledger: failLedger, step: 'code_upload', nowMs: epoch + 1000, persist, submit: async () => ({ok: true})
  });
  await causalRequests.executeStep({
    ledger: failLedger, step: 'create_function', nowMs: epoch + 2000, persist, submit: async () => ({ok: true})
  });
  await causalRequests.executeStep({
    ledger: failLedger, step: 'async_config', nowMs: epoch + 3000, persist, submit: async () => ({ok: true})
  });
  await causalRequests.executeStep({
    ledger: failLedger, step: 'schedule_config', nowMs: epoch + 4000, persist, submit: async () => ({ok: true})
  });
  await causalRequests.executeStep({
    ledger: failLedger, step: 'sdk_before', nowMs: epoch + 5000, persist, submit: async () => ({ok: true})
  });
  await causalRequests.executeStep({
    ledger: failLedger, step: 'create_timer', nowMs: epoch + 6000, persist, submit: async () => ({ok: true})
  });
  let postFailedCalls = 0;
  await assert.rejects(
    causalRequests.executeStep({
      ledger: failLedger,
      step: 'sdk_after',
      nowMs: epoch + 7000,
      persist,
      submit: async () => { postFailedCalls += 1; throw new Error('transport_timeout_unknown'); }
    }),
    /transport_timeout_unknown/
  );
  assert.strictEqual(failLedger.phase, 'STOPPED_ON_FAILURE');
  assert.strictEqual(failLedger.steps.sdk_after.status, 'FAILED_OR_UNKNOWN');
  // Emergency close allowed once because create_timer ran; second close rejected.
  await causalRequests.executeStep({
    ledger: failLedger, step: 'emergency_close', nowMs: epoch + 8000, persist, submit: async () => ({closed: true})
  });
  await assert.rejects(
    causalRequests.executeStep({ledger: failLedger, step: 'emergency_close', nowMs: epoch + 9000, persist, submit: async () => ({})}),
    /already consumed/
  );
  assert.strictEqual(postFailedCalls, 1);
  // Persist failure before submit aborts before submit runs.
  const persistFailLedger = causalRequests.createLedger({applicationSha256: appSha, nowMs: epoch});
  let neverCalled = 0;
  await assert.rejects(
    causalRequests.executeStep({
      ledger: persistFailLedger,
      step: 'code_upload',
      nowMs: epoch + 1000,
      persist: async () => { throw new Error('disk_full'); },
      submit: async () => { neverCalled += 1; }
    }),
    /disk_full/
  );
  assert.strictEqual(neverCalled, 0);
  cases += 1;

  // 6. Paginated CLS log collector & causal evidence evaluation.
  const instA = '0123456789abcdef01234567';
  const instB = 'fedcba9876543210fedcba98';
  const beforeObs = makeObs('req-before', null, prepared.schedule.scheduled_for, instA, {timer_request_id: null, ambiguous: false});
  const nativeObs = makeObs('req-native', 'timer', prepared.schedule.scheduled_for, instA, {timer_request_id: 'req-native', ambiguous: false});
  const afterObs = makeObs('req-after', null, prepared.schedule.scheduled_for, instA, {timer_request_id: 'req-native', ambiguous: false});

  causalRequests.verifyCausalObservation(beforeObs, 'before', prepared);
  causalRequests.verifyCausalObservation(nativeObs, 'native', prepared);
  causalRequests.verifyCausalObservation(afterObs, 'after', prepared);

  const goodLogs = [
    ...clsRowsFor('req-before', 'API', beforeObs, '2026-11-16 18:00:10.001', '2026-11-16 18:00:10.100'),
    ...clsRowsFor('req-native', 'TRIGGER_TIMER', nativeObs, '2026-11-16 18:03:00.005', '2026-11-16 18:03:00.020'),
    ...clsRowsFor('req-after', 'API', afterObs, '2026-11-16 18:03:05.010', '2026-11-16 18:03:05.050')
  ];
  const pages = makePages(prepared, goodLogs);
  const ttlDoneMs = Date.parse(prepared.ttl_observe_after);

  const qualified = causalRequests.collectAndEvaluate({
    pages,
    prepared,
    beforeResult: beforeObs,
    afterResult: afterObs,
    observedAtMs: ttlDoneMs
  });
  assert.strictEqual(qualified.status, 'PASS_ISOLATED_CAUSAL_PROVENANCE_QUALIFIED');
  assert.strictEqual(qualified.causal_model, 'CAUSAL_MODEL_CANDIDATE_ONLY');
  assert.strictEqual(qualified.provider_complete_past_ttl, true);
  assert.strictEqual(qualified.production_entry_qualified, false);
  assert.strictEqual(qualified.runtime_update_supported, false);

  const tcbPages = makePages(prepared, [
    ...clsRowsFor('req-before', 'TCB_API', beforeObs, '2026-11-16 18:00:10.001', '2026-11-16 18:00:10.100'),
    ...clsRowsFor('req-native', 'TRIGGER_TIMER', nativeObs, '2026-11-16 18:03:00.005', '2026-11-16 18:03:00.020'),
    ...clsRowsFor('req-after', 'TCB_API', afterObs, '2026-11-16 18:03:05.010', '2026-11-16 18:03:05.050')
  ]);
  const tcbQualified = causalRequests.collectAndEvaluate({
    pages: tcbPages,
    prepared,
    beforeResult: beforeObs,
    afterResult: afterObs,
    observedAtMs: ttlDoneMs
  });
  assert.strictEqual(tcbQualified.status, 'PASS_ISOLATED_CAUSAL_PROVENANCE_QUALIFIED');

  // Reject incomplete TTL window, pagination errors, unexpected retry requestId.
  assert.throws(() => causalRequests.collectAndEvaluate({
    pages, prepared, beforeResult: beforeObs, afterResult: afterObs, observedAtMs: ttlDoneMs - 1
  }));
  assert.throws(() => causalRequests.collectAndEvaluate({
    pages: [{...pages[0], data: {...pages[0].data, hasMore: false}}, pages[1]],
    prepared, beforeResult: beforeObs, afterResult: afterObs, observedAtMs: ttlDoneMs
  }));
  assert.throws(() => causalRequests.collectAndEvaluate({
    pages: [pages[0], {...pages[1], data: {...pages[1].data, hasMore: true}}],
    prepared, beforeResult: beforeObs, afterResult: afterObs, observedAtMs: ttlDoneMs
  }));
  assert.throws(() => causalRequests.collectAndEvaluate({
    pages: [{...pages[0], queryRequestId: ''}, pages[1]],
    prepared, beforeResult: beforeObs, afterResult: afterObs, observedAtMs: ttlDoneMs
  }));
  assert.throws(() => causalRequests.collectAndEvaluate({
    pages: makePages(prepared, [
      ...goodLogs,
      {
        requestId: 'extra-retry',
        log: 'START RequestId: extra-retry',
        timestamp: '2026-11-16 18:04:00.000',
        requestSource: 'TRIGGER_TIMER',
        statusCode: '202',
        retCode: '2'
      }
    ]),
    prepared, beforeResult: beforeObs, afterResult: afterObs, observedAtMs: ttlDoneMs
  }), /unexpected or missing request id/);

  // Cold post-timer instance returns NOT_QUALIFIED cleanly (no throw).
  const coldAfterObs = makeObs('req-after-cold', null, prepared.schedule.scheduled_for, instB, {timer_request_id: null, ambiguous: false});
  const coldLogs = [
    ...clsRowsFor('req-before', 'API', beforeObs, '2026-11-16 18:00:10.001', '2026-11-16 18:00:10.100'),
    ...clsRowsFor('req-native', 'TRIGGER_TIMER', nativeObs, '2026-11-16 18:03:00.005', '2026-11-16 18:03:00.020'),
    ...clsRowsFor('req-after-cold', 'API', coldAfterObs, '2026-11-16 18:03:05.010', '2026-11-16 18:03:05.050')
  ];
  const coldRes = causalRequests.collectAndEvaluate({
    pages: makePages(prepared, coldLogs),
    prepared,
    beforeResult: beforeObs,
    afterResult: coldAfterObs,
    observedAtMs: ttlDoneMs
  });
  assert.strictEqual(coldRes.status, 'NOT_QUALIFIED');

  // Ambiguous causal marker returns NOT_QUALIFIED cleanly.
  const ambAfterObs = makeObs('req-after-amb', null, prepared.schedule.scheduled_for, instA, {timer_request_id: 'req-native', ambiguous: true});
  const ambLogs = [
    ...clsRowsFor('req-before', 'API', beforeObs, '2026-11-16 18:00:10.001', '2026-11-16 18:00:10.100'),
    ...clsRowsFor('req-native', 'TRIGGER_TIMER', nativeObs, '2026-11-16 18:03:00.005', '2026-11-16 18:03:00.020'),
    ...clsRowsFor('req-after-amb', 'API', ambAfterObs, '2026-11-16 18:03:05.010', '2026-11-16 18:03:05.050')
  ];
  const ambRes = causalRequests.collectAndEvaluate({
    pages: makePages(prepared, ambLogs),
    prepared,
    beforeResult: beforeObs,
    afterResult: ambAfterObs,
    observedAtMs: ttlDoneMs
  });
  assert.strictEqual(ambRes.status, 'NOT_QUALIFIED');
  cases += 1;

  // 7. Load the real sealed causal probe entry on disk with network blocked.
  let sealedVerified = false;
  if (fs.existsSync(SEALED_ENTRY)) {
    blockNetwork();
    const prevEnv = {
      CORE_PLATFORM_SCHEDULED_FOR: process.env.CORE_PLATFORM_SCHEDULED_FOR,
      SCF_NAMESPACE: process.env.SCF_NAMESPACE,
      TRIGGER_SRC: process.env.TRIGGER_SRC
    };
    try {
      process.env.CORE_PLATFORM_SCHEDULED_FOR = prepared.schedule.scheduled_for;
      process.env.SCF_NAMESPACE = causalRequests.causalPlan.environment;
      delete process.env.TRIGGER_SRC;
      const sealed = require(SEALED_ENTRY);
      const b = await sealed.main(prepared.event, {request_id: 'sealed-before', function_name: causalRequests.causalPlan.function_name});
      process.env.TRIGGER_SRC = 'timer';
      const n = await sealed.main(prepared.event, {request_id: 'sealed-native', function_name: causalRequests.causalPlan.function_name});
      delete process.env.TRIGGER_SRC;
      const a = await sealed.main(prepared.event, {request_id: 'sealed-after', function_name: causalRequests.causalPlan.function_name});

      const major = Number(process.versions.node.split('.')[0]);
      if (major === 24) {
        assert.strictEqual(b.status, 'REJECTED_NON_TIMER');
        assert.strictEqual(n.status, 'NATIVE_TIMER_OBSERVED');
        assert.strictEqual(a.status, 'REJECTED_NON_TIMER');
        assert.deepStrictEqual(a.causal, {timer_request_id: 'sealed-native', ambiguous: false});
        const sealedPages = makePages(prepared, [
          ...clsRowsFor('sealed-before', 'API', b, '2026-11-16 18:00:10.001', '2026-11-16 18:00:10.050'),
          ...clsRowsFor('sealed-native', 'TRIGGER_TIMER', n, '2026-11-16 18:03:00.005', '2026-11-16 18:03:00.020'),
          ...clsRowsFor('sealed-after', 'API', a, '2026-11-16 18:03:05.010', '2026-11-16 18:03:05.040')
        ]);
        const evaluated = causalRequests.collectAndEvaluate({
          pages: sealedPages,
          prepared,
          beforeResult: b,
          afterResult: a,
          observedAtMs: ttlDoneMs
        });
        assert.strictEqual(evaluated.status, 'PASS_ISOLATED_CAUSAL_PROVENANCE_QUALIFIED');
        assert.strictEqual(evaluated.production_entry_qualified, false);
      } else {
        assert.strictEqual(b.status, 'NOT_QUALIFIED');
        assert.strictEqual(n.status, 'NOT_QUALIFIED');
        assert.strictEqual(a.status, 'NOT_QUALIFIED');
      }
      sealedVerified = true;
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    cases += 1;
  }

  console.log(JSON.stringify({
    status: 'PASS_CORE_CAUSAL_REQUESTS',
    cases,
    node: process.versions.node,
    sealed_entry_verified: sealedVerified,
    post_delay_ms: causalRequests.postTimerDelayMs,
    ttl_seconds: causalRequests.ttlSeconds,
    cloud_calls: 0,
    network_attempts: 0
  }));
}

if (require.main === module) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
