'use strict';

/**
 * V3 Core Lock & Isolation Regression Guard（PR-A 从 G1-AE 抽离的非 Gen-1 生产守卫）。
 *
 * 与 tests/gen1-ge03-regression-guard.test.js 不同，本测试**不**绑定
 * scripts/gen1-production-gates.js 的 32 门身份清单，以便 PR-B 安全退场 Gen-1 专属门禁。
 *
 * 覆盖：
 *   1. verify-immutable.js 内的 V361 / GEN2 root-of-trust 锚点与磁盘文件 LF SHA-256 逐位一致
 *   2. GEN2 immutable_set 冻结条目数（8）与必需 ID 齐全
 *   3. 实跑 scripts/verify-immutable.js 返回 0 且报告「项锁定」
 *   4. decision-v3.js / decision.js 零 require gen1 或授权/许可/装饰/选择器/封印模块
 *   5. scripts/v3-production-gates.js 声明 PROD-A ~ PROD-E 且每个引用脚本均存在
 *
 * Node 16 兼容：仅使用内置 assert/fs/path/crypto/child_process。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const NODE = process.execPath;

const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const readLF = (rel) => read(rel).replace(/\r\n/g, '\n');
const exists = (rel) => fs.existsSync(path.join(REPO, rel));
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const sha256lf = (rel) => crypto.createHash('sha256')
  .update(readLF(rel), 'utf8').digest('hex');

const VI_REL = 'scripts/verify-immutable.js';
const V3_GATES_REL = 'scripts/v3-production-gates.js';

// 1. V361 / GEN2 root-of-trust 锚点校验
{
  const VI = readLF(VI_REL);
  const ROOT_ANCHORS = {
    'ml/manifests/V361_IMMUTABLE_LOCK.json':
      'eef8df9546a0f7949f77f119dfb72a6cf8659d1ac0f0a787ca2e05b98f52e6bb',
    'ml/gen2/manifests/GEN2_RULE_V2_LOCK.json':
      'd3d40f99dd3d766bd326bf11cc81dcc1168fde4d59693187f1154b2a9e7b2d9c'
  };
  for (const [lock, sha] of Object.entries(ROOT_ANCHORS)) {
    assert.ok(VI.indexOf(`{ lock: '${lock}', sha256: '${sha}' }`) >= 0,
      `root-of-trust 锚点必须原样保留：${lock}`);
    assert.strictEqual(sha256lf(lock), sha,
      `lock 文件 LF SHA-256 与预期锚点不一致：${lock}`);
  }

  // 2. GEN2 immutable_set 冻结条目数与必需 ID
  assert.ok(/const G2_FROZEN_EXPECT = 8;/.test(VI),
    'GEN2 lock 冻结条目数必须仍为 8');
  const G2_IDS = [
    'bundle', 'js_implementation', 'python_rule', 'python_candidate',
    'python_defense', 'python_role_thresholds', 'python_selection_scores', 'python_regime'
  ];
  for (const id of G2_IDS) {
    assert.ok(new RegExp(`'${id}'`).test(VI),
      `immutable_set 必需 id 不得删除：${id}`);
  }
}

// 3. 实跑 verify-immutable.js
{
  const r = spawnSync(NODE, [path.join(REPO, VI_REL)], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'scripts/verify-immutable.js 必须整体 PASS');
  assert.ok(/项锁定/.test(r.stdout || ''),
    'verify-immutable.js 输出必须包含「项锁定」摘要');
}

// 4. V3 决策核心隔离：零 require gen1 / 授权 / 许可 / 装饰 / 选择器 / 封印模块
{
  for (const f of ['src/common/utils/decision-v3.js', 'src/common/utils/decision.js']) {
    const reqs = [...codeOnly(read(f)).matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
    assert.ok(reqs.length > 0, `${f} 必须存在 require`);
    assert.ok(!reqs.some((s) => /gen1/i.test(s)),
      `${f} 不得 require 任何 gen1-* 模块`);
    assert.ok(!reqs.some((s) => /authority|permission|overlay|selector|eligibilit|seal/i.test(s)),
      `${f} 不得依赖授权 / 许可 / 装饰 / 选择器 / 封印模块`);
  }
}

// 5. v3-production-gates.js 门禁身份与脚本存在性
{
  const REQUIRED_IDS = ['PROD-A', 'PROD-B', 'PROD-C', 'PROD-D', 'PROD-E'];
  const src = read(V3_GATES_REL);
  const pairs = [...src.matchAll(
    /\{ id: '(PROD-[A-Z]+)', name: '([^']*)', script: '([^']*)' \}/g
  )].map((m) => ({ id: m[1], name: m[2], script: m[3] }));
  assert.deepStrictEqual(pairs.map((p) => p.id), REQUIRED_IDS,
    'v3-production-gates.js 必须按序声明 PROD-A ~ PROD-E');
  for (const p of pairs) {
    assert.ok(exists(p.script), `门禁脚本必须存在：${p.script}（${p.id}）`);
    assert.ok(String(p.name).length > 0, `${p.id} 必须有 name`);
  }
}

console.log('v3 core lock & isolation regression guard tests passed（V361/GEN2 root anchors / 8 frozen IDs / verify-immutable / core isolation / PROD-A~E）');
