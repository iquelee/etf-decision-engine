'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { createHarness } = require('./fixtures/core/qualified-core-harness');

const root = path.resolve(__dirname, '..');
const runId = 'published:fixture';
const revision = 51;

function fixture(response = async () => ({ result: { ok: false, blocked_reason: 'INPUT_MISSING' } })) {
  const calls = [];
  const h = createHarness(path.join(root, 'cloudfunctions/adminGateway'), {
    common: path.join(root, 'src/common'),
    callFunction(request) {
      calls.push(request.data.from);
      return response();
    }
  });
  h.setRows('param_config', [
    { _id: 'token', key: 'admin_token', value: { v: 'fixture-session', exp: '2099-01-01T00:00:00.000Z' } },
    { _id: 'strategy', key: 'trend_stage_enabled', value: { v: 'false' }, version: 2 },
    { _id: 'custom', key: 'custom_boolean', value: { v: false }, version: 1 }
  ]);
  function request(route, body) {
    return h.run({
      httpMethod: body == null ? 'GET' : 'POST', path: '/api/admin/' + route,
      headers: { 'x-admin-token': 'fixture-session' }, body
    });
  }
  return { h, calls, request };
}

test('参数接口识别既有布尔配置及旧字符串，拒绝错型和空值，保留真正的 false', async () => {
  const { h, calls, request } = fixture();
  const config = await request('param');
  assert.equal(config.data.list.find((row) => row.key === 'trend_stage_enabled').value_type, 'boolean');
  assert.equal(config.data.list.find((row) => row.key === 'custom_boolean').value_type, 'boolean');
  assert.equal(config.data.list.some((row) => row.key === 'admin_token'), false);
  for (const [key, value] of [
    ['trend_stage_enabled', 'false'], ['trend_stage_enabled', 0], ['custom_boolean', 'true'],
    ['cooldown_days', ' '], ['cooldown_days', false], ['cooldown_days', []], ['cooldown_days', 'Infinity']
  ]) {
    assert.equal((await request('param', { key, value })).code, 400);
  }
  assert.equal(h.writes.length, 0);
  assert.deepEqual(calls, []);
  const save = await request('param', { key: 'trend_stage_enabled', value: false });
  assert.equal(save.code, 0);
  assert.equal(save.data.version, 3);
  assert.equal(h.rows('param_config').find((row) => row._id === 'strategy').value.v, false);
  assert.equal(save.data.recomputed.result.blocked_reason, 'INPUT_MISSING');
  assert.deepEqual(calls, ['paramChange']);
});

test('风险登记和解除返回重算结果，超时待核对，缺失事件不触发重算', async () => {
  let outcome = 'WRITER_EXECUTION_UNKNOWN';
  const { h, calls, request } = fixture(async () => { throw Object.assign(new Error('offline child failure'), { code: outcome }); });
  const added = await request('risk', {
    code: '513310', event_type: 'POLICY', risk_flag: 'RED', risk_override: false, reason: 'fixture'
  });
  assert.equal(added.data.recomputed.outcome, 'UNCONFIRMED');
  const eventId = added.data.event_id;
  assert.equal(h.rows('risk_events')[0].status, 'active');
  assert.equal(h.rows('risk_events')[0].risk_flag, 'RED');
  assert.equal(h.rows('risk_events')[0].risk_override, false);
  outcome = 'WRITER_ADMISSION_CLOSED';
  const resolve = (event_id) => request('risk', { action: 'resolve', event_id, resolve_reason: 'fixture' });
  assert.equal((await resolve('missing')).code, 404);
  const resolved = await resolve(eventId);
  assert.equal(h.rows('risk_events')[0].status, 'resolved');
  assert.equal(resolved.data.recomputed.outcome, 'FAILED');
  assert.deepEqual(calls, ['riskTrigger', 'riskResolve']);
});

test('风险读接口只展示当前完整正式批次的标的风险，独立返回登记记录', async () => {
  const { h, calls, request } = fixture();
  h.setRows('risk_events', [{ _id: 'open', status: 'active', code: '513310', risk_flag: 'RED' }]);
  h.setRows('active_run_pointer', [{ scope: 'production', run_id: runId, revision, expected_trade_date: h.date }]);
  h.setRows('run_manifest', [{ run_id: runId, status: 'PARTIAL' }]);
  h.setRows('run_candidate_portfolio', [{ run_id: runId, candidate_key: 'portfolio' }]);
  h.setRows('run_candidate_decision', [
    ...h.rows('etf_basic').map(({ code }) => ({ run_id: runId, code, risk_flag: 'NORMAL', risk_override: false })),
    { run_id: 'future', code: '513310', risk_flag: 'RED', risk_override: true }
  ]);
  const partial = await request('risk/list');
  assert.equal(partial.data.publication, null);
  assert.equal(partial.data.published_risk.length, 0);
  h.setRows('run_manifest', [{ run_id: runId, status: 'COMPLETE' }]);
  const current = await request('risk/list');
  assert.equal(current.data.list[0].risk_flag, 'RED');
  assert.equal(current.data.publication.run_id, runId);
  assert.equal(current.data.published_risk.find((row) => row.code === '513310').risk_flag, 'NORMAL');
  assert.equal((await request('param')).data.publication.revision, revision);
  assert.deepEqual(calls, []);
  assert.equal(h.writes.length, 0);
});

test('发布提示要求重算批次与读回的正式指针匹配', async () => {
  const { adminDecisionStatus } = await import('../web/src/utils/admin-decision-status.js');
  const publication = { run_id: runId, revision, trade_date: '2026-11-27' };
  const response = { result: { ok: true, v365: {
    authoritative_publish_status: 'PROMOTED', run_history: { run_id: runId, revision, promoted: true }
  } } };
  assert.match(adminDecisionStatus(response, publication), /已成为正式批次/);
  assert.match(adminDecisionStatus(response, { ...publication, revision: 52 }), /待核对/);
  assert.match(adminDecisionStatus(response, { ...publication, run_id: 'other' }), /待核对/);
  assert.match(adminDecisionStatus({ result: { ok: true, v365: { authoritative_published: true } } }, publication), /待核对/);
  assert.match(adminDecisionStatus({ result: { ok: true, v365: { authoritative_publish_status: 'NOT_PROMOTED' } } }, publication), /尚未发布/);
  assert.match(adminDecisionStatus({ result: { ok: false, blocked_reason: 'fixture' } }, publication), /门禁拦截/);
});

test('抓取页完整保留正式批次、最新失败轮次和不同的供应商成功时间', async () => {
  const { h, calls, request } = fixture();
  const { adaptCoreFetchHealth } = await import('../web/src/rewrite/adapters/adminRuntime.js');
  h.setRows('active_run_pointer', [{ scope: 'production', run_id: runId, revision, expected_trade_date: h.date }]);
  h.setRows('run_manifest', [{ run_id: runId, status: 'COMPLETE' }]);
  h.setRows('run_candidate_portfolio', [{ run_id: runId, candidate_key: 'portfolio' }]);
  h.setRows('run_candidate_decision', h.rows('etf_basic').map(({ code }) => ({ run_id: runId, code })));
  const failure = { code: '513310', source: 'tencent', reason: 'QFQ_UNAVAILABLE' };
  h.setRows('fetch_log', [
    { source: 'daily', publication_status: 'PUBLISHED', trade_date: h.date, fetch_time: '2026-12-01T14:00:00Z' },
    { source: 'daily', publication_status: 'BLOCKED', task_name: 'dailyFetch-retry',
      trade_date: '2026-12-02', fetch_time: '2026-12-02T14:40:00Z', ready_count: 3, expected_count: 5,
      missing_codes: ['513310', '159570'], provider_failures: [failure, failure] },
    { source: 'daily', task_name: 'daily', fetch_time: '2026-12-03T06:30:00Z' },
    { source: 'provider:clinicaltrials', status: 'success', fetch_time: '2026-12-03T00:32:30Z' },
    { source: 'provider:clinicaltrials', status: 'partial', fetch_time: '2026-12-03T05:02:31Z',
      error: 'CONNECT_TIMEOUT', provider_coverage: { affected_codes: ['159570'] } },
    { source: 'provider-success:clinicaltrials', status: 'success', fetch_time: '2026-12-03T05:02:31Z' }
  ]);
  const response = await request('fetchlog');
  assert.equal(response.code, 0);
  const health = adaptCoreFetchHealth(response.data);
  assert.equal(health.daily.publication, h.date + ' · r51');
  assert.equal(health.daily.latest.task, '定时补采');
  assert.equal(health.daily.latest.time, '2026-12-02 22:40');
  assert.equal(health.daily.latest.count, '3 / 5 只');
  assert.equal(health.daily.latest.missingCodes, '513310、159570');
  assert.equal(health.daily.latest.status, '本轮未发布');
  assert.deepEqual(health.daily.latest.failures, ['513310 · 腾讯 · 未返回前复权日线']);
  const trial = health.providers.find(row => row.title === 'ClinicalTrials.gov');
  assert.equal(trial.lastComplete, '2026-12-03 08:32');
  assert.equal(trial.lastPartial, '2026-12-03 13:02');
  assert.equal(trial.affectedCodes, '159570');
  assert.equal(trial.issue, '连接超时');
  assert.deepEqual(calls, []);
  assert.equal(h.writes.length, 0);
  assert.equal((await h.run({ httpMethod: 'GET', path: '/api/admin/fetchlog' })).code, 401);

  const old = adaptCoreFetchHealth({
    core_intel_health: { providers: [{ name: 'clinicaltrials', status: 'partial', last_success_at: '2026-12-03T05:02:31Z' }] }
  });
  assert.equal(old.providers[0].lastComplete, null);
  assert.equal(old.daily.latest, null);
});
