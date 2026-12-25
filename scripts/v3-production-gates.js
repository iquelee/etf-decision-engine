#!/usr/bin/env node
/**
 * V3 Production Gates（PR-A 门禁拆分）。
 *
 * 从 scripts/gen1-production-gates.js 的 32 门中剥离出的 5 项非 Gen-1 专属生产门禁：
 *   PROD-A Immutable SHA Locks (V361 / GEN2 / Root Anchors)  原 G1-A
 *   PROD-B Schema/Collections Parity                         原 G1-S
 *   PROD-C Benchmark Pipeline (510300 Lane)                  原 G1-T
 *   PROD-D Daily Data Finality & Lane Execution              原 G1-U
 *   PROD-E V3 Core Lock & Isolation Regression Guard         从 G1-AE 抽离的非 Gen-1 部分
 *
 * 用法：node scripts/v3-production-gates.js
 * 任何一门失败 → exit 1。
 */
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const NODE = process.execPath;

const GATES = [
  { id: 'PROD-A', name: 'Immutable SHA Locks (V361 / GEN2 / Root Anchors)', script: 'scripts/verify-immutable.js' },
  { id: 'PROD-B', name: 'Schema/Collections Parity', script: 'tests/schema-collections-parity.test.js' },
  { id: 'PROD-C', name: 'Benchmark Pipeline (510300 Lane)', script: 'tests/gen1-benchmark-pipeline.test.js' },
  { id: 'PROD-D', name: 'Daily Data Finality & Lane Execution', script: 'tests/gen1-daily-finality.test.js' },
  { id: 'PROD-E', name: 'V3 Core Lock & Isolation Regression Guard', script: 'tests/v3-core-lock-regression.test.js' }
];

function main() {
  console.log('\n== V3 Production Gates（PROD-A ~ PROD-E）==');
  let failed = 0;
  const rows = [];
  for (const gate of GATES) {
    const r = spawnSync(NODE, [path.join(REPO, gate.script)], { cwd: REPO, encoding: 'utf8' });
    const ok = r.status === 0;
    if (!ok) failed += 1;
    rows.push({ gate, ok, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() });
  }
  for (const row of rows) {
    const mark = row.ok ? 'PASS' : 'FAIL';
    console.log(`  [${mark}] ${row.gate.id} ${row.gate.name}`);
    if (!row.ok) {
      const detail = (row.err || row.out).split('\n').slice(-4).join(' | ').slice(0, 240);
      if (detail) console.log(`         ${detail}`);
    }
  }
  const passed = GATES.length - failed;
  console.log(`\n=== V3 Production Gates：${passed}/${GATES.length} 通过 ===`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main();
