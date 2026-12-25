'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { createHarness } = require('./fixtures/core/qualified-core-harness');
const { SINA_IDENTITY_SOURCE, coreDailyWindow, dailyBarValues, dailySha, readCoreDailySeries, tagCoreDailySeries, replayRecordId }
  = require('../src/common/utils/core-daily-input');
const { createTimerIdentity, dailyRecoveryTrigger } = require('../release/writer-timer-identity');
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
  harness.setRows('run_manifest', [{
    run_id: previous.run_id,
    revision: previous.revision,
    expected_trade_date: previous.expected_trade_date,
    status: 'COMPLETE',
    validation_passed: true
  }]);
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
  let transient = false;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, console, require: id =>
    id === 'axios' ? { create: () => ({ get: async url => {
      calls.push(url);
      if (url.includes('gtimg.cn')) return { data: { data: { sh513310: { day: rows } } } };
      assert(url.includes('fqt=1'));
      if (transient) { transient = false; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }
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
  assert.equal(actual.provider_failures[0].reason, 'QFQ_UNAVAILABLE');
  transient = true;
  await assert.rejects(module.exports.fetchDaily('513310', 360, options), error =>
    error.retryableDailyProvider && error.provider_failures.map(row => row.reason).join() ===
      'QFQ_UNAVAILABLE,ECONNRESET,SINA_WINDOW_MISMATCH');
  assert.equal(calls.length, 4, 'the caller owns the retry window');
  available = false;
  await assert.rejects(module.exports.fetchDaily('513310', 360, options), error =>
    error.code === 'CORE_DAILY_PROVIDER_UNAVAILABLE' &&
    error.provider_failures.map(row => row.reason).join() === 'QFQ_UNAVAILABLE,SOURCE_ERROR,SINA_WINDOW_MISMATCH');
  assert(calls.every(url => !url.includes('sina.com')));
});

const sinaDate = '2026-12-02';

function sinaFixture({ targetDate = sinaDate, missingDate, wrongPrice, wrongVolume, nonNeutral, missingFactor,
  tencentUnavailable } = {}) {
  const dateList = coreDailyWindow(targetDate);
  const tencent = dateList.map(day => [day, '3.86', '3.835', '3.926', '3.791', '105536852']);
  const sina = dateList.map(day => ({ day, open: '3.86', close: '3.835', high: '3.926',
    low: '3.791', volume: '10553685232' }));
  if (missingDate) sina.splice(30, 1);
  if (wrongPrice) sina[30].close = '3.834';
  if (wrongVolume) sina[30].volume = '105536852';
  const calls = [];
  const module = { exports: {} };
  const file = path.join(common, 'utils', 'datasource.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, console, require: id =>
    id === 'axios' ? { create: () => ({ get: async (url, config) => {
      calls.push({ url, config });
      if (url.includes('gtimg.cn')) {
        if (tencentUnavailable) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
        const symbol = new URL(url).searchParams.get('param').split(',')[0];
        return { data: { data: { [symbol]: { day: tencent } } } };
      }
      if (url.includes('eastmoney.com')) return { data: { data: { klines: [] } } };
      if (url.includes('getKLineData')) return { data: JSON.stringify(sina) };
      const [, symbol, mode] = url.match(/company\/(sh\d{6}|sz\d{6})\/(\w+)\.js$/);
      const factor = { d: '1900-01-01', f: '1', s: nonNeutral ? '6.0' : '1.0', u: '0.0' };
      const data = missingFactor ? [] : [factor];
      return { data: 'var ' + symbol + mode + '=' + JSON.stringify({ total: data.length, data }) + ' /* suffix */' };
    } }) } : require(path.join(path.dirname(file), id))
  }, { filename: file });
  const options = { adjustedOnly: true, expectedDate: targetDate, barThrough: targetDate };
  return { calls, collect: (code = '513310', overrides = {}) => module.exports.fetchDaily(code, 360, { ...options, ...overrides }) };
}

test('Sina is admitted only as a cross-checked 360-session identity-adjusted Core series', async () => {
  const first = coreDailyWindow(sinaDate);
  assert.equal(first[0], '2025-06-12');
  assert(!first.includes('2025-10-08'));
  assert(!first.includes('2026-10-07'));
  assert.equal(coreDailyWindow('2026-12-05'), null);
  const { calls, collect } = sinaFixture();
  const data = await collect('513310', { deadline: Date.now() + 12_000 });
  assert.equal(data.source, SINA_IDENTITY_SOURCE);
  assert.equal(data.bars.length, 360);
  assert.equal(data.bars.at(-1).volume, 105536852.32);
  assert.equal(calls.length, 5);
  assert(calls.slice(2).every(call => call.config.timeout <= 5000 && call.config.maxRedirects === 0));
  const saved = Array.from(tagCoreDailySeries(data.bars), row => ({ ...row, is_final: true }));
  const qualified = readCoreDailySeries(saved, sinaDate);
  assert.equal(qualified.evidence.source_proof_sha256, data.bars[0].source_proof_sha256);
  assert.match(qualified.evidence.source_proof_sha256, /^[a-f0-9]{64}$/);
  assert.throws(() => tagCoreDailySeries(data.bars.slice(-20)));
  assert.throws(() => tagCoreDailySeries(data.bars.map(row => ({ ...row, source: 'sina' }))));
  assert.equal(readCoreDailySeries(saved.slice(1), sinaDate), null);
  assert.equal(readCoreDailySeries(saved.map((row, i) => i === 0 ? { ...row, source_proof_sha256: '0'.repeat(64) } : row), sinaDate), null);
  assert.equal(readCoreDailySeries(saved.map(row => ({ ...row, is_final: undefined })), sinaDate), null);
});

test('Sina fails closed on incomplete dates, non-neutral factors, divergent quotes or absent corroboration', async () => {
  for (const [params, reason] of [
    [{ missingDate: true }, 'SINA_WINDOW_MISMATCH'],
    [{ wrongPrice: true }, 'SINA_CROSSCHECK_MISMATCH'],
    [{ wrongVolume: true }, 'SINA_CROSSCHECK_MISMATCH'],
    [{ nonNeutral: true }, 'SINA_IDENTITY_UNPROVEN'],
    [{ missingFactor: true }, 'SINA_IDENTITY_UNPROVEN']
  ]) {
    await assert.rejects(sinaFixture(params).collect('159570'), error =>
      error.code === 'CORE_DAILY_PROVIDER_UNAVAILABLE' && error.provider_failures.at(-1).reason === reason);
  }
  const noRef = sinaFixture({ tencentUnavailable: true });
  await assert.rejects(noRef.collect(), { code: 'CORE_DAILY_PROVIDER_UNAVAILABLE' });
  assert.equal(noRef.calls.length, 2);
  const other = sinaFixture();
  await assert.rejects(other.collect('515880'), { code: 'CORE_DAILY_PROVIDER_UNAVAILABLE' });
  assert.equal(other.calls.length, 2);
  const intraday = sinaFixture();
  await assert.rejects(intraday.collect('513310', { expectedDate: undefined }), { code: 'CORE_DAILY_PROVIDER_UNAVAILABLE' });
  assert.equal(intraday.calls.length, 2);
});

const evening = time => ({ Type: 'Timer', TriggerName: dailyRecoveryTrigger, Time: time, Message: '' });
const recoveryDate = '2026-12-01';
const firstRecovery = evening(recoveryDate + 'T14:10:00Z');
const dateFrozen = recoveryDate + 'T22:10:20+08:00';
const gapCodes = ['513310', '159570'];

function recoveryFixture({ failed = [], retryOnce, promote = true, clock = dateFrozen, useSina = false } = {}) {
  let harness, original;
  const requests = [];
  const chain = [];
  const datasource = {
    isTradingDay: () => true, fetchPremiumIopv: async () => ({}),
    async fetchDaily(code, limit, options) {
      requests.push(code);
      assert.equal(options.expectedDate, recoveryDate);
      assert.equal(options.adjustedOnly, true);
      if (code === retryOnce && options.deadline == null) {
        throw Object.assign(new Error('行情断开'), { code: 'CORE_DAILY_PROVIDER_UNAVAILABLE',
          provider_failures: [{ source: 'eastmoney', reason: 'ECONNRESET' }], retryableDailyProvider: true });
      }
      if (code === retryOnce) assert(options.deadline - new Date(clock).getTime() <= 12_000);
      if (failed.includes(code)) {
        throw Object.assign(new Error('行情断开'), { code: 'CORE_DAILY_PROVIDER_UNAVAILABLE',
          provider_failures: [{ source: 'eastmoney', reason: 'ECONNRESET' }] });
      }
      if (useSina) return sinaFixture({ targetDate: recoveryDate }).collect(code, options);
      return { bars: original.filter(row => row.code === code).slice(-limit), source: 'tencent' };
    }
  };
  harness = createHarness(fn('runDecisionEngine'), {
    common, now: clock, entries: [
      { root: fn('materializeIndicators'), common }, { root: fn('fetchDailyData'), common }
    ],
    async callFunction({ name, data }) {
      chain.push(name);
      if (!promote) return { result: { ok: false } };
      return { result: await harness.load(path.join(fn(name), 'index.js')).main(data) };
    }
  });
  original = harness.rows('etf_daily').map((row, i) => ({ ...row, _id: 'bar:' + i }));
  harness.setRows('etf_daily', original.map(row => row.trade_date === recoveryDate && gapCodes.includes(row.code)
    ? { ...row, source: 'realtime', is_final: false } : row));
  if (useSina) {
    harness.setRows('etf_daily', harness.rows('etf_daily').map(row =>
      row.trade_date === '2026-11-30' && gapCodes.includes(row.code)
        ? { ...row, source: 'realtime', is_final: false } : row));
  }
  harness.setRows('active_run_pointer', [previous]);
  harness.setRows('run_manifest', [{
    run_id: previous.run_id,
    revision: previous.revision,
    expected_trade_date: previous.expected_trade_date,
    status: 'COMPLETE',
    validation_passed: true
  }]);
  const file = path.join(fn('fetchDailyData'), 'index.js');
  const module = { exports: {} };
  const Clock = harness.load('./common/utils/fetch-guard').beijingNow().constructor;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, exports: module.exports, Date: Clock,
    console: { warn() {} }, require: id => id.endsWith('/datasource') ? datasource : harness.load(id, file)
  }, { filename: file });
  return { harness, requests, chain, runDaily: module.exports.main };
}

test('a recovery slot fills only incomplete series, publishes through Core and skips repeat publication', async () => {
  const { harness, requests, chain, runDaily } = recoveryFixture();
  const result = await runDaily(firstRecovery);
  assert.equal(result.publication_status, 'PUBLISHED');
  assert.deepEqual(requests.sort(), gapCodes.slice().sort());
  assert.deepEqual(chain, ['materializeIndicators', 'runDecisionEngine']);
  assert.equal(harness.rows('active_run_pointer')[0].expected_trade_date, recoveryDate);
  assert.equal(harness.rows('fetch_log').at(-1).status, 'success');
  const again = await runDaily(evening(recoveryDate + 'T14:40:00Z'));
  assert.equal(again.skipped, 'already_published');
  assert.equal(requests.length, 2);
  assert.equal(chain.length, 2);
});

test('verified Sina fallback survives persistence, indicator materialization and formal publication', async () => {
  const { harness, runDaily, chain } = recoveryFixture({ useSina: true });
  const result = await runDaily(firstRecovery);
  assert.equal(result.publication_status, 'PUBLISHED');
  assert.deepEqual(chain, ['materializeIndicators', 'runDecisionEngine']);
  const decisions = harness.rows('run_candidate_decision');
  for (const code of gapCodes) {
    const bars = harness.rows('etf_daily').filter(row => row.code === code);
    const input = readCoreDailySeries(bars, recoveryDate);
    assert.equal(input.evidence.source, SINA_IDENTITY_SOURCE);
    assert.equal(input.evidence.count, 360);
    assert.equal(bars.find(row => row.trade_date === '2026-11-30').is_final, true);
    assert.deepEqual(decisions.find(row => row.code === code).core_daily_input, input.evidence);
  }
});

test('persistent gaps leave an actionable log and keep the old formal batch', async () => {
  const { harness, requests, chain, runDaily } = recoveryFixture({ failed: gapCodes });
  const result = await runDaily(firstRecovery);
  assert.equal(result.ok, false);
  assert.equal(result.ready, 3);
  assert.deepEqual(requests.sort(), gapCodes.slice().sort());
  assert.deepEqual(chain, []);
  assert.deepEqual(harness.rows('active_run_pointer'), [previous]);
  const log = harness.rows('fetch_log').at(-1);
  assert.equal(log.status, 'partial');
  assert.equal(log.active_revision, 52);
  assert(log.error.includes('定稿 3/5') && log.error.includes('eastmoney/ECONNRESET'));
});

test('the existing shared retry window retries only the markable transient failure', async () => {
  const { runDaily, requests } = recoveryFixture({ retryOnce: '513310' });
  const result = await runDaily(firstRecovery);
  assert.equal(result.publication_status, 'PUBLISHED');
  assert.deepEqual(requests, ['513310', '159570', '513310']);
  assert.equal(result.results.find(row => row.code === '513310').provider_retry, 'RECOVERED');
});

test('a later slot retries publication without refetching complete series, and an expired timer cannot cross dates', async () => {
  const { requests, chain, runDaily } = recoveryFixture({ promote: false });
  assert.equal((await runDaily(firstRecovery)).publication_status, 'BLOCKED');
  assert.equal((await runDaily(evening(recoveryDate + 'T14:40:00Z'))).ready, 5);
  assert.equal(requests.length, 2);
  assert.deepEqual(chain, ['materializeIndicators', 'materializeIndicators']);
  const stale = recoveryFixture({ clock: '2026-12-02T00:01:00+08:00' });
  assert.equal((await stale.runDaily(firstRecovery)).skipped, 'STALE_DAILY_TIMER');
  assert.equal(stale.requests.length, 0);
  assert.equal(stale.harness.writes.length, 0);
});

test('daily recovery slots require native Core timer identity and have independent request IDs', async () => {
  const environment = require('../release/writer-journal-cloudbase').productionNamespace.environment;
  const producer = 'fetchDailyData';
  const target = producer + 'Node24';
  let trigger_source = 'timer';
  const policy = { environment, producer, target, runtimeIdentity: () =>
    ({ environment, function_name: target, node_major: 24, trigger_source }) };
  const identify = createTimerIdentity({ ...policy, profile: 'cloudbase-core-v1' });
  const first = await identify(firstRecovery);
  const last = await identify(evening(recoveryDate + 'T14:40:00Z'));
  assert.notEqual(first.request_id, last.request_id);
  await assert.rejects(identify(evening(recoveryDate + 'T14:30:00Z')));
  await assert.rejects(createTimerIdentity(policy)(firstRecovery));
  trigger_source = 'sdk';
  await assert.rejects(identify(firstRecovery));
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
  assert.equal(calendarExpiryStatus('2027-12-01T09:00:00+08:00', calendar).status, 'WARNING');
  assert.equal(calendarExpiryStatus('2028-01-04T22:00:00+08:00', calendar).reason, 'CALENDAR_OUT_OF_RANGE');
  const binding = { environment: 'tradingview-etf-d0fa42yy57cbc11b', scope: 'production/fetchFundamentalNews' };
  const id = { request_id: 'fixture:coverage', token: 'fixture', owner: 'new', epoch: 1 };
  const partial = create(binding, id, { ok: true, errors: ['CONNECT_TIMEOUT'], total_fetched: 90 });
  assert.equal(partial.business_status, 'REPORTED_PARTIAL');
  assert.equal(partial.invocation_status, 'COMPLETE');
  assert.equal(partial.reported_issue_count, 1);
  assert.equal(validate({ ...partial, business_status: 'REPORTED_OK' }, binding).reported_issue_count, 1);
});
