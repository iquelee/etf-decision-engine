'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { createHarness } = require('./fixtures/core/qualified-core-harness');
const { dailyBarValues, dailySha, replayRecordId } = require('../src/common/utils/core-daily-input');
const { create, validate } = require('../release/writer-completion');
const { calendarExpiryStatus, loadRepoCalendar } = require('../src/common/utils/cn-trading-calendar');

const repo = path.resolve(__dirname, '..');
const common = path.join(repo, 'src/common');
const fn = name => path.join(repo, 'cloudfunctions', name);
const now = '2026-11-30T16:30:00+08:00';
const previous = { _id: 'active_run_pointer::production', scope: 'production',
  run_id: 'previous', expected_trade_date: '2026-11-27', revision: 52 };

function chain() {
  let harness;
  let calls = 0;
  harness = createHarness(fn('runDecisionEngine'), {
    common, now, entries: [{ root: fn('materializeIndicators'), common }],
    callFunction: async ({ name, data }) => {
      assert.equal(name, 'runDecisionEngine');
      calls++;
      return { result: await harness.run(data) };
    }
  });
  harness.setRows('active_run_pointer', [previous]);
  return { harness, chainCalls: () => calls,
    materialize: () => harness.load(path.join(fn('materializeIndicators'), 'index.js')).main() };
}

test('five intraday placeholders cannot materialize or advance the formal pointer', async () => {
  const { harness, materialize, chainCalls } = chain();
  const original = harness.rows('etf_daily');
  harness.setRows('etf_daily', original.map(row => row.trade_date === harness.date
    ? { ...row, source: 'realtime', is_final: false, volume: null }
    : row));
  const output = await materialize();
  assert.equal(output.skipped, 'CORE_DAILY_INPUT_UNQUALIFIED');
  assert.equal(output.missing_codes.length, 5);
  assert.equal(chainCalls(), 0);
  assert.equal(harness.writes.length, 0);
  // A previously marked-complete snapshot cannot override the raw input gate.
  assert(harness.rows('indicator_snapshot').every(row => row.data_complete));
  const engine = await harness.run();
  assert.equal(engine.publishable, false);
  assert.equal(engine.blocked_reason, 'CORE_DAILY_INPUT_UNQUALIFIED');
  assert.deepEqual(harness.rows('active_run_pointer'), [previous]);
  assert.equal(harness.rows('run_candidate_decision').length, 0);
});

test('finalized inputs naturally promote and bind strategy inputs and shadow execution', async () => {
  const { harness, materialize, chainCalls } = chain();
  harness.setRows('param_config', [...harness.rows('param_config'),
    { key: 'admin_token', value: { v: 'must-not-leak' }, version: 2 }]);
  const result = await materialize();
  assert.equal(result.ok, true);
  assert.equal(chainCalls(), 1);
  assert.equal(result.chained.result.ok, true);
  const pointer = harness.rows('active_run_pointer')[0];
  assert.equal(pointer.revision, 53);
  const manifests = harness.rows('run_manifest');
  const manifest = manifests.find(row => row.run_id === pointer.run_id);
  const stored = manifests.find(row => row.run_id === replayRecordId(pointer.run_id));
  assert.equal(manifest.validation_passed, true);
  assert.equal(stored.parent_run_id, pointer.run_id);
  assert.equal(manifest.core_replay_sha256, dailySha(stored.core_replay_json));
  assert(!stored.core_replay_json.includes('must-not-leak'));
  const archive = JSON.parse(stored.core_replay_json);
  assert.equal(Object.keys(archive.decisions).length, 5);
  const decisions = harness.rows('run_candidate_decision');
  assert.equal(decisions.length, 5);
  for (const row of decisions) {
    assert.equal(row.core_daily_input.series_sha256, dailySha(archive.series[row.code]));
    assert.equal(row.core_daily_input.series_sha256, dailySha(harness.rows('etf_daily')
      .filter(bar => bar.code === row.code).map(dailyBarValues)));
    assert(Number.isFinite(row.v38_execution.suggested_position));
    assert(Number.isFinite(row.v38_execution.position_gap));
  }
});

test('replacing an older row with a different source stops a same-day rerun', async () => {
  const { harness } = chain();
  const bars = harness.rows('etf_daily');
  bars[bars.length - 20] = { ...bars[bars.length - 20], source: 'eastmoney' };
  harness.setRows('etf_daily', bars);
  const out = await harness.run();
  assert.equal(out.blocked_reason, 'CORE_DAILY_INPUT_UNQUALIFIED');
  assert.deepEqual(harness.rows('active_run_pointer'), [previous]);
});

test('raw Tencent day responses fall back to Eastmoney QFQ, and both failures stop', async () => {
  const file = path.join(common, 'utils', 'datasource.js');
  const calls = [];
  const last = Date.parse('2026-11-20T00:00:00Z');
  const rows = Array.from({ length: 690 }, (_, index) => [
    new Date(last + (index - 688) * 86400000).toISOString().slice(0, 10),
    '10', '10', '11', '9', '1000', '1000000', '0', '0', '0', '0']);
  rows.reverse();
  let available = true;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, console, require: id =>
    id === 'axios' ? { create: () => ({ get: async url => {
      calls.push(url);
      if (url.includes('gtimg.cn')) return { data: { data: { sh513310: { day: rows } } } };
      assert(url.includes('fqt=1'));
      return { data: { data: { klines: available ? rows.map(row => row.join(',')) : [] } } };
    } }) } : require(path.join(path.dirname(file), id))
  }, { filename: file });
  const options = { adjustedOnly: true, expectedDate: '2026-11-20', barThrough: '2026-11-20' };
  const actual = await module.exports.fetchDaily('513310', 360, options);
  assert.equal(actual.source, 'eastmoney');
  assert.equal(actual.bars.length, 360);
  assert.equal(actual.bars.at(-1).trade_date, '2026-11-20');
  assert.equal(actual.skipped_unfinalized, 1);
  assert.equal(calls.length, 2);
  available = false;
  await assert.rejects(module.exports.fetchDaily('513310', 360, options));
  assert(calls.every(url => !url.includes('sina.com')));
});

test('review rejects anonymous, invalid, and expired sessions before returning account data', async () => {
  const harness = createHarness(fn('apiGateway'), { common, now });
  const raw = harness.rows('param_config');
  const event = { httpMethod: 'GET', path: '/api/review' };
  harness.setRows('trade_log', [{ code: '159570', action: 'buy', trade_date: '2026-11-27', position_after: 1 }]);
  assert.equal((await harness.run(event)).statusCode, 401);
  harness.setRows('param_config', [...raw, { key: 'admin_token', value: { v: 'fixture', exp: '2026-11-29T02:00:00Z' } }]);
  const headers = { 'X-Admin-Token': 'fixture' };
  assert.equal((await harness.run({ ...event, headers })).statusCode, 401);
  harness.setRows('param_config', [...raw, { key: 'admin_token', value: { v: 'fixture', exp: '2026-12-02T02:00:00Z' } }]);
  assert.equal((await harness.run({ ...event, headers: { 'x-admin-token': 'invalid' } })).statusCode, 401);
  const http = await harness.run({ ...event, headers });
  assert.equal(http.headers['Cache-Control'], 'private, no-store');
  const allowed = JSON.parse(http.body);
  assert.equal(allowed.code, 0, allowed.message);
  assert.equal(allowed.data.trades.length, 1);
  assert.equal(harness.writes.length, 0);
});

test('public reads disclose market fields only and the account API requires a session', async () => {
  const harness = createHarness(fn('apiGateway'), { common, now });
  const headers = { Authorization: 'Bearer fixture' };
  harness.setRows('param_config', [...harness.rows('param_config'),
    { key: 'admin_token', value: { v: 'fixture', exp: '2026-12-02T02:00:00Z' } }]);
  const code = '159570';
  const holdings = harness.rows('portfolio_position').map(row => row.code === code
    ? { ...row, shares: 1400, current_position: 1.9, avg_cost: 1.2 } : row);
  harness.setRows('portfolio_position', holdings);
  harness.setRows('runtime_status', [{ key: 'runtime-status', production_engine: 'v3.6.1', gen1_production_tech_position: 1.9 }]);
  for (const path of ['/api/dashboard', '/api/etf/list', `/api/etf/${code}`]) {
    const publicData = (await harness.run({ path, headers })).data;
    assert.equal(publicData.account_access, 'LOGIN_REQUIRED');
    assert(!/total_asset|cash_balance|total_pnl|current_position|avg_cost|shares|position_gap|target_position/.test(JSON.stringify(publicData)));
  }
  const constants = await harness.run({ path: '/api/constants' });
  assert.equal(constants.data.runtime_status.production_engine, 'v3.6.1');
  assert(!Object.hasOwn(constants.data.runtime_status, 'gen1_production_tech_position'));
  for (const path of ['/api/portfolio', `/api/etf/${code}/decisions`, '/api/account/dashboard', `/api/account/etf/${code}`]) {
    const denied = await harness.run({ path });
    assert.equal(denied.statusCode, 401);
    assert.equal(JSON.parse(denied.body).data, null);
  }
  const detail = JSON.parse((await harness.run({ path: `/api/account/etf/${code}`, headers })).body);
  assert.equal(detail.data.position.shares, 1400);
  assert.equal(detail.data.position.current_position, 1.9);
});

test('calendar expiry stays fail-closed and partial business completion stays distinct', () => {
  const calendar = loadRepoCalendar();
  assert.equal(calendarExpiryStatus('2026-12-01T09:00:00+08:00', calendar).status, 'WARNING');
  assert.equal(calendarExpiryStatus('2027-01-04T22:00:00+08:00', calendar).reason, 'CALENDAR_OUT_OF_RANGE');
  const binding = { environment: 'tradingview-etf-d0fa42yy57cbc11b', scope: 'production/fetchFundamentalNews' };
  const id = { request_id: 'fixture:coverage', token: 'fixture', owner: 'new', epoch: 1 };
  const partial = create(binding, id, { ok: true, errors: ['CONNECT_TIMEOUT'], total_fetched: 90 });
  assert.equal(partial.business_status, 'REPORTED_PARTIAL');
  assert.equal(partial.invocation_status, 'COMPLETE');
  assert.equal(partial.reported_issue_count, 1);
  assert.equal(validate({ ...partial, business_status: 'REPORTED_OK' }, binding).reported_issue_count, 1);
});
