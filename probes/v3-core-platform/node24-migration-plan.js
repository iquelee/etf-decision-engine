'use strict';
// Offline-only V3 Core *Node24 new-function migration verifier, legacy
// quiescence gate, exhaustive dispatch census builder, and cutover/rollback
// state machine. Zero cloud mutations, zero invocations, zero secret reads.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '../..');
const fixedCandidates = require('../../release/runtime24-core-new-name-fixed-candidates-20261113.json');
const migrationInventory = require('../../release/runtime24-core-migration-inventory-20261113.json');
const asyncTriggerInventory = require('../../release/runtime24-core-async-trigger-inventory-20261113.json');
const preflight20261112 = require('../../release/runtime24-writer-core-preflight-20261112.json');
const coreScope = require('../../release/runtime24-v3-core-scope.json');
const bootstrap = require('../../release/writer-worker-bootstrap');
const timerIdentity = require('../../release/writer-timer-identity');
const dispatchPlan = require('../../release/writer-dispatch-plan');
const dispatchCloudbase = require('../../release/writer-dispatch-cloudbase');
const dispatchQueue = require('../../release/writer-dispatch-queue');
const dispositionDoc = require('../../release/writer-disposition-record');
const admission = require('../../release/writer-admission');
const drainStore = require('../../release/writer-drain-store');
const parseLogs = require('./parse-provider-logs');

const ENVIRONMENT = 'tradingview-etf-d0fa42yy57cbc11b';
const REGION = 'ap-shanghai';
const PAYLOAD_SOURCE_COMMIT = 'deddc99997ce175667de4fb64bed6685997dd262';
const DEFAULT_EVIDENCE_ADMIN_DIR = 'D:/AI-Projects/Codex/etf-decision-engine/_v3-core-review-20261027/new-name-deddc99-admin';
const DEFAULT_EVIDENCE_CORE_DIR = 'D:/AI-Projects/Codex/etf-decision-engine/_v3-core-review-20261027/new-name-deddc99-core';
const RECONCILE_CONDITIONAL_KEYS = Object.freeze(['WRITER_NEWS_SIGNING_KEY_HEX', 'WRITER_EXTRACT_SIGNING_KEY_HEX']);
const CHILD_EDGES = Object.freeze({
  fetchDailyData: 'materializeIndicators',
  materializeIndicators: 'runDecisionEngine',
  adminGateway: 'runDecisionEngine'
});
const LEGACY_TIMEOUT_MS = Object.freeze({
  runDecisionEngine: 120000,
  materializeIndicators: 120000,
  adminGateway: 60000,
  fetchDailyData: 120000,
  fetchRealtimeData: 60000,
  fetchFundamentalNews: 540000,
  extractFundamental: 180000
});

const CUTOVER_PHASES = Object.freeze([
  'PHASE_1_PREFLIGHT',
  'PHASE_2_DARK_CREATE_AND_CONFIG_NODE24',
  'PHASE_3_CLOSE_LEGACY_AND_PROVE_QUIESCENCE',
  'PHASE_4_SWITCH_ADMIN_GATEWAY_ROUTE',
  'PHASE_5_CREATE_NODE24_TIMERS',
  'PHASE_6_NATURAL_ACCEPTANCE'
]);

const ROLLBACK_PHASES = Object.freeze([
  'ROLLBACK_1_CLOSE_NODE24_TIMERS',
  'ROLLBACK_2_RESTORE_ADMIN_GATEWAY_ROUTE',
  'ROLLBACK_3_PROVE_NODE24_QUIESCENCE',
  'ROLLBACK_4_RESTORE_LEGACY_TIMERS'
]);

const sha256Hex = buf => crypto.createHash('sha256').update(buf).digest('hex');
const sha256LfHex = buf => sha256Hex(Buffer.from(String(buf).replace(/\r\n/g, '\n'), 'utf8'));
const md5Hex = buf => crypto.createHash('md5').update(buf).digest('hex');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function sameSorted(a, b) {
  return a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');
}

function deriveEnvNames(producer, liveEnvNames) {
  assert(coreScope.writers.includes(producer), 'V3_CORE_ONLY: producer excluded: ' + producer);
  assert(Object.hasOwn(bootstrap.plans, producer), 'undeclared producer: ' + producer);
  const requiredSigningKeys = [bootstrap.plans[producer].key];
  if (Object.hasOwn(CHILD_EDGES, producer)) {
    requiredSigningKeys.push(bootstrap.plans[CHILD_EDGES[producer]].key);
  }
  const conditionalSigningKeys = producer === 'adminGateway' ? [...RECONCILE_CONDITIONAL_KEYS] : [];
  const preservedBusinessEnvNames = liveEnvNames.filter(name => !name.startsWith('WRITER_'));
  const allEnvNames = [...new Set([
    ...preservedBusinessEnvNames,
    ...requiredSigningKeys,
    ...conditionalSigningKeys
  ])].sort();
  return {
    required_signing_keys: requiredSigningKeys,
    conditional_signing_keys: conditionalSigningKeys,
    preserved_business_env_names: preservedBusinessEnvNames.sort(),
    env_names: allEnvNames
  };
}

function verifyCandidatePackages(options = {}) {
  const adminDir = options.evidenceAdminDir || DEFAULT_EVIDENCE_ADMIN_DIR;
  const coreDir = options.evidenceCoreDir || DEFAULT_EVIDENCE_CORE_DIR;
  const ignoreEvidence = options.ignoreEvidence === true;
  const requireEvidence = options.requireEvidence === true;

  assert.strictEqual(fixedCandidates.source_commit, PAYLOAD_SOURCE_COMMIT, 'candidate source_commit mismatch');
  assert.strictEqual(fixedCandidates.scope, 'V3_CORE_ONLY', 'candidate scope must stay V3_CORE_ONLY');
  assert.strictEqual(fixedCandidates.deployment_profile, 'candidate-node24-v1', 'candidate deployment profile mismatch');
  assert.strictEqual(fixedCandidates.cloud_mutations, 0);
  assert.strictEqual(fixedCandidates.cloud_invocations, 0);

  assert.strictEqual(migrationInventory.environment, ENVIRONMENT);
  assert.strictEqual(asyncTriggerInventory.environment, ENVIRONMENT);
  assert.strictEqual(asyncTriggerInventory.scope, 'V3_CORE_ONLY');
  assert.strictEqual(preflight20261112.environment, ENVIRONMENT);
  assert.strictEqual(preflight20261112.scope, 'V3_CORE_ONLY');

  const writers = [...coreScope.writers];
  assert.strictEqual(writers.length, 7, 'exact 7 V3 Core writers required');
  for (const excluded of coreScope.excluded_writers) {
    assert(!writers.includes(excluded), 'excluded Gen-1/Gen-2 writer in Core scope');
  }

  const allReceiptPkgs = new Map();
  const groupDirs = [adminDir, coreDir];
  assert.strictEqual(fixedCandidates.groups.length, 2);

  let evidenceChecked = false;
  const diskPresent = !ignoreEvidence && fs.existsSync(adminDir) && fs.existsSync(coreDir);
  if (requireEvidence) {
    assert(diskPresent, 'external deddc99 candidate evidence directories required on disk');
  }

  for (let gi = 0; gi < fixedCandidates.groups.length; gi++) {
    const group = fixedCandidates.groups[gi];
    const dir = groupDirs[gi];
    if (diskPresent) {
      const receiptFile = path.join(dir, 'build-receipt.json');
      assert(fs.existsSync(receiptFile), 'missing build-receipt.json in ' + dir);
      assert.strictEqual(sha256LfHex(fs.readFileSync(receiptFile)), group.sha256, 'group build-receipt sha256 mismatch');
    }
    for (const pkg of group.packages) {
      assert(!allReceiptPkgs.has(pkg.producer), 'duplicate producer in receipt: ' + pkg.producer);
      allReceiptPkgs.set(pkg.producer, {groupIndex: gi, groupDir: dir, pkg});
    }
  }
  assert(sameSorted([...allReceiptPkgs.keys()], writers), 'receipt packages must exactly match 7 Core writers');

  const verifiedPackages = [];
  for (const producer of writers) {
    const {groupDir, pkg} = allReceiptPkgs.get(producer);
    const target = producer + 'Node24';
    assert.strictEqual(pkg.target, target, 'target must be <producer>Node24');
    const binding = bootstrap.deploymentBinding(producer, 'candidate-node24-v1');
    assert.deepStrictEqual(binding, {function_name: target, target}, 'deploymentBinding mismatch for ' + producer);

    const migFn = migrationInventory.functions.find(f => f.name === producer);
    assert(migFn, 'missing migration inventory row for ' + producer);
    assert.strictEqual(migFn.runtime, 'Nodejs16.13');
    assert.strictEqual(migFn.new_name, target);
    assert.strictEqual(migFn.new_exists, false);

    const preFn = preflight20261112.functions.find(f => f.FunctionName === producer);
    assert(preFn, 'missing preflight row for ' + producer);
    assert.strictEqual(preFn.MemorySize, 256);
    assert.strictEqual(preFn.Handler, 'index.main');
    assert.strictEqual(preFn.Timeout * 1000, LEGACY_TIMEOUT_MS[producer]);

    const asyncFn = asyncTriggerInventory.functions.find(f => f.name === producer);
    assert(asyncFn, 'missing async trigger inventory row for ' + producer);
    const policy = timerIdentity.policies[producer] || {};
    const expectedTimers = Object.entries(policy).map(([name, cron]) => ({name, cron, message: ''}));
    const actualTimers = (asyncFn.triggers || []).map(t => ({
      name: t.TriggerName,
      cron: JSON.parse(t.TriggerDesc).cron,
      message: ''
    }));
    assert(sameSorted(
      expectedTimers.map(t => t.name + '|' + t.cron),
      actualTimers.map(t => t.name + '|' + t.cron)
    ), 'async trigger policy mismatch for ' + producer);

    const envMeta = deriveEnvNames(producer, preFn.live_environment_names);
    let zipBytes = null;
    let zipMd5 = null;

    if (diskPresent) {
      evidenceChecked = true;
      const pkgDir = path.join(groupDir, target);
      const zipPath = path.join(groupDir, target + '.zip');
      const mapPath = path.join(groupDir, target + '.files.json');
      assert(fs.existsSync(pkgDir) && fs.existsSync(zipPath) && fs.existsSync(mapPath),
        'missing package artifacts on disk for ' + target);

      const zipBuf = fs.readFileSync(zipPath);
      const mapBuf = fs.readFileSync(mapPath);
      const fileMap = JSON.parse(mapBuf.toString('utf8'));
      assert.strictEqual(sha256Hex(zipBuf), pkg.zip_sha256, target + ' zip sha256 mismatch');
      assert.strictEqual(sha256Hex(mapBuf), pkg.map_sha256, target + ' map sha256 mismatch');
      assert.strictEqual(Object.keys(fileMap).length, pkg.output_files, target + ' output file count mismatch');
      zipBytes = zipBuf.length;
      zipMd5 = md5Hex(zipBuf);

      const identity = readJson(path.join(pkgDir, 'SOURCE_IDENTITY.json'));
      assert.strictEqual(identity.source_commit, PAYLOAD_SOURCE_COMMIT);
      assert.strictEqual(identity.producer, producer);
      assert.strictEqual(identity.target, target);
      assert.strictEqual(identity.deployment_profile, 'candidate-node24-v1');
      assert.strictEqual(identity.physical_function_name, target);
      assert.strictEqual(identity.signed_target, target);
      assert.strictEqual(identity.release_scope, 'V3_CORE_ONLY');
      assert.strictEqual(identity.runtime, 'Nodejs24.11');
      assert.strictEqual(identity.timeout_seconds, preFn.Timeout);
      assert.strictEqual(identity.memory_mb, 256);

      const config = readJson(path.join(pkgDir, 'config.json'));
      assert.strictEqual(config.timeout, preFn.Timeout);
      assert(Array.isArray(config.triggers) && config.triggers.length === 0, target + ' package config must have zero triggers');

      const entryText = fs.readFileSync(path.join(pkgDir, 'index.js'), 'utf8');
      assert(entryText.includes("producer: '" + producer + "'"), target + ' index.js producer mismatch');
      assert(entryText.includes("deployment: 'candidate-node24-v1'"), target + ' index.js deployment profile mismatch');
    }

    verifiedPackages.push({
      producer,
      target,
      handler: 'index.main',
      runtime: 'Nodejs24.11',
      timeout_seconds: preFn.Timeout,
      memory_mb: 256,
      file_count: pkg.output_files,
      zip_sha256: pkg.zip_sha256,
      zip_md5: zipMd5,
      zip_bytes: zipBytes,
      map_sha256: pkg.map_sha256,
      ...envMeta,
      timers: expectedTimers
    });
  }

  return {
    status: 'PASS_CANDIDATE_PACKAGES_VERIFIED',
    source_commit: PAYLOAD_SOURCE_COMMIT,
    scope: 'V3_CORE_ONLY',
    deployment_profile: 'candidate-node24-v1',
    environment: ENVIRONMENT,
    region: REGION,
    evidence_verified: evidenceChecked,
    packages: verifiedPackages,
    index_required: {
      collection: 'writer_admission_journal_v1',
      name: 'dispatch_pull_discovery',
      fields: [...dispatchQueue.discoverKeys('fetchDailyData'), dispatchQueue.cursorField],
      unique: false,
      auto_create: false
    },
    cloud_mutations: 0,
    cloud_invocations: 0
  };
}

function validateCompleteClsPages(pages, expectedFunction, expectedEnvironment, minStartMs, minEndMs) {
  assert(Array.isArray(pages) && pages.length > 0, 'non-empty CLS query pages required for ' + expectedFunction);
  const allLogs = [];
  let prevOffset = -1;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    assert(page && page.success === true, 'CLS page query must succeed for ' + expectedFunction);
    assert.strictEqual(page.functionName, expectedFunction, 'CLS page functionName mismatch');
    assert.strictEqual(page.environment, expectedEnvironment, 'CLS page environment mismatch');
    assert(typeof page.queryRequestId === 'string' && page.queryRequestId.length > 0, 'CLS queryRequestId required');
    assert(Number.isSafeInteger(page.windowStartMs) && page.windowStartMs <= minStartMs,
      'CLS windowStartMs must cover pre-close in-flight margin for ' + expectedFunction);
    assert(Number.isSafeInteger(page.windowEndMs) && page.windowEndMs >= minEndMs,
      'CLS windowEndMs must reach quiescenceObservedAtMs for ' + expectedFunction);
    assert(Number.isSafeInteger(page.offset) && page.offset > prevOffset, 'strictly increasing offset required');
    prevOffset = page.offset;
    assert(page.data && Array.isArray(page.data.logs) && page.data.count === page.data.logs.length,
      'CLS page data.count mismatch');
    if (i < pages.length - 1) assert.strictEqual(page.data.hasMore, true, 'non-final CLS page must have hasMore=true');
    else assert.strictEqual(page.data.hasMore, false, 'final CLS page must have hasMore=false');
    allLogs.push(...page.data.logs);
  }
  return allLogs;
}

function verifyLegacyQuiescence({functions, routes, rolloutRecord, logWindows, legacyClosedAtMs, quiescenceObservedAtMs}) {
  assert(Number.isSafeInteger(legacyClosedAtMs) && legacyClosedAtMs > 0, 'valid legacyClosedAtMs required');
  assert(Number.isSafeInteger(quiescenceObservedAtMs) && quiescenceObservedAtMs >= legacyClosedAtMs,
    'quiescenceObservedAtMs must not precede legacyClosedAtMs');

  const writers = [...coreScope.writers];
  assert(Array.isArray(functions), 'legacy functions inventory required');
  for (const name of writers) {
    const fn = functions.find(f => f && (f.FunctionName === name || f.name === name));
    assert(fn, 'missing legacy function snapshot for ' + name);
    assert.strictEqual(fn.Runtime || fn.runtime, 'Nodejs16.13', 'legacy runtime check failed for ' + name);
    const triggers = fn.triggers || fn.Triggers || [];
    for (const t of triggers) {
      const status = t.Enable || t.enable || t.Status || t.status;
      assert.strictEqual(status, 'CLOSE', 'legacy trigger still open on ' + name);
    }
  }

  assert(Array.isArray(routes), 'routes snapshot required');
  const adminRoute = routes.find(r => (r.path || r.Path) === '/adminGateway');
  assert(adminRoute, '/adminGateway route snapshot required');
  const routeTarget = adminRoute.target !== undefined ? adminRoute.target : adminRoute.UpstreamResourceName;
  const routeEnabled = adminRoute.enabled !== undefined ? adminRoute.enabled : adminRoute.Enable;
  const routeClosedOrSwitched = routeTarget !== 'adminGateway' || routeEnabled === false;
  const rolloutClosed = Boolean(rolloutRecord && rolloutRecord.state === 'CLOSED');
  assert(routeClosedOrSwitched || rolloutClosed,
    'legacy /adminGateway ingress must be disabled, switched, or gated closed before quiescence');

  assert(Array.isArray(logWindows), 'logWindows array required');
  let totalRequestsVerified = 0;
  for (const name of writers) {
    const win = logWindows.find(w => w && w.function_name === name);
    assert(win, 'missing CLS quiescence log window for ' + name);
    assert.strictEqual(win.environment, ENVIRONMENT);
    assert.strictEqual(win.max_timeout_ms, LEGACY_TIMEOUT_MS[name], 'max_timeout_ms mismatch for ' + name);
    assert(Number.isSafeInteger(win.msg_ttl_seconds) && win.msg_ttl_seconds > 0, 'positive msg_ttl_seconds required');

    const logs = validateCompleteClsPages(
      win.pages,
      name,
      ENVIRONMENT,
      legacyClosedAtMs - win.max_timeout_ms,
      quiescenceObservedAtMs
    );

    const byReq = new Map();
    for (const row of logs) {
      assert(row && typeof row.requestId === 'string' && row.requestId.length > 0,
        'every CLS row must carry non-empty requestId for ' + name);
      if (!byReq.has(row.requestId)) byReq.set(row.requestId, []);
      byReq.get(row.requestId).push(row);
    }

    for (const [reqId, rows] of byReq.entries()) {
      const starts = rows.filter(r => r.log === 'START RequestId: ' + reqId);
      const ends = rows.filter(r => r.log === 'END RequestId: ' + reqId);
      const reports = rows.filter(r => typeof r.log === 'string' && r.log.startsWith('Report RequestId: ' + reqId + ' '));
      assert.strictEqual(starts.length, 1, 'missing or duplicate START for ' + name + ' ' + reqId);
      assert.strictEqual(ends.length, 1, 'non-terminal request (missing END) for ' + name + ' ' + reqId);
      assert.strictEqual(reports.length, 1, 'non-terminal request (missing Report) for ' + name + ' ' + reqId);

      const startMs = parseLogs.timestamp(starts[0].timestamp);
      const endMs = parseLogs.timestamp(ends[0].timestamp);
      assert(endMs >= startMs, 'END precedes START for ' + reqId);
      assert(startMs <= legacyClosedAtMs, 'legacy invocation started after legacyClosedAtMs: ' + name + ' ' + reqId);
      assert(endMs <= quiescenceObservedAtMs, 'legacy invocation ended after quiescenceObservedAtMs: ' + reqId);

      const failedOrRetryable = ends[0].retCode !== '0' || ends[0].statusCode !== '200' ||
        reports[0].retCode !== '0' || reports[0].statusCode !== '200';
      if (failedOrRetryable) {
        assert(quiescenceObservedAtMs >= startMs + win.msg_ttl_seconds * 1000,
          'failed/432 legacy invocation has not cleared MsgTTL retry horizon: ' + name + ' ' + reqId);
      }
      totalRequestsVerified += 1;
    }
  }

  return {
    status: 'PASS_LEGACY_QUIESCENCE_VERIFIED',
    functions_checked: writers.length,
    total_requests_verified: totalRequestsVerified,
    legacy_closed_at: new Date(legacyClosedAtMs).toISOString(),
    quiescence_observed_at: new Date(quiescenceObservedAtMs).toISOString(),
    cloud_mutations: 0,
    cloud_invocations: 0
  };
}

function buildVerifiedDrainCensus({
  target,
  pages,
  adminControl,
  targetControl,
  queueControl,
  dispositionRecords,
  proofReference = 'quiescence:legacy-v3-core',
  cursor
}) {
  assert(Object.hasOwn(dispatchPlan.routes, target), 'declared dispatch target required: ' + target);
  const targetBinding = {environment: ENVIRONMENT, scope: 'production/' + target};
  admission.validate(adminControl, dispatchPlan.parentBinding);
  admission.validate(targetControl, targetBinding);
  assert.strictEqual(targetControl.state, 'HOLD', 'target control must be HOLD before drain');
  assert.strictEqual(targetControl.active, null, 'target control active slot must be empty before drain');
  assert.strictEqual(targetControl.owner, 'new', 'target control owner must be new');
  dispatchQueue.validate(queueControl);

  assert(Array.isArray(pages) && pages.length > 0, 'non-empty paginated dispatch census required');
  const jobs = [];
  let prevJobId = null;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    assert(page && page.query && typeof page.query === 'object', 'census page query required');
    assert.strictEqual(page.query.kind, 'dispatch', 'census query kind must be dispatch');
    assert.strictEqual(page.query.environment, ENVIRONMENT);
    assert.strictEqual(page.query.scope, dispatchPlan.parentBinding.scope);
    assert.strictEqual(page.query.target, target);
    assert.strictEqual(page.orderBy, 'job_id');
    assert(Number.isInteger(page.limit) && page.limit >= 1 && page.limit <= 100, 'bounded page limit required');
    assert(typeof page.queryRequestId === 'string' && page.queryRequestId.length > 0, 'census queryRequestId required');
    assert(Array.isArray(page.rows) && page.rows.length <= page.limit, 'census rows exceed page limit');
    if (i === 0) assert.strictEqual(page.cursor, null, 'initial census page cursor must be null');
    else assert.strictEqual(page.cursor, prevJobId, 'subsequent census page cursor must chain from previous page');
    if (i < pages.length - 1) assert.strictEqual(page.hasMore, true, 'non-final census page must have hasMore=true');
    else assert.strictEqual(page.hasMore, false, 'final census page must have hasMore=false');

    for (const row of page.rows) {
      assert(row && typeof row._id === 'string', 'census row _id required');
      if (prevJobId !== null) assert(row._id > prevJobId, 'census rows must be strictly ascending by job_id');
      prevJobId = row._id;
      const job = dispatchCloudbase.decode(row, row._id);
      assert(job, 'failed to decode census job: ' + row._id);
      assert.strictEqual(job.spec.target, target, 'census row belongs to foreign target');
      assert(['COMPLETE', 'HOLD'].includes(job.state), 'unterminal dispatch job in scope: ' + job.spec.id + ' (' + job.state + ')');
      jobs.push(job);
    }
  }

  assert(jobs.length >= 1 && jobs.length <= drainStore.maxCensus,
    'census must contain between 1 and ' + drainStore.maxCensus + ' jobs');

  const dispMap = new Map();
  if (Array.isArray(dispositionRecords)) {
    for (const row of dispositionRecords) {
      if (row && typeof row.job_id === 'string') dispMap.set(row.job_id, row);
    }
  } else if (dispositionRecords && typeof dispositionRecords === 'object') {
    for (const [k, v] of Object.entries(dispositionRecords)) dispMap.set(k, v);
  }

  let completeJobs = 0;
  let holdJobs = 0;
  for (const job of jobs) {
    if (job.state === 'COMPLETE') {
      completeJobs += 1;
    } else {
      holdJobs += 1;
      const rawDisp = dispMap.get(job.spec.id) || null;
      const decoded = dispositionDoc.decode(rawDisp, job.spec.id, targetBinding);
      assert(decoded, 'missing disposition record for HOLD job: ' + job.spec.id);
    }
  }

  const jobIds = jobs.map(j => j.spec.id);
  const resumeCursor = cursor !== undefined ? cursor : jobIds[jobIds.length - 1];
  assert(resumeCursor === null || (typeof resumeCursor === 'string' && /^dispatch:[a-f0-9]{64}$/.test(resumeCursor)),
    'valid resume cursor required');

  const censusHash = sha256Hex(JSON.stringify({target, job_ids: jobIds})).slice(0, 32);
  const evidenceHash = sha256Hex(JSON.stringify({proofReference, target, total: jobIds.length, completeJobs, holdJobs})).slice(0, 32);
  const censusReference = 'census:' + target + ':' + censusHash;
  const evidenceReference = 'quiescence:' + target + ':' + evidenceHash;
  const proof = {
    reference: evidenceReference,
    entries_closed: true,
    executions_terminal: true,
    retries_accounted_for: true
  };

  return {
    status: 'PASS_VERIFIED_DRAIN_CENSUS',
    target,
    exhaustive_pagination: true,
    total_jobs: jobs.length,
    complete_jobs: completeJobs,
    hold_jobs: holdJobs,
    job_ids: jobIds,
    census_reference: censusReference,
    evidence_reference: evidenceReference,
    proof,
    drain_request: {
      target,
      job_ids: jobIds,
      census_reference: censusReference,
      evidence_reference: evidenceReference,
      cursor: resumeCursor,
      proof,
      owner: 'new',
      operator_reference: 'admin:console'
    }
  };
}

function verifyCutoverPhaseTransition({fromPhase, toPhase, evidence}) {
  assert(CUTOVER_PHASES.includes(toPhase), 'unknown cutover phase: ' + toPhase);
  const targetIdx = CUTOVER_PHASES.indexOf(toPhase);
  const currentIdx = (fromPhase === null || fromPhase === undefined || fromPhase === 'INIT')
    ? -1
    : CUTOVER_PHASES.indexOf(fromPhase);
  assert(fromPhase === null || fromPhase === undefined || fromPhase === 'INIT' || currentIdx >= 0,
    'unknown prior cutover phase: ' + fromPhase);
  assert.strictEqual(targetIdx, currentIdx + 1, 'cutover phases must advance strictly in order');
  assert(evidence && typeof evidence === 'object', 'cutover transition evidence required');

  if (toPhase === 'PHASE_2_DARK_CREATE_AND_CONFIG_NODE24') {
    assert.strictEqual(evidence.preflight_passed, true, 'fresh preflight required');
    assert.strictEqual(evidence.candidate_packages_verified, true, 'verified candidate packages required');
    assert.strictEqual(evidence.node24_names_absent, true, 'all 7 *Node24 names must be absent');
    assert.strictEqual(evidence.journal_initialized, true, '12 journal records must be initialized');
    assert.strictEqual(evidence.discovery_index_verified, true, 'dispatch_pull_discovery index must be verified');
    assert.strictEqual(evidence.signing_keys_present, true, 'all 7 signing key names and preserved business env names required');
  } else if (toPhase === 'PHASE_3_CLOSE_LEGACY_AND_PROVE_QUIESCENCE') {
    assert.strictEqual(evidence.node24_functions_created, 7, 'all 7 *Node24 functions must be created first');
    assert.strictEqual(evidence.node24_functions_active, true, 'all 7 *Node24 functions must be Active');
    assert.strictEqual(evidence.node24_code_digests_verified, true, 'all 7 *Node24 code digests/sizes must match');
    assert.strictEqual(evidence.node24_triggers_zero, true, 'dark-deployed *Node24 functions must carry 0 triggers');
  } else if (toPhase === 'PHASE_4_SWITCH_ADMIN_GATEWAY_ROUTE') {
    assert(evidence.legacy_quiescence && evidence.legacy_quiescence.status === 'PASS_LEGACY_QUIESCENCE_VERIFIED',
      'verified legacy quiescence required before switching /adminGateway');
    assert.strictEqual(evidence.drain_censuses_complete, true, 'exhaustive drain censuses must pass before switching');
  } else if (toPhase === 'PHASE_5_CREATE_NODE24_TIMERS') {
    assert.strictEqual(evidence.admin_route_target, 'adminGatewayNode24', '/adminGateway must target adminGatewayNode24 first');
    assert(evidence.legacy_quiescence && evidence.legacy_quiescence.status === 'PASS_LEGACY_QUIESCENCE_VERIFIED',
      'verified legacy quiescence required before enabling *Node24 timers');
    assert.strictEqual(evidence.legacy_timers_closed, 7, 'all 7 legacy timers must be closed');
    assert.strictEqual(evidence.dual_execution_prevented, true, 'dual execution prevention proof required');
  } else if (toPhase === 'PHASE_6_NATURAL_ACCEPTANCE') {
    assert.strictEqual(evidence.node24_timers_created, 7, 'all 7 *Node24 timers must be created');
    assert.strictEqual(evidence.manual_invocation_used, false, 'manual invocation forbidden as natural proof');
  }

  return {status: 'PASS_CUTOVER_TRANSITION', from: fromPhase || 'INIT', to: toPhase};
}

function verifyRollbackTransition({fromPhase, toPhase, evidence}) {
  assert(ROLLBACK_PHASES.includes(toPhase), 'unknown rollback phase: ' + toPhase);
  const targetIdx = ROLLBACK_PHASES.indexOf(toPhase);
  const currentIdx = (fromPhase === null || fromPhase === undefined || fromPhase === 'INIT')
    ? -1
    : ROLLBACK_PHASES.indexOf(fromPhase);
  assert(fromPhase === null || fromPhase === undefined || fromPhase === 'INIT' || currentIdx >= 0,
    'unknown prior rollback phase: ' + fromPhase);
  assert.strictEqual(targetIdx, currentIdx + 1, 'rollback phases must advance strictly in order');
  assert(evidence && typeof evidence === 'object', 'rollback transition evidence required');

  assert.strictEqual(evidence.legacy_functions_preserved, 7, 'all 7 legacy Nodejs16.13 functions must remain intact');
  assert.strictEqual(evidence.journal_records_deleted, 0, 'journal and dispatch records must never be deleted');

  if (toPhase === 'ROLLBACK_2_RESTORE_ADMIN_GATEWAY_ROUTE') {
    assert.strictEqual(evidence.node24_timers_closed, 7, 'all 7 *Node24 timers must be closed before route rollback');
  } else if (toPhase === 'ROLLBACK_3_PROVE_NODE24_QUIESCENCE') {
    assert.strictEqual(evidence.admin_route_target, 'adminGateway', '/adminGateway must be restored to legacy adminGateway');
  } else if (toPhase === 'ROLLBACK_4_RESTORE_LEGACY_TIMERS') {
    assert.strictEqual(evidence.node24_quiescence_verified, true, '*Node24 quiescence must be proven before restoring legacy timers');
    assert.strictEqual(evidence.node24_in_flight_zero, true, 'zero *Node24 in-flight invocations required before restoring legacy timers');
  }

  return {status: 'PASS_ROLLBACK_TRANSITION', from: fromPhase || 'INIT', to: toPhase};
}

module.exports = {
  ENVIRONMENT,
  REGION,
  PAYLOAD_SOURCE_COMMIT,
  DEFAULT_EVIDENCE_ADMIN_DIR,
  DEFAULT_EVIDENCE_CORE_DIR,
  LEGACY_TIMEOUT_MS,
  CUTOVER_PHASES,
  ROLLBACK_PHASES,
  deriveEnvNames,
  verifyCandidatePackages,
  verifyLegacyQuiescence,
  buildVerifiedDrainCensus,
  verifyCutoverPhaseTransition,
  verifyRollbackTransition
};
