/**
 * V3.6.2 决策核心锁升级 —— 专项测试
 *
 * 覆盖：
 *   1. 修复 `decision-v3.js::patchRunStateMachine` 漏解构 `params` 导致的
 *      `ReferenceError: params is not defined`（518880 宏驱动标的空仓特定分支）。
 *   2. `params` 从 `ctx` 解构且尊重 `v3_build_first_lot_pct` 覆盖；缺省时安全回落 `{}`。
 *   3. 非宏驱动标的 / `eligibilityOverall=allow` 对照路径保持原行为。
 *   4. V361 锁已显式升级至 V3.6.2，且锁内 `decision_v3_sha256` / `decision_sha256`
 *      与磁盘文件逐位一致（LF 归一化）。
 *
 * 运行：node tests/v362-decision-core.test.js
 * 只读测试：不写文件、不联网、不触碰 CloudBase。
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const createV3Decision = require(path.join(REPO, 'src', 'common', 'utils', 'decision-v3.js'));

const v3 = createV3Decision();

function macroCtx(overrides) {
  const base = {
    etf: { code: '518880' },
    etfProfile: {
      profile_type: 'macro_driven',
      max_position_pct: 20,
      stage_sensitivity: 0.8,
      defense_speed: 0.5,
      add_threshold_pct: 2
    },
    snapshot: { w_state: 'W3', premium_rate: 0, high_volume_decline: false, high_volume_stagnation: false },
    fundamental: { f_state: 'F3' },
    risk: { risk_flag: 'GREEN', risk_override: false },
    crowding: { premium_flag: '' },
    positions: { current_position: 0 },
    finalTarget: 10,
    gap: 6,
    eligibilityOverall: 'pause',
    addEligibility: { structure: 'pause', fund: 'ok', chase: 'ok', limit: 'ok', sector: 'ok', risk: 'ok', cooldown: 'ok', regime: 'ok' },
    addMode: '横盘加仓',
    trendStage: 'S2',
    bullModeAction: { active: false },
    params: { v3_build_first_lot_pct: 8 }
  };
  return Object.assign(base, overrides || {});
}

function trendCtx(overrides) {
  return macroCtx(Object.assign({
    etf: { code: '513310' },
    etfProfile: {
      profile_type: 'trend_driven',
      max_position_pct: 30,
      stage_sensitivity: 1.0,
      defense_speed: 0.8
    }
  }, overrides || {}));
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('1. 宏驱动 518880 空仓 + 横盘加仓 + eligibility!=allow 不再抛 ReferenceError（返回 BUILD）', () => {
  const action = v3.runStateMachine(macroCtx());
  assert.strictEqual(action, 'BUILD');
});

test('2. 尊重 ctx.params.v3_build_first_lot_pct 覆盖（20 → gap 6 < 10 回落 WAIT；8 → gap 6 >= 4 返回 BUILD）', () => {
  assert.strictEqual(v3.runStateMachine(macroCtx({ gap: 6, params: { v3_build_first_lot_pct: 20 } })), 'WAIT');
  assert.strictEqual(v3.runStateMachine(macroCtx({ gap: 6, params: { v3_build_first_lot_pct: 8 } })), 'BUILD');
});

test('3. ctx 缺 params 时安全回落 {}，按默认首仓 8% 判定（gap 6 → BUILD，gap 3 → WAIT）', () => {
  const noParams = macroCtx({ gap: 6 });
  delete noParams.params;
  assert.strictEqual(v3.runStateMachine(noParams), 'BUILD');
  const noParamsTinyGap = macroCtx({ gap: 3 });
  delete noParamsTinyGap.params;
  assert.strictEqual(v3.runStateMachine(noParamsTinyGap), 'WAIT');
});

test('4. 对照：eligibilityOverall=allow 时宏驱动与趋势驱动均返回 BUILD；趋势驱动 pause 仍回落 WAIT', () => {
  assert.strictEqual(v3.runStateMachine(macroCtx({ eligibilityOverall: 'allow' })), 'BUILD');
  assert.strictEqual(v3.runStateMachine(trendCtx({ eligibilityOverall: 'allow' })), 'BUILD');
  assert.strictEqual(v3.runStateMachine(trendCtx({ eligibilityOverall: 'pause' })), 'WAIT');
});

test('5. V361 锁已显式升级至 V3.6.3，且锁内 SHA 与磁盘文件逐位一致（LF 归一化）', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(REPO, 'ml', 'manifests', 'V361_IMMUTABLE_LOCK.json'), 'utf8'));
  assert.strictEqual(lock.engine_version, 'v3.6.3');
  const sha256lf = (rel) => crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n'), 'utf8')
    .digest('hex');
  assert.strictEqual(sha256lf('src/common/utils/decision-v3.js'), lock.decision_v3_sha256);
  assert.strictEqual(sha256lf('src/common/utils/decision.js'), lock.decision_sha256);
});

let passed = 0;
let failed = 0;
for (const t of tests) {
  try {
    t.fn();
    passed += 1;
    console.log(`  \u2713 ${t.name}`);
  } catch (e) {
    failed += 1;
    console.log(`  \u2717 ${t.name}: ${e && e.message}`);
  }
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
