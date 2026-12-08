'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { test } = require('node:test');
const { createHarness } = require('../scripts/lib/rde-offline-harness');

const repo = path.resolve(__dirname, '..');
const gateway = name => path.join(repo, 'cloudfunctions', name);
const common = path.join(repo, 'src/common');
const boardPath = '/api/board/v1/decisions';
const tradeDate = '2026-12-07';
const codes = ['518880', '159582'];
const key = 'etf_board_' + 'a'.repeat(64);
const admin = 'b'.repeat(64);
const sha = value => createHash('sha256').update(value).digest('hex');
const boardHeaders = { authorization: 'Bearer ' + key };

function fixture(env = { ETF_BOARD_TOKEN_SHA256: sha(key) }) {
  const harness = createHarness(gateway('apiGateway'), {
    common, env, entries: [{ root: gateway('adminGateway'), common }]
  });
  const run = { run_id: 'published', revision: 60, expected_trade_date: tradeDate };
  harness.setRows('active_run_pointer', [{ ...run, scope: 'production', _id: 'active_run_pointer::production' }]);
  harness.setRows('run_manifest', [
    { ...run, status: 'COMPLETE', validation_passed: true, expected_codes: codes, engine_version: 'v3.6.8' },
    { ...run, run_id: 'unpublished', revision: 61, status: 'COMPLETE', expected_codes: codes }
  ]);
  harness.setRows('run_candidate_decision', [
    { run_id: run.run_id, code: codes[1], decision_date: tradeDate, engine_version: 'v3.6.1',
      final_action: 'ADD', final_target: 1.5, current_position: 0.5, suggested_position: 2, shares: 1200 },
    { run_id: run.run_id, code: codes[0], decision_date: tradeDate, engine_version: 'v3.6.1',
      final_action: 'WAIT', final_target: 0, action_label: 'account-only label', gen1_pilot: { evidence: 'private' } },
    { run_id: 'unpublished', code: codes[0], decision_date: tradeDate, final_action: 'BUILD', final_target: 10 }
  ]);
  harness.setRows('run_candidate_portfolio', [{
    run_id: run.run_id, candidate_key: 'portfolio', snapshot_date: tradeDate,
    decision_market_regime: 'defensive', total_asset: 100000, total_pnl: 1000
  }]);
  harness.setRows('param_config', [...harness.rows('param_config'),
    { key: 'admin_token', value: { v: admin, exp: '2027-01-01T00:00:00Z' } }]);
  return harness;
}

const readBoard = (harness, extra = {}) => harness.run({
  httpMethod: 'GET', path: '/apiGateway' + boardPath, headers: boardHeaders, ...extra
});

test('board reads only the published batch and projects an explicit allowlist', async () => {
  const harness = fixture();
  const response = await readBoard(harness, { query: { run_id: 'unpublished', code: '513310' } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(JSON.parse(response.body).data, {
    trade_date: tradeDate, revision: 60, strategy_version: 'v3.6.1', release_version: 'v3.6.8',
    market_regime: 'defensive',
    decisions: [
      { code: codes[0], name: 'synthetic-' + codes[0], final_action: 'WAIT', action_label: '等待', final_target_pct: 0 },
      { code: codes[1], name: 'synthetic-' + codes[1], final_action: 'ADD', action_label: '加仓', final_target_pct: 1.5 }
    ]
  });
  assert.deepEqual(harness.writes, []);
});

test('board bearer is required and revoked or unconfigured keys are denied', async () => {
  const harness = fixture();
  const wrong = 'etf_board_' + 'c'.repeat(64);
  for (const headers of [
    {}, { 'X-Admin-Token': admin }, { Authorization: 'Bearer ' + admin }, { 'X-Admin-Token': key },
    { Authorization: key }, { Authorization: 'Bearer ' + wrong },
    { Authorization: 'Bearer ' + wrong, authorization: 'Bearer ' + key }
  ]) {
    const response = await readBoard(harness, { headers, query: { token: key } });
    assert.equal(response.statusCode, 401);
    assert.equal(JSON.parse(response.body).data, null);
  }
  assert.equal((await readBoard(fixture({}))).statusCode, 401);
  assert.equal((await readBoard(fixture({ ETF_BOARD_TOKEN_SHA256: sha(wrong) }))).statusCode, 401);
  assert.equal((await readBoard(fixture({ ETF_BOARD_TOKEN_SHA256: 'invalid' }))).statusCode, 401);
});

test('board rejects writes and its credential cannot open account or admin routes', async () => {
  const harness = fixture();
  for (const httpMethod of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const response = await readBoard(harness, { httpMethod });
    assert.equal(response.statusCode, 405);
    assert.equal(response.headers.Allow, 'GET');
  }

  for (const accountPath of ['/api/account/dashboard', '/api/review', '/api/account/etf/518880/decisions']) {
    const response = await harness.run({ httpMethod: 'GET', path: accountPath, headers: boardHeaders });
    assert.equal(response.statusCode, 401);
  }
  const adminGateway = harness.load(path.join(gateway('adminGateway'), 'index.js'));
  const denied = await adminGateway.main({
    httpMethod: 'POST', path: '/adminGateway/api/admin/param', headers: boardHeaders, body: '{}'
  });
  assert.equal(denied.code, 401);
  assert.deepEqual(harness.writes, []);
});

test('board fails closed for missing, duplicate, unpublished or mismatched records', async () => {
  for (const change of [
    h => h.setRows('active_run_pointer', []),
    h => h.setRows('run_manifest', h.rows('run_manifest').slice(1)),
    h => h.setRows('run_manifest', h.rows('run_manifest').map(row => ({ ...row, status: 'READY' }))),
    h => h.setRows('run_manifest', h.rows('run_manifest').map(row => ({ ...row, validation_passed: false }))),
    h => h.setRows('run_candidate_portfolio', []),
    h => h.setRows('run_candidate_portfolio', h.rows('run_candidate_portfolio').map(row => ({ ...row, snapshot_date: '2026-12-04' }))),
    h => h.setRows('run_candidate_decision', h.rows('run_candidate_decision').slice(1)),
    h => h.setRows('run_candidate_decision', [h.rows('run_candidate_decision')[0], h.rows('run_candidate_decision')[0]]),
    h => h.setRows('run_candidate_decision', h.rows('run_candidate_decision').map(row => ({ ...row, final_action: ['WAIT'] }))),
    h => h.setRows('run_candidate_decision', h.rows('run_candidate_decision').map(row => ({ ...row, decision_date: '2026-12-04' })))
  ]) {
    const harness = fixture();
    change(harness);
    const response = await readBoard(harness);
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).data, null);
    assert.equal(response.headers['Cache-Control'], 'private, no-store');
  }
});
