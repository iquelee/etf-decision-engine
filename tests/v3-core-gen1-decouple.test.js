'use strict';

/**
 * PR-C Gen-1 Runtime Decoupling Guard (Node 16 compatible).
 *
 * Verifies that:
 *   1. All 9 retired Tier 3 src/common/utils/gen1-*.js modules are absent.
 *   2. All 3 retired GEN1 sidecar manifests are absent.
 *   3. runDecisionEngine/index.js has zero requires/references to retired Gen-1 internals.
 *   4. build-cloudfunctions.js does not copy GEN1_* manifests into deploy packages.
 *   5. Whole-entry offline run of runDecisionEngine emits retired-safe runtime_status compatibility fields.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createHarness } = require('./fixtures/core/qualified-core-harness');

const REPO = path.join(__dirname, '..');

const RETIRED_UTILS = [
  'src/common/utils/gen1-safety-permission.js',
  'src/common/utils/gen1-rule-permission.js',
  'src/common/utils/gen1-overlay.js',
  'src/common/utils/gen1-guarded-seal.js',
  'src/common/utils/gen1-guarded-selector.js',
  'src/common/utils/gen1-shadow-eligibility.js',
  'src/common/utils/gen1-execution-boundary.js',
  'src/common/utils/gen1-economic-health.js',
  'src/common/utils/gen1-view-model.js'
];

const RETIRED_MANIFESTS = [
  'ml/manifests/GEN1_GUARDED_EFFECTIVE_FREEZE.json',
  'ml/manifests/GEN1_GUARDED_EFFECTIVE_EVIDENCE.json',
  'ml/manifests/GEN1_MODEL_SHA.json'
];

for (const rel of RETIRED_UTILS) {
  assert.strictEqual(fs.existsSync(path.join(REPO, rel)), false, 'Retired module must not exist: ' + rel);
}
for (const rel of RETIRED_MANIFESTS) {
  assert.strictEqual(fs.existsSync(path.join(REPO, rel)), false, 'Retired manifest must not exist: ' + rel);
}

const rdeSrc = fs.readFileSync(path.join(REPO, 'cloudfunctions/runDecisionEngine/index.js'), 'utf8');
const FORBIDDEN_IN_RDE = [
  'gen1-safety-permission',
  'gen1-rule-permission',
  'gen1-overlay',
  'gen1-guarded-seal',
  'gen1-guarded-selector',
  'gen1-shadow-eligibility',
  'gen1-domain-permission',
  'gen1-execution-boundary',
  'gen1-economic-health',
  'gen1-view-model',
  'GEN1_GUARDED_EFFECTIVE_',
  'GEN1_MODEL_SHA',
  'GUARDED_SOURCE_SHA256',
  'applyGen1Overlay',
  'buildCanaryCounterfactual',
  'selectGuardedResult'
];
for (const token of FORBIDDEN_IN_RDE) {
  assert.strictEqual(rdeSrc.indexOf(token), -1, 'runDecisionEngine must not reference: ' + token);
}

const buildSrc = fs.readFileSync(path.join(REPO, 'scripts/build-cloudfunctions.js'), 'utf8');
assert.strictEqual(/GEN1_/.test(buildSrc), false, 'build-cloudfunctions.js must not reference GEN1_* manifests');

(async () => {
  const harness = createHarness(path.join(REPO, 'cloudfunctions/runDecisionEngine'), {
    common: path.join(REPO, 'src/common')
  });
  const res = await harness.run();
  assert.strictEqual(res.ok, true, 'runDecisionEngine offline run must succeed: ' + (res.error || ''));
  const rsRows = harness.rows('runtime_status');
  const rs = Array.isArray(rsRows) ? rsRows.find((r) => r && r.key === 'runtime-status') : null;
  assert.ok(rs, 'runtime_status row must be written');
  assert.strictEqual(rs.gen1_authority, 'OFF', 'gen1_authority must remain OFF');
  assert.strictEqual(rs.gen1_production_write, false, 'gen1_production_write must be false');
  assert.strictEqual(rs.gen1_auto_execution, false, 'gen1_auto_execution must be false');
  assert.strictEqual(rs.ml_effective, false, 'ml_effective must be false');
  assert.strictEqual(rs.gen1_guarded_selector_source, 'BASELINE', 'gen1_guarded_selector_source must be BASELINE');
  console.log('v3-core-gen1-decouple tests passed');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
