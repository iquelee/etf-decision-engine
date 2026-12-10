'use strict';
const assert = require('assert');
const fs = require('fs');
const planMod = require('../probes/v3-core-platform/node24-migration-plan');
const coreScope = require('../release/runtime24-v3-core-scope.json');
const dispatchPlan = require('../release/writer-dispatch-plan');
const dispatchCloudbase = require('../release/writer-dispatch-cloudbase');
const dispatchQueue = require('../release/writer-dispatch-queue');
const dispositionDoc = require('../release/writer-disposition-record');
const ledger = require('../release/writer-journal-cloudbase');
const {createDrainStore} = require('../release/writer-drain-store');
const {held, heldQueue} = require('./writer-drain-store.test');

function clsRows(id, startTs, endTs, statusCode = '200', retCode = '0') {
  return [
    {
      requestId: id,
      log: 'START RequestId: ' + id,
      timestamp: startTs,
      requestSource: 'TRIGGER_TIMER',
      statusCode: '202',
      retCode: '2'
    },
    {
      requestId: id,
      log: '[redacted]',
      timestamp: endTs,
      requestSource: 'TRIGGER_TIMER',
      statusCode,
      retCode
    },
    {
      requestId: id,
      log: 'END RequestId: ' + id,
      timestamp: endTs,
      requestSource: 'TRIGGER_TIMER',
      statusCode,
      retCode
    },
    {
      requestId: id,
      log: 'Report RequestId: ' + id + ' Duration: 10ms Memory: 256MB MemUsage: 40.0MB',
      timestamp: endTs,
      requestSource: 'TRIGGER_TIMER',
      statusCode,
      retCode
    }
  ];
}

function makeQuiescenceInputs(legacyClosedAtMs, quiescenceObservedAtMs, overrides = {}) {
  const functions = coreScope.writers.map(name => ({
    FunctionName: name,
    Runtime: 'Nodejs16.13',
    triggers: name === 'runDecisionEngine' || name === 'adminGateway'
      ? []
      : [{TriggerName: name + '-timer', Enable: 'CLOSE'}]
  }));
  const routes = [
    {path: '/adminGateway', target: 'adminGateway', enabled: false},
    {path: '/apiGateway', target: 'apiGatewayNode24', enabled: true}
  ];
  const rolloutRecord = {schema: 1, environment: planMod.ENVIRONMENT, scope: 'production/writer-rollout', revision: 1, state: 'OPEN'};
  const logWindows = coreScope.writers.map(name => {
    const maxTimeout = planMod.LEGACY_TIMEOUT_MS[name];
    const logs = name === 'fetchRealtimeData'
      ? clsRows('rt-before-close', '2026-11-17 10:00:00.005', '2026-11-17 10:00:02.100')
      : [];
    return {
      function_name: name,
      environment: planMod.ENVIRONMENT,
      max_timeout_ms: maxTimeout,
      msg_ttl_seconds: 600,
      pages: [
        {
          success: true,
          functionName: name,
          environment: planMod.ENVIRONMENT,
          queryRequestId: 'q-' + name + '-0',
          windowStartMs: legacyClosedAtMs - maxTimeout,
          windowEndMs: quiescenceObservedAtMs,
          offset: 0,
          data: {count: logs.length, hasMore: false, logs}
        }
      ]
    };
  });
  return {functions, routes, rolloutRecord, logWindows, legacyClosedAtMs, quiescenceObservedAtMs, ...overrides};
}

async function main() {
  let cases = 0;

  // 1. Verify all 7 deddc99 candidate packages (with disk evidence if present).
  const hasDiskEvidence = fs.existsSync(planMod.DEFAULT_EVIDENCE_ADMIN_DIR) && fs.existsSync(planMod.DEFAULT_EVIDENCE_CORE_DIR);
  const pkgResult = planMod.verifyCandidatePackages({requireEvidence: hasDiskEvidence});
  assert.strictEqual(pkgResult.status, 'PASS_CANDIDATE_PACKAGES_VERIFIED');
  assert.strictEqual(pkgResult.packages.length, 7);
  assert.strictEqual(pkgResult.evidence_verified, hasDiskEvidence);
  assert.deepStrictEqual(pkgResult.index_required.fields, ['kind', 'environment', 'scope', 'state', 'target', 'job_id']);
  const dailyPkg = pkgResult.packages.find(p => p.producer === 'fetchDailyData');
  assert(dailyPkg.preserved_business_env_names.includes('FRED_API_KEY'));
  assert(dailyPkg.required_signing_keys.includes('WRITER_DAILY_SIGNING_KEY_HEX'));
  assert(dailyPkg.required_signing_keys.includes('WRITER_MATERIALIZER_SIGNING_KEY_HEX'));
  const extractPkg = pkgResult.packages.find(p => p.producer === 'extractFundamental');
  assert(extractPkg.preserved_business_env_names.includes('DEEPSEEK_API_KEY'));
  assert.strictEqual(planMod.verifyCandidatePackages({ignoreEvidence: true}).packages.length, 7);
  assert.throws(() => planMod.deriveEnvNames('runGen1ShadowEod', ['DECISION_ENV']));
  assert.throws(() => planMod.deriveEnvNames('runGen2ShadowEod', ['DECISION_ENV']));
  cases += 1;

  // 2. Verify legacy quiescence checks.
  const closedAt = Date.parse('2026-11-17T02:01:00.000Z'); // 10:01:00 +08:00
  const observedAt = closedAt + 610000;
  const qGood = makeQuiescenceInputs(closedAt, observedAt);
  const qRes = planMod.verifyLegacyQuiescence(qGood);
  assert.strictEqual(qRes.status, 'PASS_LEGACY_QUIESCENCE_VERIFIED');
  assert.strictEqual(qRes.functions_checked, 7);
  assert.strictEqual(qRes.total_requests_verified, 1);

  // Also valid when rolloutRecord is CLOSED while route is still pointing to legacy adminGateway.
  const qRolloutClosed = makeQuiescenceInputs(closedAt, observedAt, {
    routes: [{path: '/adminGateway', target: 'adminGateway', enabled: true}, {path: '/apiGateway', target: 'apiGatewayNode24', enabled: true}],
    rolloutRecord: {schema: 1, environment: planMod.ENVIRONMENT, scope: 'production/writer-rollout', revision: 1, state: 'CLOSED'}
  });
  assert.strictEqual(planMod.verifyLegacyQuiescence(qRolloutClosed).status, 'PASS_LEGACY_QUIESCENCE_VERIFIED');

  // Negative cases for quiescence.
  const qOpenTrigger = makeQuiescenceInputs(closedAt, observedAt);
  qOpenTrigger.functions[3].triggers[0].Enable = 'OPEN';
  assert.throws(() => planMod.verifyLegacyQuiescence(qOpenTrigger));

  const qOpenRoute = makeQuiescenceInputs(closedAt, observedAt, {
    routes: [{path: '/adminGateway', target: 'adminGateway', enabled: true}]
  });
  assert.throws(() => planMod.verifyLegacyQuiescence(qOpenRoute));

  const qHasMore = makeQuiescenceInputs(closedAt, observedAt);
  qHasMore.logWindows[0].pages[0].data.hasMore = true;
  assert.throws(() => planMod.verifyLegacyQuiescence(qHasMore));

  const qNonTerminal = makeQuiescenceInputs(closedAt, observedAt);
  qNonTerminal.logWindows[4].pages[0].data.logs = qNonTerminal.logWindows[4].pages[0].data.logs.slice(0, 2);
  qNonTerminal.logWindows[4].pages[0].data.count = 2;
  assert.throws(() => planMod.verifyLegacyQuiescence(qNonTerminal));

  const qPostClose = makeQuiescenceInputs(closedAt, observedAt);
  qPostClose.logWindows[4].pages[0].data.logs = clsRows('rt-after-close', '2026-11-17 10:01:01.000', '2026-11-17 10:01:02.000');
  qPostClose.logWindows[4].pages[0].data.count = 4;
  assert.throws(() => planMod.verifyLegacyQuiescence(qPostClose), /started after legacyClosedAtMs/);

  // 432 / failed invocation before MsgTTL expires must fail; after MsgTTL expires passes.
  const qRetryUnelapsed = makeQuiescenceInputs(closedAt, closedAt + 120000);
  qRetryUnelapsed.logWindows[4].pages[0].data.logs = clsRows('rt-432', '2026-11-17 10:00:00.000', '2026-11-17 10:00:01.000', '432', '1');
  qRetryUnelapsed.logWindows[4].pages[0].data.count = 4;
  assert.throws(() => planMod.verifyLegacyQuiescence(qRetryUnelapsed), /MsgTTL retry horizon/);
  const qRetryElapsed = makeQuiescenceInputs(closedAt, closedAt + 650000);
  qRetryElapsed.logWindows[4].pages[0].data.logs = clsRows('rt-432', '2026-11-17 10:00:00.000', '2026-11-17 10:00:01.000', '432', '1');
  qRetryElapsed.logWindows[4].pages[0].data.count = 4;
  assert.strictEqual(planMod.verifyLegacyQuiescence(qRetryElapsed).status, 'PASS_LEGACY_QUIESCENCE_VERIFIED');
  cases += 1;

  // 3. Exhaustive paginated drain census + direct integration with writer-drain-store.js.
  const h = await held('fetchFundamentalNews', 'news');
  const completeSpec = dispatchPlan.specification(
    {environment: planMod.ENVIRONMENT, scope: 'production/adminGateway', owner: 'new', epoch: 1, request_id: 'manual:complete-2', token: 'parent:complete-2'},
    {name: 'fetchFundamentalNews', data: {force: true, task_name: 'news'}}
  );
  const completeJob = {
    spec: completeSpec,
    revision: 2,
    state: 'COMPLETE',
    attempt: 1,
    wire: {
      protocol: 'writer-entry-v1',
      environment: planMod.ENVIRONMENT,
      scope: 'production/fetchFundamentalNews',
      target: 'fetchFundamentalNewsNode24',
      owner: 'new',
      epoch: 1,
      request_id: completeSpec.request_id,
      token: 'child:complete-2',
      business: completeSpec.business,
      signature: '0'.repeat(64)
    }
  };
  const completeRow = {_id: completeSpec.id, ...dispatchCloudbase.encode(completeJob)};
  h.f.b.seed(completeSpec.id, completeRow);

  const holdRow = h.f.b.rows().find(r => r._id === h.jobId);
  const dispRow = h.f.b.rows().find(r => r._id === dispositionDoc.id(h.jobId));
  const sortedRows = [holdRow, completeRow].sort((a, b) => (a._id < b._id ? -1 : 1));
  const queueControl = dispatchQueue.decode(
    h.f.b.rows().find(r => r._id === dispatchQueue.controlIdFor('fetchFundamentalNews')),
    dispatchQueue.controlIdFor('fetchFundamentalNews')
  );
  const adminControl = await h.f.parentStore.read(dispatchPlan.parentBinding);
  const targetControl = await h.f.childStore.read(h.f.childBinding);

  const censusQuery = {
    kind: 'dispatch',
    environment: planMod.ENVIRONMENT,
    scope: 'production/adminGateway',
    target: 'fetchFundamentalNews'
  };
  const censusPages = [
    {query: censusQuery, orderBy: 'job_id', limit: 1, cursor: null, hasMore: true, rows: [sortedRows[0]], queryRequestId: 'c-0'},
    {query: censusQuery, orderBy: 'job_id', limit: 1, cursor: sortedRows[0]._id, hasMore: false, rows: [sortedRows[1]], queryRequestId: 'c-1'}
  ];
  const census = planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: censusPages,
    adminControl,
    targetControl,
    queueControl,
    dispositionRecords: [dispRow]
  });
  assert.strictEqual(census.status, 'PASS_VERIFIED_DRAIN_CENSUS');
  assert.strictEqual(census.total_jobs, 2);
  assert.strictEqual(census.complete_jobs, 1);
  assert.strictEqual(census.hold_jobs, 1);

  // Feed census.drain_request straight into writer-drain-store.js!
  const drainAdapter = createDrainStore({database: h.f.database});
  const drained = await drainAdapter.apply({
    ...census.drain_request,
    now: () => Date.parse('2026-11-17T02:15:00.000Z')
  });
  assert.strictEqual(drained.ok, true);
  assert.strictEqual(drained.activated, true);
  assert.strictEqual(drained.queue_released, true);
  const postControl = await h.f.childStore.read(h.f.childBinding);
  assert.strictEqual(postControl.state, 'ACTIVE');
  assert.strictEqual(postControl.epoch, targetControl.epoch + 1);

  // Negative cases for drain census.
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [{...censusPages[0], hasMore: false}, censusPages[1]],
    adminControl, targetControl, queueControl, dispositionRecords: [dispRow]
  }));
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [censusPages[0], {...censusPages[1], cursor: null}],
    adminControl, targetControl, queueControl, dispositionRecords: [dispRow]
  }));
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [censusPages[0], {...censusPages[1], hasMore: true}],
    adminControl, targetControl, queueControl, dispositionRecords: [dispRow]
  }));
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [{query: censusQuery, orderBy: 'job_id', limit: 10, cursor: null, hasMore: false, rows: [], queryRequestId: 'empty'}],
    adminControl, targetControl, queueControl, dispositionRecords: []
  }));
  const preparedSpec = dispatchPlan.specification(
    {environment: planMod.ENVIRONMENT, scope: 'production/adminGateway', owner: 'new', epoch: 1, request_id: 'manual:prep-3', token: 'parent:prep-3'},
    {name: 'fetchFundamentalNews', data: {force: true, task_name: 'news'}}
  );
  const preparedRow = {_id: preparedSpec.id, ...dispatchCloudbase.encode(dispatchPlan.prepare(null, preparedSpec))};
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [{query: censusQuery, orderBy: 'job_id', limit: 10, cursor: null, hasMore: false, rows: [preparedRow], queryRequestId: 'prep'}],
    adminControl, targetControl, queueControl, dispositionRecords: []
  }), /unterminal dispatch job/);
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [{query: censusQuery, orderBy: 'job_id', limit: 10, cursor: null, hasMore: false, rows: [holdRow], queryRequestId: 'nodisp'}],
    adminControl, targetControl, queueControl, dispositionRecords: []
  }), /missing disposition record/);
  const foreignHold = await held('extractFundamental', 'extract');
  const foreignRow = foreignHold.f.b.rows().find(r => r._id === foreignHold.jobId);
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [{query: censusQuery, orderBy: 'job_id', limit: 10, cursor: null, hasMore: false, rows: [foreignRow], queryRequestId: 'foreign'}],
    adminControl, targetControl, queueControl, dispositionRecords: []
  }), /foreign target/);
  const over64 = Array.from({length: 65}, (_, i) => ({
    _id: 'dispatch:' + String(i).padStart(64, '0'),
    ...completeRow,
    job_id: 'dispatch:' + String(i).padStart(64, '0')
  }));
  assert.throws(() => planMod.buildVerifiedDrainCensus({
    target: 'fetchFundamentalNews',
    pages: [{query: censusQuery, orderBy: 'job_id', limit: 100, cursor: null, hasMore: false, rows: over64, queryRequestId: 'over64'}],
    adminControl, targetControl, queueControl, dispositionRecords: []
  }));
  cases += 1;

  // 4. Cutover 6-phase and Rollback 4-phase state machine tests.
  const cutEvidence = {
    preflight_passed: true,
    candidate_packages_verified: true,
    node24_names_absent: true,
    journal_initialized: true,
    discovery_index_verified: true,
    signing_keys_present: true,
    node24_functions_created: 7,
    node24_functions_active: true,
    node24_code_digests_verified: true,
    node24_triggers_zero: true,
    legacy_quiescence: qRes,
    drain_censuses_complete: true,
    admin_route_target: 'adminGatewayNode24',
    legacy_timers_closed: 7,
    dual_execution_prevented: true,
    node24_timers_created: 7,
    manual_invocation_used: false
  };
  let phase = null;
  for (const next of planMod.CUTOVER_PHASES) {
    const t = planMod.verifyCutoverPhaseTransition({fromPhase: phase, toPhase: next, evidence: cutEvidence});
    assert.strictEqual(t.status, 'PASS_CUTOVER_TRANSITION');
    phase = next;
  }
  assert.throws(() => planMod.verifyCutoverPhaseTransition({
    fromPhase: 'PHASE_3_CLOSE_LEGACY_AND_PROVE_QUIESCENCE',
    toPhase: 'PHASE_5_CREATE_NODE24_TIMERS',
    evidence: cutEvidence
  }));
  assert.throws(() => planMod.verifyCutoverPhaseTransition({
    fromPhase: 'PHASE_4_SWITCH_ADMIN_GATEWAY_ROUTE',
    toPhase: 'PHASE_5_CREATE_NODE24_TIMERS',
    evidence: {...cutEvidence, legacy_quiescence: null}
  }));
  assert.throws(() => planMod.verifyCutoverPhaseTransition({
    fromPhase: 'PHASE_4_SWITCH_ADMIN_GATEWAY_ROUTE',
    toPhase: 'PHASE_5_CREATE_NODE24_TIMERS',
    evidence: {...cutEvidence, admin_route_target: 'adminGateway'}
  }));
  assert.throws(() => planMod.verifyCutoverPhaseTransition({
    fromPhase: 'PHASE_3_CLOSE_LEGACY_AND_PROVE_QUIESCENCE',
    toPhase: 'PHASE_4_SWITCH_ADMIN_GATEWAY_ROUTE',
    evidence: {...cutEvidence, drain_censuses_complete: false}
  }));

  const rbEvidence = {
    legacy_functions_preserved: 7,
    journal_records_deleted: 0,
    node24_timers_closed: 7,
    admin_route_target: 'adminGateway',
    node24_quiescence_verified: true,
    node24_in_flight_zero: true
  };
  let rbPhase = null;
  for (const next of planMod.ROLLBACK_PHASES) {
    const t = planMod.verifyRollbackTransition({fromPhase: rbPhase, toPhase: next, evidence: rbEvidence});
    assert.strictEqual(t.status, 'PASS_ROLLBACK_TRANSITION');
    rbPhase = next;
  }
  assert.throws(() => planMod.verifyRollbackTransition({
    fromPhase: 'ROLLBACK_2_RESTORE_ADMIN_GATEWAY_ROUTE',
    toPhase: 'ROLLBACK_4_RESTORE_LEGACY_TIMERS',
    evidence: rbEvidence
  }));
  assert.throws(() => planMod.verifyRollbackTransition({
    fromPhase: 'ROLLBACK_3_PROVE_NODE24_QUIESCENCE',
    toPhase: 'ROLLBACK_4_RESTORE_LEGACY_TIMERS',
    evidence: {...rbEvidence, node24_quiescence_verified: false}
  }));
  assert.throws(() => planMod.verifyRollbackTransition({
    fromPhase: null,
    toPhase: 'ROLLBACK_1_CLOSE_NODE24_TIMERS',
    evidence: {...rbEvidence, journal_records_deleted: 1}
  }));
  assert.throws(() => planMod.verifyRollbackTransition({
    fromPhase: null,
    toPhase: 'ROLLBACK_1_CLOSE_NODE24_TIMERS',
    evidence: {...rbEvidence, legacy_functions_preserved: 6}
  }));
  cases += 1;

  console.log(JSON.stringify({
    status: 'PASS_CORE_NODE24_MIGRATION_PLAN',
    cases,
    evidence_verified: pkgResult.evidence_verified,
    cutover_phases: planMod.CUTOVER_PHASES.length,
    rollback_phases: planMod.ROLLBACK_PHASES.length,
    cloud_calls: 0,
    network_attempts: 0
  }));
}

if (require.main === module) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
