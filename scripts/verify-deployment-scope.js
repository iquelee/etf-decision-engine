#!/usr/bin/env node
'use strict';

/**
 * 部署申请范围校验器。
 *
 * 目的不是"再读一遍那份 JSON"，而是用**独立来源**重算它的每个事实：
 *   - 包身份与文件数 → `release/runtime24-writer-core-entry-candidates.json`
 *   - 包字节数与 timeout → 仓外证据目录里真实的 zip 与包内 config.json
 *   - 密钥名 → `release/writer-worker-bootstrap.js` 的 plans 与 children
 *   - 保留的触发器 → `release/writer-timer-identity.js` 的 policies
 *   - 线上现状 → 两份既有 inventory
 *   - 范围边界 → `release/runtime24-v3-core-scope.json`
 *
 * 失败码（任一即 FAIL，退出码 1）：
 *   SCOPE_MISSING / SCOPE_SCHEMA_INVALID / RECEIPT_MISMATCH / PACKAGE_MISMATCH
 *   PACKAGE_BYTES_MISMATCH / TIMEOUT_MISMATCH / KEY_SET_MISMATCH
 *   TRIGGER_SET_MISMATCH / LIVE_STATE_MISMATCH / SCOPE_ESCAPE
 *   AUTHORIZATION_CLAIMED / SECRET_MATERIAL_PRESENT / EVIDENCE_MISMATCH
 *
 * 用法：node scripts/verify-deployment-scope.js [--json]
 * 仓外证据目录不存在时，包字节与包内配置两项记为 ABSENT_SKIPPED，其余仍必须通过。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.join(__dirname, '..');
const SCOPE = path.join(REPO, 'release/runtime24-writer-core-deployment-scope.json');
const RECEIPT_PATTERN = /^release\/runtime24-writer-core-entry-candidates(-pull|-pull-timer|-pull-in-place)?\.json$/;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// The receipt hash must survive a Windows checkout, so it is taken over the
// LF-normalised bytes, the same convention the V365 manifest verifier uses.
const sha256Lf = (buf) => sha256(Buffer.from(String(buf).replace(/\r\n/g, '\n'), 'utf8'));
const isSha = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const isCommit = (v) => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function verify(options = {}) {
  const errors = [];
  const notes = [];
  const add = (code, detail) => errors.push({ code, detail });

  const scopePath = options.scopePath || SCOPE;
  if (!fs.existsSync(scopePath)) {
    add('SCOPE_MISSING', path.relative(REPO, scopePath).replace(/\\/g, '/'));
    return { ok: false, errors, notes, checked: 0 };
  }
  let scope;
  try { scope = readJson(scopePath); } catch (error) { add('SCOPE_SCHEMA_INVALID', 'not valid JSON'); return { ok: false, errors, notes, checked: 0 }; }

  for (const field of ['schema_version', 'status', 'scope', 'environment', 'source_commit', 'receipt',
    'authorization', 'excluded', 'collection', 'functions', 'creates', 'prerequisites', 'deploy_units',
    'acceptance', 'rollback', 'not_proven', 'counters']) {
    if (!(field in scope)) add('SCOPE_SCHEMA_INVALID', 'missing ' + field);
  }
  if (errors.length) return { ok: false, errors, notes, checked: 0 };

  if (scope.schema_version !== 1) add('SCOPE_SCHEMA_INVALID', 'schema_version');
  if (scope.scope !== 'V3_CORE_ONLY') add('SCOPE_SCHEMA_INVALID', 'scope must stay V3_CORE_ONLY');
  if (scope.status !== 'APPLICATION_ONLY_NOT_AUTHORIZED_NOT_APPLIED') add('SCOPE_SCHEMA_INVALID', 'status must not claim authorization');
  for (const [name, granted] of Object.entries(scope.authorization)) {
    if (granted !== false) add('AUTHORIZATION_CLAIMED', name + ' must be false');
  }
  for (const [name, count] of Object.entries(scope.counters)) {
    if (count !== 0) add('AUTHORIZATION_CLAIMED', 'counters.' + name + ' must be 0');
  }

  // 1. 收据身份：申请只能引用那份已封存收据，且内容未变。
  if (!isCommit(scope.source_commit)) add('RECEIPT_MISMATCH', 'source_commit is not a 40-hex commit');
  let receipt;
  if (!RECEIPT_PATTERN.test(scope.receipt.path || '')) { add('RECEIPT_MISMATCH', 'receipt path outside the sealed receipts'); return { ok: false, errors, notes, checked: 0 }; }
  const receiptFile = path.join(REPO, scope.receipt.path);
  try { receipt = readJson(receiptFile); } catch (error) { add('RECEIPT_MISMATCH', 'sealed receipt unreadable'); return { ok: false, errors, notes, checked: 0 }; }
  const receiptBytes = fs.readFileSync(receiptFile);
  if (!isSha(scope.receipt.sha256) || scope.receipt.sha256 !== sha256Lf(receiptBytes)) add('RECEIPT_MISMATCH', 'receipt sha256 does not match the file on disk');
  if (receipt.mode !== undefined && scope.mode !== undefined && receipt.mode !== scope.mode) add('RECEIPT_MISMATCH', 'receipt mode differs from the application mode');
  if (receipt.source_commit !== scope.source_commit) add('RECEIPT_MISMATCH', 'source_commit differs from the sealed receipt');
  if (receipt.cloud_mutations !== 0 || receipt.cloud_invocations !== 0) add('RECEIPT_MISMATCH', 'sealed receipt is not clean');
  if (receipt.deployment_authorized !== false) add('AUTHORIZATION_CLAIMED', 'sealed receipt claims deployment authorization');
  // A seal only describes the code it was built from. Once a sealed module
  // moves, the application must be re-sealed before anyone treats it as current.
  try {
    const changed = require('child_process').execFileSync('git',
      ['diff', '--name-only', scope.source_commit, 'HEAD', '--', 'release/*.js'],
      {cwd: REPO, encoding: 'utf8'}).trim();
    if (changed) notes.push({code: 'SEAL_PREDATES_HEAD', detail: changed.split('\n').join(', ')});
  } catch (_) {notes.push({code: 'SEAL_DIFF_UNAVAILABLE', detail: 'git history cannot compare the sealed commit'});}

  // 2. 范围边界：七个 Core writer，Gen-1/Gen-2 与 reader 不得进入变更面。
  const coreScope = readJson(path.join(REPO, 'release/runtime24-v3-core-scope.json'));
  const coreWriters = coreScope.writers;
  const names = scope.functions.map((f) => f.function_name);
  if (!sameSet(names, coreWriters)) add('SCOPE_ESCAPE', 'function set differs from the declared V3 Core writers');
  if (new Set(names).size !== names.length) add('SCOPE_SCHEMA_INVALID', 'duplicate function rows');
  const escapees = [...coreScope.excluded_writers, ...scope.excluded.gen1_python_probes, ...scope.excluded.reader];
  for (const row of [...scope.functions, ...scope.creates]) {
    if (escapees.includes(row.function_name)) add('SCOPE_ESCAPE', row.function_name + ' is outside the V3 Core writers');
  }
  for (const name of coreScope.excluded_writers) {
    if (!scope.excluded.gen1_gen2_writers.includes(name)) add('SCOPE_ESCAPE', 'excluded list must name ' + name);
  }

  // 3. 逐包身份与配置。
  const byTarget = new Map(receipt.packages.map((p) => [p.target, p]));
  const boot = require(path.join(REPO, 'release/writer-worker-bootstrap'));
  const inPlace = scope.receipt.path.endsWith('-pull-in-place.json');
  const deploymentProfile = inPlace ? 'core-in-place-v1' : 'candidate-node24-v1';
  if (inPlace && (scope.deployment_profile !== deploymentProfile || receipt.deployment_profile !== deploymentProfile))
    add('PACKAGE_MISMATCH', 'in-place deployment profile must match the new seal');
  const nameMismatches = scope.functions.filter(row => coreWriters.includes(row.function_name) &&
    boot.deploymentBinding(row.function_name, deploymentProfile).function_name !== row.function_name);
  if (nameMismatches.length) {
    notes.push({code: 'ENTRY_FUNCTION_NAME_MISMATCH', detail: 'NOT DEPLOYABLE in place: ' + nameMismatches.map(row =>
      row.function_name + ' requires ' + boot.plans[row.function_name].target).join(', ')});
    if (scope.receipt.path.endsWith('-pull-timer.json') && !scope.prerequisites.some(p => p.id === 'P8' && p.blocking === true))
      add('SCOPE_SCHEMA_INVALID', 'the unresolved entry name mismatch must carry blocking P8');
  }
  const runtimeChanges = scope.functions.filter(row => row.runtime_before !== row.runtime_after);
  if (runtimeChanges.length) {
    notes.push({code: 'RUNTIME_IMMUTABLE_REQUIRES_MIGRATION', detail: 'NOT EXECUTABLE as configuration updates: CloudBase documents Runtime as creation-only; a separately approved migration plan is required'});
    if (inPlace && (!scope.runtime_migration || scope.runtime_migration.direct_update_allowed !== false ||
      scope.runtime_migration.production_delete_authorized !== false ||
      scope.runtime_migration.state !== 'BLOCKED_DOCUMENTED_RUNTIME_IMMUTABLE' ||
      !scope.prerequisites.some(p => p.id === 'P9' && p.blocking === true)))
      add('SCOPE_SCHEMA_INVALID', 'the documented runtime immutability must retain blocking P9 and forbid direct update/deletion');
  }
  const { policies } = require(path.join(REPO, 'release/writer-timer-identity'));
  const liveSix = readJson(path.join(REPO, 'release/runtime24-writer-six-inventory.json'));
  const liveCore = readJson(path.join(REPO, 'release/runtime24-writer-inventory.json'));
  // The six-function capture records live env names; the older core inventory does
  // not. Load the core one first so the richer record wins for the same name.
  const liveRows = new Map();
  for (const row of [...liveCore.functions, ...liveSix.functions]) liveRows.set(row.FunctionName, row);
  if (inPlace) {
    const preflight = scope.preflight;
    if (!preflight || preflight.path !== 'release/runtime24-writer-core-preflight-20261112.json')
      add('EVIDENCE_MISMATCH', 'in-place application must bind the fresh masked read-only preflight');
    else try {
      const bytes = fs.readFileSync(path.join(REPO, preflight.path)), snapshot = JSON.parse(bytes);
      if (sha256Lf(bytes) !== preflight.sha256 || snapshot.scope !== 'V3_CORE_ONLY' || snapshot.environment !== scope.environment ||
        snapshot.secret_values_read !== false || snapshot.cloud_mutations !== 0 || snapshot.cloud_invocations !== 0 ||
        !sameSet(snapshot.functions.map(f => f.FunctionName), coreWriters))
        add('EVIDENCE_MISMATCH', 'fresh preflight identity, scope or read-only boundary differs');
      else for (const row of snapshot.functions) liveRows.set(row.FunctionName, row);
    } catch (_) {add('EVIDENCE_MISMATCH', 'fresh preflight cannot be read');}
  }

  const evidence = scope.evidence_dir;
  const evidencePresent = typeof evidence === 'string' && fs.existsSync(evidence) && options.ignoreEvidence !== true;
  if (!evidencePresent) notes.push({ code: 'EVIDENCE_ABSENT_SKIPPED', detail: 'package bytes and in-package config were not re-read' });

  const allowedShas = new Set([scope.receipt.sha256, ...(inPlace && scope.preflight ? [scope.preflight.sha256] : [])]);
  const rows = [...scope.functions, ...scope.creates];
  for (const row of rows) {
    const sealed = byTarget.get(row.package);
    if (!sealed) { add('PACKAGE_MISMATCH', row.function_name + ' names an unsealed package'); continue; }
    allowedShas.add(sealed.zip_sha256);
    if (!isSha(row.zip_sha256) || row.zip_sha256 !== sealed.zip_sha256) add('PACKAGE_MISMATCH', row.function_name + ' zip sha256 differs from the seal');
    if (row.file_count !== sealed.file_count) add('PACKAGE_MISMATCH', row.function_name + ' file count differs from the seal');
    if (row.source_commit !== receipt.source_commit) add('PACKAGE_MISMATCH', row.function_name + ' source commit differs from the seal');
    if (row.runtime_after !== 'Nodejs24.11') add('PACKAGE_MISMATCH', row.function_name + ' runtime must be Nodejs24.11');
    if (row.handler !== 'index.main') add('PACKAGE_MISMATCH', row.function_name + ' handler must be index.main');
    if (row.memory_mb !== 256) add('PACKAGE_MISMATCH', row.function_name + ' memory must stay 256');
    if (row.group !== sealed.group) add('PACKAGE_MISMATCH', row.function_name + ' group differs from the seal');
    if (inPlace && (row.physical_function_name !== row.function_name || sealed.physical_function_name !== row.function_name ||
      row.signed_target !== boot.plans[row.function_name]?.target || sealed.signed_target !== row.signed_target))
      add('PACKAGE_MISMATCH', row.function_name + ' physical name or signed target differs from the reviewed binding');

    if (evidencePresent) {
      const dir = ['admin', 'data', 'host'].map((g) => path.join(evidence, g, row.package)).find((d) => fs.existsSync(d));
      const zip = dir && path.join(path.dirname(dir), row.package + '.zip');
      if (!dir || !fs.existsSync(zip)) add('EVIDENCE_MISMATCH', row.function_name + ' has no sealed zip in the evidence directory');
      else {
        if (fs.statSync(zip).size !== row.zip_bytes) add('PACKAGE_BYTES_MISMATCH', row.function_name + ' zip bytes differ from the evidence');
        const config = readJson(path.join(dir, 'config.json'));
        if (config.timeout !== row.timeout_seconds) add('TIMEOUT_MISMATCH', row.function_name + ' timeout differs from the package config');
        if (row.package_declared_triggers !== (config.triggers || []).length) add('TRIGGER_SET_MISMATCH', row.function_name + ' declared trigger count differs from the package');
        if (inPlace) {
          const identity = readJson(path.join(dir, 'SOURCE_IDENTITY.json'));
          if (identity.deployment_profile !== deploymentProfile || identity.physical_function_name !== row.function_name ||
            identity.signed_target !== row.signed_target || identity.source_commit !== receipt.source_commit)
            add('EVIDENCE_MISMATCH', row.function_name + ' package identity is not the reviewed in-place binding');
          const index = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
          if (!index.includes("deployment: 'core-in-place-v1'"))
            add('EVIDENCE_MISMATCH', row.function_name + ' package entry does not select the in-place profile');
        }
      }
    }
  }

  // 4. 密钥集合：必须能从 plans 与 children 推导出来，不能自行添加。
  for (const row of scope.functions) {
    const plan = boot.plans[row.function_name];
    if (!plan) { add('KEY_SET_MISMATCH', row.function_name + ' has no declared signing plan'); continue; }
    const derived = [plan.key];
    if (row.children.length) {
      for (const child of row.children) {
        const childPlan = boot.plans[child];
        if (!childPlan) add('KEY_SET_MISMATCH', row.function_name + ' names an undeclared child ' + child);
        else derived.push(childPlan.key);
      }
    }
    if (!sameSet(row.keys_required, derived)) add('KEY_SET_MISMATCH', row.function_name + ' required keys differ from the declared plan');
    const conditional = row.keys_conditional && Array.isArray(row.keys_conditional.keys) ? row.keys_conditional.keys : [];
    for (const key of conditional) if (!Object.values(boot.plans).some((p) => p.key === key)) add('KEY_SET_MISMATCH', row.function_name + ' conditional key is not declared ' + key);
    if (!sameSet(row.env_names_after, [...new Set([...row.env_names_before, ...row.keys_required, ...conditional])])) {
      add('KEY_SET_MISMATCH', row.function_name + ' env_names_after is not the union of live names and declared keys');
    }
  }

  // 5. 触发器：保留集合必须与固定策略逐字相同。
  for (const row of scope.functions) {
    const policy = policies[row.function_name];
    const compatible = scope.receipt.path.endsWith('-pull-timer.json') || inPlace;
    if (compatible && (scope.timer_profile !== 'cloudbase-core-v1' || receipt.timer_profile !== scope.timer_profile))
      add('TRIGGER_SET_MISMATCH', 'Core timer profile must match the new seal');
    const requiredMessage = compatible ? '' : 'writer-root-timer-v1';
    const expected = policy ? Object.entries(policy).map(([name, cron]) => ({ name, cron, message: requiredMessage })) : [];
    const shape = (list) => list.map((t) => t.name + '|' + t.cron + '|' + (t.message || '')).sort();
    if (!sameSet(shape(row.triggers_after), shape(expected))) add('TRIGGER_SET_MISMATCH', row.function_name + ' kept triggers differ from the reviewed policy');
    for (const trigger of row.triggers_after) {
      if (trigger.message !== requiredMessage) add('TRIGGER_SET_MISMATCH', row.function_name + ' trigger message differs from the sealed timer profile');
    }
    if (row.function_name === 'runDecisionEngine' && row.triggers_after.length) add('TRIGGER_SET_MISMATCH', 'runDecisionEngine has no native timer by policy');
  }

  // 6. 线上现状必须与既有只读记录一致。
  for (const row of scope.functions) {
    const live = liveRows.get(row.function_name);
    if (!live) { add('LIVE_STATE_MISMATCH', row.function_name + ' is absent from every inventory'); continue; }
    if (row.runtime_before !== live.Runtime) add('LIVE_STATE_MISMATCH', row.function_name + ' recorded runtime differs from the inventory');
    if (row.timeout_seconds !== live.Timeout) add('LIVE_STATE_MISMATCH', row.function_name + ' timeout differs from the inventory');
    if (inPlace && (row.code_size_before !== live.CodeSize || row.memory_mb !== live.MemorySize || live.Status !== 'Active' ||
      row.handler !== live.Handler)) add('LIVE_STATE_MISMATCH', row.function_name + ' fresh function configuration differs');
    const liveTriggers = (live.triggers || []).map((t) => {
      const parsed = typeof t.description === 'string' ? JSON.parse(t.description) : t.description || {};
      return { name: t.name, cron: parsed.cron };
    });
    const shape = (list) => list.map((t) => t.name + '|' + t.cron).sort();
    if (!sameSet(shape(row.triggers_before), shape(liveTriggers))) add('LIVE_STATE_MISMATCH', row.function_name + ' recorded triggers differ from the inventory');
    const liveEnv = live.live_environment_names;
    if (row.env_names_before_source === 'FUNCTION_METADATA') {
      if (!Array.isArray(liveEnv)) add('LIVE_STATE_MISMATCH', row.function_name + ' claims observed env names but the inventory has none');
      else if (inPlace ? !sameSet(row.env_names_before, liveEnv) : !row.env_names_before.every((n) => liveEnv.includes(n)))
        add('LIVE_STATE_MISMATCH', row.function_name + ' recorded env names differ from the inventory');
    } else if (row.env_names_before_source === 'DRIFT_RECORD_20261111') {
      const drift = fs.readFileSync(path.join(REPO, 'docs/V368_CORE_ONLINE_DRIFT_20261111.md'), 'utf8');
      for (const name of row.env_names_before) {
        if (!drift.includes(name)) add('LIVE_STATE_MISMATCH', row.function_name + ' env name ' + name + ' is not in the drift record');
      }
    } else if (row.env_names_before_source === 'PACKAGE_CONFIG_ONLY') {
      const declared = Object.keys(row.package_declared_env || {});
      if (!row.env_names_before.every((n) => declared.includes(n))) add('LIVE_STATE_MISMATCH', row.function_name + ' unobserved env names are not even declared by the package config');
      notes.push({ code: 'ENV_NAMES_UNOBSERVED', detail: row.function_name + ' env names come from the package config, not from function metadata' });
    } else add('SCOPE_SCHEMA_INVALID', row.function_name + ' must declare where its env names came from');
  }

  // 7. 耦合关系必须与源码里的路由表逐字一致。
  const dispatchPlan = require(path.join(REPO, 'release/writer-dispatch-plan'));
  if (!sameSet(scope.coupling.new_admin_queued, Object.keys(dispatchPlan.routes))) {
    add('SCOPE_ESCAPE', 'the queued admin targets differ from the dispatch plan');
  }
  for (const row of scope.functions) {
    const queued = Object.prototype.hasOwnProperty.call(dispatchPlan.routes, row.function_name);
    if (row.admin_queues_this !== queued) add('SCOPE_ESCAPE', row.function_name + ' misstates whether the admin queues it');
  }
  // The children map is not exported, and the sealed module must not change to
  // export it, so read the declaration straight out of the source text.
  const bootstrapSource = fs.readFileSync(path.join(REPO, 'release/writer-worker-bootstrap.js'), 'utf8');
  const childBlock = /const children = Object\.freeze\(\{([\s\S]*?)\n\}\);/.exec(bootstrapSource);
  if (!childBlock) add('SCOPE_ESCAPE', 'the declared child edges cannot be read');
  const declaredChildren = new Map();
  for (const match of (childBlock ? childBlock[1] : '').matchAll(/(\w+): Object\.freeze\(\{producer: '(\w+)'/g)) {
    declaredChildren.set(match[1], match[2]);
  }
  if (!sameSet(scope.coupling.new_admin_direct, [declaredChildren.get('adminGateway')].filter(Boolean))) {
    add('SCOPE_ESCAPE', 'the direct admin target differs from the declared child edge');
  }
  // The old admin must be a superset: it reaches every target the new one does.
  for (const target of [...scope.coupling.new_admin_queued, ...scope.coupling.new_admin_direct]) {
    if (!scope.coupling.old_admin_outbound.includes(target)) add('SCOPE_ESCAPE', 'old admin outbound is missing ' + target);
  }
  if (scope.coupling.old_admin_trigger_is_fire_and_forget !== true) add('SCOPE_ESCAPE', 'the fire-and-forget trigger must stay recorded');
  const preferred = scope.options.filter((o) => o.preferred === true);
  if (preferred.length !== 1) add('SCOPE_SCHEMA_INVALID', 'exactly one option must be marked preferred');

  // 8. The channel block must describe the code as it is, not as we hope.
  if (!scope.channel || typeof scope.channel !== 'object') add('SCOPE_SCHEMA_INVALID', 'channel block missing');
  else {
    const completionLine = /const recordCompletion = \[([^\]]*)\]\.includes\(producer\)/.exec(bootstrapSource);
    const durable = completionLine ? [...completionLine[1].matchAll(/'(\w+)'/g)].map((m) => m[1]) : null;
    if (!durable) add('SCOPE_ESCAPE', 'the durable completion producers cannot be read from the bootstrap');
    else {
      if (!sameSet(scope.channel.durable_completion_producers, durable)) add('SCOPE_ESCAPE', 'durable completion producers differ from the bootstrap');
      const everyProducerCovered = durable.length === scope.functions.length;
      if (!everyProducerCovered && !scope.channel.settle_gap) add('SCOPE_ESCAPE', 'a settle gap must be recorded while some producers carry no completion');
      if (everyProducerCovered && scope.channel.settle_gap) add('SCOPE_ESCAPE', 'the settle gap is stale: every producer now records completion');
    }
    const pathIds = (scope.channel.paths || []).map((p) => p.id);
    if (!sameSet(pathIds, ['P-A', 'P-B', 'P-C', 'P-D'])) add('SCOPE_SCHEMA_INVALID', 'the channel paths must be P-A to P-D');
    for (const path of scope.channel.paths || []) if (!path.cost) add('SCOPE_SCHEMA_INVALID', 'each channel path needs a cost');
    if (scope.channel.reachable_from_sealed_sdk !== false) add('SCOPE_ESCAPE', 'the sealed SDK does not expose an async parameter; the block must say so');
  }

  // 9. 索引必须逐字覆盖发现查询，不能只写一句"要建索引"。
  const queueModule = require(path.join(REPO, 'release/writer-dispatch-queue'));
  const pullIndex = (scope.indexes || []).find((index) => index.name === 'dispatch_pull_discovery');
  if (!pullIndex) add('INDEX_MISMATCH', 'the pull discovery index is not declared');
  else {
    const expected = [...queueModule.discoverKeys('fetchDailyData'), queueModule.cursorField];
    if (JSON.stringify(pullIndex.fields) !== JSON.stringify(expected)) {
      add('INDEX_MISMATCH', 'index fields must equal ' + expected.join(',') + ' in order');
    }
    if (pullIndex.collection !== scope.collection) add('INDEX_MISMATCH', 'index collection must be the journal collection');
    if (pullIndex.unique !== false) add('INDEX_MISMATCH', 'the discovery index must not be unique');
    if (pullIndex.auto_create !== false) add('INDEX_MISMATCH', 'indexes are never created by code');
    if (pullIndex.blocking !== true) add('INDEX_MISMATCH', 'the index gates every pull tick and must be blocking');
  }

  // 10. 前置与单元：不允许空的前置，也不允许单元漏掉函数。
  for (const p of scope.prerequisites) {
    if (!p.id || p.blocking !== true || !p.evidence) add('SCOPE_SCHEMA_INVALID', 'prerequisite rows must carry id, blocking:true and evidence');
  }
  const unitIds = scope.deploy_units.map((u) => u.id);
  for (const row of scope.functions) if (!unitIds.includes(row.deploy_unit)) add('SCOPE_SCHEMA_INVALID', row.function_name + ' names an undeclared deploy unit');
  // A create list is optional, but a removed function must be explained rather
  // than silently dropped from an earlier application.
  const withdrawn = (scope.withdrawn || []).find((w) => w.function_name === 'writerDispatchNode24');
  if (!scope.creates.length) {
    if (!withdrawn || !withdrawn.reason) add('SCOPE_SCHEMA_INVALID', 'a withdrawn host must carry its reason');
    if (scope.mode !== 'PULL_DISPATCH') add('SCOPE_SCHEMA_INVALID', 'a host-less application must declare pull dispatch');
  } else {
    const host = scope.creates.find((c) => c.function_name === 'writerDispatchNode24');
    if (!host) add('SCOPE_SCHEMA_INVALID', 'the dispatch host must be listed as a create or withdrawn');
    else if (!Array.isArray(host.blocked_by) || !host.blocked_by.length) add('SCOPE_SCHEMA_INVALID', 'the dispatch host must carry its blockers');
  }
  const notRequired = (scope.not_required || []).map((row) => row.id);
  if (notRequired.includes('P6')) {
    if (scope.prerequisites.some((row) => row.id === 'P6')) add('SCOPE_SCHEMA_INVALID', 'P6 cannot be both required and not required');
    if (!(scope.not_required.find((row) => row.id === 'P6') || {}).reason) add('SCOPE_SCHEMA_INVALID', 'a waived prerequisite needs a reason');
  }
  if (!scope.acceptance.manual_invocation || scope.acceptance.manual_invocation !== 'FORBIDDEN_AS_PROOF') add('SCOPE_SCHEMA_INVALID', 'manual invocation must not be accepted as proof');

  // 11. 不得夹带密钥材料：所有 64 位十六进制只能是包摘要或收据摘要。
  const walk = (value, at) => {
    if (typeof value === 'string') {
      if (isSha(value) && !allowedShas.has(value)) add('SECRET_MATERIAL_PRESENT', at + ' carries an unexplained 64-hex value');
      if (/^[A-Za-z0-9+/=]{40,}$/.test(value) && value !== scope.evidence_dir && isSha(value) === false && value.length >= 64 && /^[A-Za-z0-9+/=]+$/.test(value)) {
        add('SECRET_MATERIAL_PRESENT', at + ' looks like encoded key material');
      }
    } else if (Array.isArray(value)) value.forEach((v, i) => walk(v, at + '[' + i + ']'));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
      if (/^(value|secret|key_material|private_key)$/i.test(k)) add('SECRET_MATERIAL_PRESENT', at + '.' + k);
      walk(v, at + '.' + k);
    }
  };
  walk(scope, 'scope');

  const checked = rows.length * 7 + Object.keys(scope.authorization).length + scope.prerequisites.length;
  return { ok: errors.length === 0, errors, notes, checked, evidence: evidencePresent ? 'VERIFIED' : 'ABSENT_SKIPPED',
    deployment_ready: false, readiness: runtimeChanges.length ? 'BLOCKED_RUNTIME_IMMUTABLE' : 'NOT_AUTHORIZED' };
}

if (require.main === module) {
  const result = verify();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('deployment-scope: ' + (result.ok ? 'PASS' : 'FAIL') + ' (' + result.checked + ' checks, evidence ' + (result.evidence || 'n/a') + ')');
    for (const note of result.notes) console.log('NOTE ' + note.code + ' ' + note.detail);
    for (const error of result.errors) console.log('FAIL ' + error.code + ' ' + error.detail);
  }
  process.exitCode = result.ok ? 0 : 1;
}
module.exports = {verify};
