'use strict';
// The deployment application must stay a restatement of sealed facts. Every
// mutation below changes exactly one claim and must be rejected by name.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {verify} = require('../scripts/verify-deployment-scope');

const REPO = path.join(__dirname, '..');
const SCOPE = path.join(REPO, 'release/runtime24-writer-core-deployment-scope.json');

function codes(result) {
  return result.errors.map((error) => error.code);
}

function mutate(change) {
  const copy = JSON.parse(fs.readFileSync(SCOPE, 'utf8'));
  change(copy);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writer-scope-'));
  const file = path.join(dir, 'scope.json');
  fs.writeFileSync(file, JSON.stringify(copy, null, 2));
  try {
    return verify({scopePath: file, ignoreEvidence: true});
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function main() {
  let cases = 0;
  const scope = JSON.parse(fs.readFileSync(SCOPE, 'utf8'));
  const evidenceExists = typeof scope.evidence_dir === 'string' && fs.existsSync(scope.evidence_dir);
  const allowAbsentEvidence = process.env.ETF_TEST_EVIDENCE_MODE === 'portable' && !evidenceExists;
  const baseline = verify();
  assert(baseline.ok, 'the committed application must verify: ' + JSON.stringify(baseline.errors));
  assert.strictEqual(
    baseline.evidence,
    allowAbsentEvidence ? 'ABSENT_SKIPPED' : 'VERIFIED',
    allowAbsentEvidence
      ? 'portable mode with absent evidence_dir must report ABSENT_SKIPPED'
      : 'the sealed zips must be re-read locally'
  );
  cases += 1;
  assert.strictEqual(scope.functions.length, 7);
  assert.deepStrictEqual(scope.functions.map((row) => row.function_name).sort(),
    ['adminGateway', 'extractFundamental', 'fetchDailyData', 'fetchFundamentalNews', 'fetchRealtimeData',
      'materializeIndicators', 'runDecisionEngine']);
  assert.strictEqual(scope.mode, 'PULL_DISPATCH');
  assert.strictEqual(scope.timer_profile, 'cloudbase-core-v1');
  assert.strictEqual(scope.deployment_profile, 'core-in-place-v1');
  assert(!baseline.notes.some(n => n.code === 'ENTRY_FUNCTION_NAME_MISMATCH'), 'the new seal binds existing function names');
  assert.strictEqual(baseline.deployment_ready, false);
  assert.strictEqual(baseline.readiness, 'BLOCKED_RUNTIME_IMMUTABLE');
  assert(baseline.notes.some(n => n.code === 'RUNTIME_IMMUTABLE_REQUIRES_MIGRATION'));
  assert.strictEqual(scope.creates.length, 0, 'pull mode creates no host');
  assert.strictEqual(scope.withdrawn[0].function_name, 'writerDispatchNode24');
  cases += 1;

  // Every claim of authority is a failure, including a receipt that claims it.
  let result = mutate((copy) => { copy.authorization.deployment = true; });
  assert(codes(result).includes('AUTHORIZATION_CLAIMED'), 'a granted authorization must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.counters.cloud_mutations = 1; });
  assert(codes(result).includes('AUTHORIZATION_CLAIMED'), 'a non-zero counter must be rejected');
  cases += 1;

  // Package identity cannot drift from the seal.
  result = mutate((copy) => { copy.functions[0].zip_sha256 = 'f'.repeat(64); });
  assert(codes(result).includes('PACKAGE_MISMATCH'), 'a rewritten zip digest must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions[0].file_count += 1; });
  assert(codes(result).includes('PACKAGE_MISMATCH'), 'a rewritten file count must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions[0].source_commit = 'e'.repeat(40); });
  assert(codes(result).includes('PACKAGE_MISMATCH'), 'a rewritten source commit must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions[0].runtime_after = 'Nodejs16.13'; });
  assert(codes(result).includes('PACKAGE_MISMATCH'), 'a runtime that is not 24.11 must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.receipt.sha256 = 'a'.repeat(64); });
  assert(codes(result).includes('RECEIPT_MISMATCH'), 'a receipt digest that does not match the file must be rejected');
  cases += 1;

  // Local evidence: bytes and in-package config are re-read, not trusted.
  const withEvidence = (() => {
    const copy = JSON.parse(fs.readFileSync(SCOPE, 'utf8'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writer-scope-'));
    if (allowAbsentEvidence) {
      const evDir = path.join(dir, 'evidence');
      for (const row of copy.functions) {
        const pkgDir = path.join(evDir, row.group, row.package);
        fs.mkdirSync(pkgDir, {recursive: true});
        fs.writeFileSync(path.join(evDir, row.group, row.package + '.zip'), Buffer.alloc(row.zip_bytes));
        fs.writeFileSync(path.join(pkgDir, 'config.json'), JSON.stringify({
          timeout: row.timeout_seconds,
          triggers: Array(row.package_declared_triggers).fill({})
        }));
        fs.writeFileSync(path.join(pkgDir, 'SOURCE_IDENTITY.json'), JSON.stringify({
          deployment_profile: copy.deployment_profile,
          physical_function_name: row.physical_function_name,
          signed_target: row.signed_target,
          source_commit: copy.source_commit
        }));
        fs.writeFileSync(path.join(pkgDir, 'index.js'), "deployment: 'core-in-place-v1'");
      }
      copy.evidence_dir = evDir;
    }
    copy.functions[1].zip_bytes += 1;
    const file = path.join(dir, 'scope.json');
    fs.writeFileSync(file, JSON.stringify(copy));
    try { return verify({scopePath: file}); } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  })();
  assert(withEvidence.errors.some((error) => error.code === 'PACKAGE_BYTES_MISMATCH'), 'zip bytes must be re-read from the seal');
  cases += 1;

  // Scope boundary: no Gen-1/Gen-2 or probe function may enter the change set.
  result = mutate((copy) => {
    copy.functions.push({...copy.functions[0], function_name: 'runGen1ShadowEod'});
  });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'a Gen-1 function must be rejected');
  cases += 1;
  result = mutate((copy) => {
    copy.functions.push({...copy.functions[0], function_name: 'gen1CosProbe'});
  });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'a gen1 probe must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions.pop(); });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'a missing Core writer must be rejected');
  cases += 1;

  // Keys and triggers are derived, never invented.
  result = mutate(copy => { copy.runtime_migration.direct_update_allowed = true; });
  assert(codes(result).includes('SCOPE_SCHEMA_INVALID'));cases += 1;
  result = mutate(copy => { copy.prerequisites = copy.prerequisites.filter(p => p.id !== 'P9'); });
  assert(codes(result).includes('SCOPE_SCHEMA_INVALID'));cases += 1;
  result = mutate(copy => { copy.timer_profile = 'marked-v1'; });
  assert(codes(result).includes('TRIGGER_SET_MISMATCH'));cases += 1;
  result = mutate(copy => { copy.deployment_profile = 'candidate-node24-v1'; });
  assert(codes(result).includes('PACKAGE_MISMATCH'));cases += 1;
  result = mutate(copy => { copy.functions[0].physical_function_name += 'Node24'; });
  assert(codes(result).includes('PACKAGE_MISMATCH'));cases += 1;
  result = mutate(copy => { copy.functions[0].signed_target = copy.functions[0].function_name; });
  assert(codes(result).includes('PACKAGE_MISMATCH'));cases += 1;
  result = mutate(copy => { copy.preflight.sha256 = '0'.repeat(64); });
  assert(codes(result).includes('EVIDENCE_MISMATCH'));cases += 1;
  result = mutate(copy => { copy.preflight.path = '../unbound.json'; });
  assert(codes(result).includes('EVIDENCE_MISMATCH'));cases += 1;
  result = mutate(copy => { copy.functions[0].env_names_before.pop(); });
  assert(codes(result).includes('LIVE_STATE_MISMATCH'));cases += 1;
  result = mutate((copy) => { copy.functions[1].keys_required.push('WRITER_EXTRA_KEY_HEX'); });
  assert(codes(result).includes('KEY_SET_MISMATCH'), 'an invented signing key must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions[1].triggers_after[0].message = 'writer-root-timer-v2'; });
  assert(codes(result).includes('TRIGGER_SET_MISMATCH'), 'a different timer message must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions[1].triggers_after[0].cron = '0 0 23 * * 1-5 *'; });
  assert(codes(result).includes('TRIGGER_SET_MISMATCH'), 'a different cron must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.functions[1].triggers_before[0].cron = '0 0 21 * * 1-5 *'; });
  assert(codes(result).includes('LIVE_STATE_MISMATCH'), 'a rewritten live schedule must be rejected');
  cases += 1;

  // No key material, and no unexplained digest.
  result = mutate((copy) => { copy.rollback.leaked = 'b'.repeat(64); });
  assert(codes(result).includes('SECRET_MATERIAL_PRESENT'), 'an unexplained 64-hex value must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.rollback.secret = 'anything'; });
  assert(codes(result).includes('SECRET_MATERIAL_PRESENT'), 'a secret-shaped field must be rejected');
  cases += 1;

  // The coupling must match the dispatch plan and the declared child edges.
  result = mutate((copy) => { copy.coupling.new_admin_queued.pop(); });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'a shortened queued target list must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.coupling.new_admin_direct = []; });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'a missing direct admin edge must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.coupling.old_admin_outbound = copy.coupling.old_admin_outbound.filter((n) => n !== 'fetchRealtimeData'); });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'an old admin outbound list that drops a target must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.coupling.old_admin_trigger_is_fire_and_forget = false; });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'hiding the fire-and-forget trigger must be rejected');
  cases += 1;

  // The channel block must describe the code as it is.
  result = mutate((copy) => { copy.channel.durable_completion_producers.pop(); });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'a shrunken completion set must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.channel.settle_gap = ''; });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'hiding the settle gap must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.channel.reachable_from_sealed_sdk = true; });
  assert(codes(result).includes('SCOPE_ESCAPE'), 'claiming the sealed SDK can request async must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.channel.paths.pop(); });
  assert(codes(result).includes('SCOPE_SCHEMA_INVALID'), 'a missing channel path must be rejected');
  cases += 1;

  // The index must match the discovery query field for field.
  result = mutate((copy) => { copy.indexes[0].fields = ['target', 'state', 'job_id']; });
  assert(codes(result).includes('INDEX_MISMATCH'), 'an index that does not cover the query must be rejected');
  cases += 1;
  result = mutate((copy) => { copy.indexes[0].auto_create = true; });
  assert(codes(result).includes('INDEX_MISMATCH'), 'an index created by code must be rejected');
  cases += 1;

  // The host may never look deployable while the async channel is missing.
  result = mutate((copy) => { copy.withdrawn = []; });
  assert(codes(result).includes('SCOPE_SCHEMA_INVALID'), 'a vanished host must be explained, not dropped');
  cases += 1;
  result = mutate((copy) => { copy.acceptance.manual_invocation = 'ALLOWED'; });
  assert(codes(result).includes('SCOPE_SCHEMA_INVALID'), 'manual invocation must not become proof');
  cases += 1;

  // Absent evidence degrades two checks to a note, never to a silent pass.
  const skipped = verify({ignoreEvidence: true});
  assert(skipped.ok && skipped.evidence === 'ABSENT_SKIPPED');
  assert(skipped.notes.some((note) => note.code === 'EVIDENCE_ABSENT_SKIPPED'));
  cases += 1;

  console.log(JSON.stringify({status: 'PASS_DEPLOYMENT_SCOPE_APPLICATION', cases,
    functions: scope.functions.length, creates: scope.creates.length, withdrawn: scope.withdrawn.length,
    prerequisites: scope.prerequisites.length, deploy_units: scope.deploy_units.length,
    evidence: baseline.evidence, authorization: 'ALL_FALSE', cloud_calls: 0, network_attempts: 0}));
}

if (require.main === module) try { main(); } catch (error) { console.error(error); process.exitCode = 1; }
