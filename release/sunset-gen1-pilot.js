#!/usr/bin/env node
/**
 * Gen-1 正式试运行（gen1-formal-pilot-20261201）可审计退场与回滚脚本。
 *
 * 设计约束（fail-closed）：
 *   1. 默认 / `--dry-run`：仅只读查询线上 `param_config` / `runtime_status` / `gen1_health_state`，
 *      计算精确变更清单并调用真实 `gen1-authority.resolveAuthority()` 模拟退场后权限，绝不写库。
 *   2. `--apply`：必须同时显式传入 `--confirm-sunset`；执行写库前必先落盘 `before` 快照，
 *      写库后立即二次读回校验，并断言 `resolveAuthority(after).gen1_authority === 'OFF'`。
 *   3. `--rollback`：必须显式传入 `--from-snapshot=<path> --confirm-rollback`，按快照精确恢复。
 *   4. 保留审计键（`ml_execution_enabled` / `ml_gen1_frozen` / `ml_challenger_model_id` /
 *      `ml_shadow_bundle_id` 等），只关闭开关与权限档位。
 *
 * 用法：
 *   node release/sunset-gen1-pilot.js --dry-run
 *   node release/sunset-gen1-pilot.js --apply --confirm-sunset [--snapshot-out=<path>]
 *   node release/sunset-gen1-pilot.js --rollback --from-snapshot=<path> --confirm-rollback
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveAuthority } = require('../src/common/utils/gen1-authority');

const REPO = path.resolve(__dirname, '..');
const DEFAULT_ENV_ID = process.env.TCB_ENV_ID || 'tradingview-etf-d0fa42yy57cbc11b';
const DEFAULT_SNAPSHOT_DIR = path.join(REPO, 'outputs', 'gen1-sunset');

const SUNSET_CATEGORY = 'Gen-1-Sunset';

const SUNSET_TARGET_PARAMS = Object.freeze({
  gen1_authority: {
    value: 'OFF',
    description: 'Gen-1 权限档位：OFF（2026-12-15 试运行有序退场，纯 V3.6.1）'
  },
  ml_shadow_observe: {
    value: false,
    description: '关闭 Gen-1 EOD 观察总闸'
  },
  ml_advisory_enabled: {
    value: false,
    description: '关闭 Gen-1 Advisory 建议总闸'
  },
  ml_fast_path_enabled: {
    value: false,
    description: '关闭 Gen-1 S2->S4 快速路径建议'
  },
  config_version: {
    value: '2026-12-15-gen1-pilot-sunset',
    description: 'Gen-1 正式试运行退场配置戳'
  }
});

const PRESERVED_AUDIT_KEYS = Object.freeze([
  'ml_execution_enabled',
  'ml_gen1_frozen',
  'ml_challenger_model_id',
  'ml_shadow_bundle_id',
  'v3_shadow_enabled',
  'v3_6_1_shadow'
]);

function unwrapExtJson(val) {
  if (val == null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(unwrapExtJson);
  if (Object.prototype.hasOwnProperty.call(val, '$numberDouble')) return Number(val.$numberDouble);
  if (Object.prototype.hasOwnProperty.call(val, '$numberInt')) return Number(val.$numberInt);
  if (Object.prototype.hasOwnProperty.call(val, '$numberLong')) return Number(val.$numberLong);
  if (Object.prototype.hasOwnProperty.call(val, '$date')) {
    const raw = val.$date;
    if (raw && typeof raw === 'object' && Object.prototype.hasOwnProperty.call(raw, '$numberLong')) {
      return new Date(Number(raw.$numberLong)).toISOString();
    }
    return String(raw);
  }
  const out = {};
  const keys = Object.keys(val);
  for (let i = 0; i < keys.length; i++) {
    out[keys[i]] = unwrapExtJson(val[keys[i]]);
  }
  return out;
}

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  let hasDryRun = false;
  let hasApply = false;
  let hasRollback = false;
  let confirmSunset = false;
  let confirmRollback = false;
  let snapshotOut = null;
  let fromSnapshot = null;
  let envId = DEFAULT_ENV_ID;
  let jsonOut = false;

  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--dry-run') hasDryRun = true;
    else if (a === '--apply') hasApply = true;
    else if (a === '--rollback') hasRollback = true;
    else if (a === '--confirm-sunset') confirmSunset = true;
    else if (a === '--confirm-rollback') confirmRollback = true;
    else if (a === '--json') jsonOut = true;
    else if (a.indexOf('--snapshot-out=') === 0) snapshotOut = a.slice('--snapshot-out='.length).trim();
    else if (a.indexOf('--from-snapshot=') === 0) fromSnapshot = a.slice('--from-snapshot='.length).trim();
    else if (a.indexOf('--env=') === 0) envId = a.slice('--env='.length).trim();
  }

  const modeCount = (hasDryRun ? 1 : 0) + (hasApply ? 1 : 0) + (hasRollback ? 1 : 0);
  if (modeCount > 1) {
    throw new Error('互斥参数错误：--dry-run / --apply / --rollback 仅可择一指定');
  }

  let mode = 'dry-run';
  if (hasApply) mode = 'apply';
  else if (hasRollback) mode = 'rollback';

  if (mode === 'apply' && !confirmSunset) {
    throw new Error('拒绝写库：--apply 必须显式传入 --confirm-sunset 确认参数');
  }
  if (mode === 'rollback' && (!fromSnapshot || !confirmRollback)) {
    throw new Error('拒绝回滚：--rollback 必须同时传入 --from-snapshot=<path> 与 --confirm-rollback');
  }

  return {
    mode,
    confirmSunset,
    confirmRollback,
    snapshotOut,
    fromSnapshot,
    envId,
    jsonOut
  };
}

function resolveTcbCliPath() {
  const candidates = [];
  if (process.env.TCB_CLI_PATH) candidates.push(process.env.TCB_CLI_PATH);
  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (home) {
    candidates.push(path.join(home, '.npm-global', 'node_modules', '@cloudbase', 'cli', 'dist', 'standalone', 'cli.js'));
  }
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@cloudbase', 'cli', 'dist', 'standalone', 'cli.js'));
  }
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i] && fs.existsSync(candidates[i])) return candidates[i];
  }
  return null;
}

function execTcbMgo(envId, mgoCommands) {
  const cliJs = resolveTcbCliPath();
  const cmdStr = JSON.stringify(mgoCommands);
  const args = ['db', 'nosql', 'execute', '-e', envId, '--json', '--command', cmdStr];
  const res = cliJs
    ? spawnSync(process.execPath, [cliJs].concat(args), { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })
    : spawnSync('tcb', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, shell: process.platform === 'win32' });

  if (res.error) {
    throw new Error(`CloudBase CLI 执行失败: ${res.error.message}`);
  }
  const raw = (res.stdout || '') + (res.stderr || '');
  const idx = raw.indexOf('{');
  if (idx < 0) {
    throw new Error(`CloudBase CLI 未返回 JSON（status=${res.status}）: ${raw.slice(0, 300)}`);
  }
  const parsed = JSON.parse(raw.slice(idx));
  if (parsed.error) {
    throw new Error(`CloudBase 命令报错: ${parsed.error.message || JSON.stringify(parsed.error)}`);
  }
  return parsed;
}

function createTcbTransport(envId) {
  return {
    query(collection, filter, limit) {
      const lim = limit != null ? limit : 200;
      const parsed = execTcbMgo(envId, [{
        TableName: collection,
        CommandType: 'QUERY',
        Command: JSON.stringify({ find: collection, filter: filter || {}, limit: lim })
      }]);
      const docs = (parsed.data && parsed.data.results && parsed.data.results[0]) || [];
      return docs.map((d) => unwrapExtJson(typeof d === 'string' ? JSON.parse(d) : d));
    },
    updateParam(key, docSet) {
      return execTcbMgo(envId, [{
        TableName: 'param_config',
        CommandType: 'UPDATE',
        Command: JSON.stringify({
          update: 'param_config',
          updates: [{ q: { key }, u: { $set: docSet } }]
        })
      }]);
    },
    insertParam(doc) {
      return execTcbMgo(envId, [{
        TableName: 'param_config',
        CommandType: 'INSERT',
        Command: JSON.stringify({
          insert: 'param_config',
          documents: [doc]
        })
      }]);
    }
  };
}

function extractParamValue(doc) {
  if (!doc) return undefined;
  const unwrapped = unwrapExtJson(doc);
  if (unwrapped.value && typeof unwrapped.value === 'object' && Object.prototype.hasOwnProperty.call(unwrapped.value, 'v')) {
    return unwrapped.value.v;
  }
  return unwrapped.value;
}

function extractParamMap(docs) {
  const byKey = {};
  const values = {};
  const list = Array.isArray(docs) ? docs : [];
  for (let i = 0; i < list.length; i++) {
    const doc = unwrapExtJson(list[i]);
    if (!doc || !doc.key) continue;
    byKey[doc.key] = doc;
    values[doc.key] = extractParamValue(doc);
  }
  return { byKey, values };
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildSunsetPlan(paramDocs, nowIso) {
  const ts = nowIso || new Date().toISOString();
  const { byKey, values } = extractParamMap(paramDocs);
  const targetKeys = Object.keys(SUNSET_TARGET_PARAMS);
  const operations = [];
  const beforeSnapshot = {
    captured_at: ts,
    target_keys: targetKeys,
    docs: {},
    preserved: {}
  };

  for (let i = 0; i < targetKeys.length; i++) {
    const key = targetKeys[i];
    const spec = SUNSET_TARGET_PARAMS[key];
    const existing = byKey[key] || null;
    const oldVal = existing ? extractParamValue(existing) : undefined;
    const oldVersion = existing && Number.isFinite(Number(existing.version)) ? Number(existing.version) : 0;

    beforeSnapshot.docs[key] = existing
      ? {
          existed: true,
          key,
          value: oldVal,
          description: existing.description || null,
          category: existing.category || null,
          version: oldVersion,
          updated_at: existing.updated_at || null
        }
      : { existed: false, key };

    if (!existing) {
      operations.push({
        op: 'insert',
        key,
        before: null,
        after: spec.value,
        payload: {
          key,
          value: { v: spec.value },
          description: spec.description,
          category: SUNSET_CATEGORY,
          version: 1,
          updated_at: ts
        }
      });
    } else if (!sameValue(oldVal, spec.value)) {
      operations.push({
        op: 'update',
        key,
        before: oldVal,
        after: spec.value,
        payload: {
          value: { v: spec.value },
          description: spec.description,
          category: SUNSET_CATEGORY,
          version: oldVersion + 1,
          updated_at: ts
        }
      });
    } else {
      operations.push({
        op: 'noop',
        key,
        before: oldVal,
        after: spec.value,
        payload: null
      });
    }
  }

  for (let i = 0; i < PRESERVED_AUDIT_KEYS.length; i++) {
    const pk = PRESERVED_AUDIT_KEYS[i];
    beforeSnapshot.preserved[pk] = Object.prototype.hasOwnProperty.call(values, pk) ? values[pk] : null;
  }

  const simulatedAfterValues = Object.assign({}, values);
  for (let i = 0; i < targetKeys.length; i++) {
    const key = targetKeys[i];
    simulatedAfterValues[key] = SUNSET_TARGET_PARAMS[key].value;
  }

  const beforeAuthority = resolveAuthority(values);
  const afterAuthority = resolveAuthority(simulatedAfterValues);
  const pendingWrites = operations.filter((o) => o.op !== 'noop');

  return {
    operations,
    pending_writes: pendingWrites,
    before_snapshot: beforeSnapshot,
    before_authority: beforeAuthority,
    simulated_after_authority: afterAuthority
  };
}

function verifyPostSunsetAuthority(paramDocs) {
  const { values } = extractParamMap(paramDocs);
  const targetKeys = Object.keys(SUNSET_TARGET_PARAMS);
  const mismatches = [];
  for (let i = 0; i < targetKeys.length; i++) {
    const key = targetKeys[i];
    const expected = SUNSET_TARGET_PARAMS[key].value;
    if (!sameValue(values[key], expected)) {
      mismatches.push({ key, expected, actual: values[key] });
    }
  }
  const auth = resolveAuthority(values);
  const ok = mismatches.length === 0
    && auth.gen1_authority === 'OFF'
    && auth.observe_enabled === false
    && auth.production_write === false
    && auth.auto_execution === false;
  return { ok, mismatches, authority: auth, values };
}

function buildRollbackPlan(snapshot, currentParamDocs, nowIso) {
  if (!snapshot || !snapshot.docs || typeof snapshot.docs !== 'object') {
    throw new Error('无效快照格式：缺少 docs 字段');
  }
  const ts = nowIso || new Date().toISOString();
  const { byKey } = extractParamMap(currentParamDocs);
  const keys = Object.keys(snapshot.docs);
  const operations = [];

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const snapEntry = snapshot.docs[key];
    const curDoc = byKey[key] || null;
    const curVer = curDoc && Number.isFinite(Number(curDoc.version)) ? Number(curDoc.version) : 0;

    if (!snapEntry || !snapEntry.existed) {
      operations.push({
        op: 'skip_not_previously_present',
        key,
        before: curDoc ? extractParamValue(curDoc) : null,
        after: null,
        payload: null
      });
      continue;
    }

    const curVal = curDoc ? extractParamValue(curDoc) : undefined;
    if (curDoc && sameValue(curVal, snapEntry.value)) {
      operations.push({ op: 'noop', key, before: curVal, after: snapEntry.value, payload: null });
      continue;
    }

    if (curDoc) {
      operations.push({
        op: 'update',
        key,
        before: curVal,
        after: snapEntry.value,
        payload: {
          value: { v: snapEntry.value },
          description: snapEntry.description || key,
          category: snapEntry.category || 'Gen-1-Advisory',
          version: curVer + 1,
          updated_at: ts
        }
      });
    } else {
      operations.push({
        op: 'insert',
        key,
        before: null,
        after: snapEntry.value,
        payload: {
          key,
          value: { v: snapEntry.value },
          description: snapEntry.description || key,
          category: snapEntry.category || 'Gen-1-Advisory',
          version: 1,
          updated_at: ts
        }
      });
    }
  }

  return {
    operations,
    pending_writes: operations.filter((o) => o.op === 'update' || o.op === 'insert')
  };
}

function defaultSnapshotPath(nowIso) {
  const stamp = (nowIso || new Date().toISOString()).replace(/[:.]/g, '-');
  return path.join(DEFAULT_SNAPSHOT_DIR, `param_config_before_${stamp}.json`);
}

function runSunset(options, transport) {
  const opts = options || parseArgs(process.argv.slice(2));
  const nowIso = opts.nowIso || new Date().toISOString();
  const client = transport || createTcbTransport(opts.envId || DEFAULT_ENV_ID);

  if (opts.mode === 'rollback') {
    const snapAbs = path.isAbsolute(opts.fromSnapshot)
      ? opts.fromSnapshot
      : path.resolve(process.cwd(), opts.fromSnapshot);
    const snapshot = JSON.parse(fs.readFileSync(snapAbs, 'utf8'));
    const curParams = client.query('param_config', {}, 200);
    const rbPlan = buildRollbackPlan(snapshot, curParams, nowIso);
    for (let i = 0; i < rbPlan.pending_writes.length; i++) {
      const w = rbPlan.pending_writes[i];
      if (w.op === 'update') client.updateParam(w.key, w.payload);
      else if (w.op === 'insert') client.insertParam(w.payload);
    }
    const afterParams = client.query('param_config', {}, 200);
    const { values: afterValues } = extractParamMap(afterParams);
    const afterAuth = resolveAuthority(afterValues);
    return {
      mode: 'rollback',
      env_id: opts.envId || DEFAULT_ENV_ID,
      snapshot_path: snapAbs,
      operations: rbPlan.operations,
      writes_executed: rbPlan.pending_writes.length,
      after_authority: afterAuth
    };
  }

  const paramDocs = client.query('param_config', {}, 200);
  const runtimeDocs = client.query('runtime_status', {}, 5);
  const healthDocs = client.query('gen1_health_state', {}, 5);
  const plan = buildSunsetPlan(paramDocs, nowIso);

  const summary = {
    mode: opts.mode,
    env_id: opts.envId || DEFAULT_ENV_ID,
    captured_at: nowIso,
    runtime_status_sample: runtimeDocs[0]
      ? {
          trade_date: runtimeDocs[0].expected_trade_date || runtimeDocs[0].trade_date || null,
          gen1_authority: runtimeDocs[0].gen1_authority || null,
          gen1_formal_pilot_day: runtimeDocs[0].gen1_formal_pilot && runtimeDocs[0].gen1_formal_pilot.trading_day,
          gen1_formal_pilot_adoptions: runtimeDocs[0].gen1_formal_pilot && runtimeDocs[0].gen1_formal_pilot.published_adoptions
        }
      : null,
    gen1_health_sample: healthDocs[0]
      ? {
          current_health: healthDocs[0].current_health || null,
          runtime_data_health: healthDocs[0].runtime_data_health || null,
          economic_health: healthDocs[0].economic_health || null
        }
      : null,
    before_authority: plan.before_authority,
    simulated_after_authority: plan.simulated_after_authority,
    preserved_audit_keys: plan.before_snapshot.preserved,
    operations: plan.operations,
    writes_executed: 0,
    snapshot_path: null,
    post_apply_verification: null
  };

  if (opts.mode === 'dry-run') {
    return summary;
  }

  // --apply --confirm-sunset
  const snapPath = opts.snapshotOut
    ? (path.isAbsolute(opts.snapshotOut) ? opts.snapshotOut : path.resolve(process.cwd(), opts.snapshotOut))
    : defaultSnapshotPath(nowIso);
  fs.mkdirSync(path.dirname(snapPath), { recursive: true });
  fs.writeFileSync(snapPath, JSON.stringify(plan.before_snapshot, null, 2) + '\n', 'utf8');
  summary.snapshot_path = snapPath;

  for (let i = 0; i < plan.pending_writes.length; i++) {
    const w = plan.pending_writes[i];
    if (w.op === 'update') client.updateParam(w.key, w.payload);
    else if (w.op === 'insert') client.insertParam(w.payload);
  }
  summary.writes_executed = plan.pending_writes.length;

  const afterDocs = client.query('param_config', {}, 200);
  const check = verifyPostSunsetAuthority(afterDocs);
  summary.post_apply_verification = check;
  if (!check.ok) {
    throw new Error(`写后二次校验失败: ${JSON.stringify(check.mismatches)} authority=${check.authority.gen1_authority}`);
  }
  return summary;
}

function formatHumanReport(res) {
  const lines = [];
  lines.push(`=== Gen-1 Pilot Sunset [${res.mode.toUpperCase()}] (env=${res.env_id}) ===`);
  if (res.runtime_status_sample) {
    lines.push(`runtime_status: trade_date=${res.runtime_status_sample.trade_date} | gen1_authority=${res.runtime_status_sample.gen1_authority} | pilot_day=${res.runtime_status_sample.gen1_formal_pilot_day} | adoptions=${res.runtime_status_sample.gen1_formal_pilot_adoptions}`);
  }
  if (res.gen1_health_sample) {
    lines.push(`gen1_health_state: health=${res.gen1_health_sample.current_health} | data=${res.gen1_health_sample.runtime_data_health} | economic=${res.gen1_health_sample.economic_health}`);
  }
  if (res.before_authority) {
    lines.push(`authority(before): ${res.before_authority.gen1_authority} (${res.before_authority.label}) | observe=${res.before_authority.observe_enabled}`);
  }
  if (res.simulated_after_authority) {
    lines.push(`authority(after) : ${res.simulated_after_authority.gen1_authority} (${res.simulated_after_authority.label}) | observe=${res.simulated_after_authority.observe_enabled}`);
  }
  if (res.preserved_audit_keys) {
    lines.push(`preserved_keys   : ${JSON.stringify(res.preserved_audit_keys)}`);
  }
  lines.push('--- param_config diff ---');
  for (let i = 0; i < res.operations.length; i++) {
    const op = res.operations[i];
    lines.push(`  [${op.op.toUpperCase()}] ${op.key}: ${JSON.stringify(op.before)} -> ${JSON.stringify(op.after)}`);
  }
  lines.push(`writes_executed=${res.writes_executed}${res.snapshot_path ? ` | snapshot=${res.snapshot_path}` : ''}`);
  if (res.post_apply_verification) {
    lines.push(`post_apply_verification: ok=${res.post_apply_verification.ok} | authority=${res.post_apply_verification.authority.gen1_authority}`);
  }
  if (res.mode === 'dry-run') {
    lines.push('\nNext step (only when ready to mutate production):');
    lines.push('  node release/sunset-gen1-pilot.js --apply --confirm-sunset');
  }
  return lines.join('\n');
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const res = runSunset(opts);
    if (opts.jsonOut) console.log(JSON.stringify(res, null, 2));
    else console.log(formatHumanReport(res));
  } catch (e) {
    console.error(`[FAIL] ${e.message}`);
    process.exit(1);
  }
}

module.exports = {
  SUNSET_TARGET_PARAMS,
  PRESERVED_AUDIT_KEYS,
  SUNSET_CATEGORY,
  unwrapExtJson,
  parseArgs,
  extractParamValue,
  extractParamMap,
  buildSunsetPlan,
  buildRollbackPlan,
  verifyPostSunsetAuthority,
  runSunset,
  formatHumanReport
};
