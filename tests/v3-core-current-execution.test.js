'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const constants = require('../src/common/constants');

const source = fs.readFileSync(path.join(__dirname, '../cloudfunctions/apiGateway/index.js'), 'utf8');
const etf = { code: '513310', name: 'ETF', sector: 'storage' };
const flat = { code: etf.code, shares: 0, current_position: 0 };
const wait = { action: 'WAIT', suggested_position: 0, position_gap: 0, reason: 'ALREADY_FLAT' };

function fixture(position, finalAction, available = true, execution = {}, portfolio = null) {
  const decision = { code: etf.code, final_action: finalAction, final_target: 0,
    suggested_position: 8.3, position_gap: -4, ...execution };
  const db = {
    getEtf: async () => etf,
    getEtfList: async () => [etf],
    getLatestSnapshot: async () => null,
    getLatestFundamentalState: async () => null,
    getActiveRiskEvents: async () => [],
    getPosition: async () => position,
    getParamConfig: async () => ({ params: {} }),
    query: async (name, filter) => {
      if (name === constants.COLLECTIONS.PARAM_CONFIG && filter?.key === 'admin_token') return [{ value: { v: 'fixture' } }];
      return name === constants.COLLECTIONS.PORTFOLIO_POSITION && position ? [position] : [];
    }
  };
  const modules = {
    '@cloudbase/node-sdk': { init: () => ({}) },
    './common/utils/db': db,
    './common/utils/admin-auth': require('../src/common/utils/admin-auth'),
    './common/utils/cn-trading-calendar': require('../src/common/utils/cn-trading-calendar'),
    './common/constants': constants,
    './common/account-position': require('../src/common/account-position'),
    './common/utils/live-asset': require('../src/common/utils/live-asset'),
    './common/utils/portfolio-account': require('../src/common/utils/portfolio-account'),
    './common/utils/ml-shadow': {
      buildPortfolioMlShadow: () => ({}), buildEtfMlShadow: () => ({}), slimCardMlShadow: () => ({})
    },
    './common/utils/gen1-ui-view-model': {
      buildEtfUiViewModel: ({ decision: raw }) => ({ production: { action_code: raw?.final_action ?? null } }),
      buildLegacyNotice: () => ({}), buildSystemRuntime: () => ({})
    },
    './common/utils/v365-publish-store': { createCloudbaseStore: () => ({}) },
    './common/utils/v365-active-read': {
      readAuthoritativeDataset: async () => ({ available, portfolio, decision_map: { [etf.code]: decision } }),
      readActiveDecision: async () => ({ available, decision }),
      buildAuthoritativeProvenance: () => ({}),
      buildMutableStateProvenance: () => ({})
    },
    './common/utils/release-identity': { buildReleaseIdentity: () => ({}) }
  };
  const exports = {};
  vm.runInNewContext(source, { exports, console, require: (id) => modules[id] || {} }, { filename: 'apiGateway/index.js' });

  return async () => {
    const paths = ['/api/account/dashboard', '/api/account/etf/list', `/api/account/etf/${etf.code}`, '/api/portfolio'];
    const result = await Promise.all(paths.map(async (path) => {
      const http = await exports.main({ httpMethod: 'GET', path, headers: { 'x-admin-token': 'fixture' } });
      assert.equal(http.statusCode, 200, http.body);
      const response = JSON.parse(http.body);
      assert.equal(response.code, 0, response.message);
      return JSON.parse(JSON.stringify(response.data));
    }));
    return [result[0].cards[0], result[1].list[0], result[2], result[0].three_questions, result[3], result[0].overview];
  };
}

test('空仓后，当前读接口统一给出等待，保留发布时卖出动作和执行值', async () => {
  for (const action of ['STRATEGIC_REDUCE', 'TACTICAL_REDUCE', 'EXIT']) {
    const [card, list, detail, headline] = await fixture({ ...flat, core_position: 12.6, trade_position: 8.4 }, action)();
    for (const row of [card, list, detail]) assert.deepEqual(row.current_execution, wait);
    assert.equal(card.action, action);
    assert.equal(list.action, action);
    assert.equal(detail.decision.final_action, action);
    assert.equal(detail.decision.suggested_position, 8.3);
    assert.deepEqual([detail.position.core_position, detail.position.trade_position], [0, 0]);
    assert.equal(headline.most_defend, null);
  }
});

test('确认仓位与发布时不同时，暂停当前建议并保留归档动作', async () => {
  for (const [position, action] of [
    [{ ...flat, shares: 1 }, 'STRATEGIC_REDUCE'],
    [{ ...flat, shares: 1400, current_position: 1.9, core_position: 6, trade_position: 4 }, 'WAIT'],
    [flat, 'BUILD']
  ]) {
    const [card, list, detail, headline] = await fixture(position, action)();
    for (const row of [card, list, detail]) assert.deepEqual(row.current_execution, { reason: 'POSITION_CHANGED' });
    assert.equal(detail.decision.final_action, action);
    assert.equal(detail.position.split_status, position.shares > 0 ? 'UNCONFIRMED' : 'CONFIRMED');
    assert.equal(headline.most_defend, null);
    assert.equal(headline.most_worth, null);
  }
});

test('减仓方向的净调整为零时显示持有，实际分仓与归档动作各自保留', async () => {
  const held = { ...flat, shares: 1400, current_position: 1.9, core_position: null,
    trade_position: null, split_status: 'UNCONFIRMED' };
  const unchanged = { suggested_position: 1.9, position_gap: 0, risk_flag: 'NORMAL' };
  for (const action of ['STRATEGIC_REDUCE', 'TACTICAL_REDUCE']) {
    const [card, list, detail, headline] = await fixture(held, action, true, unchanged)();
    for (const row of [card, list, detail]) {
      assert.deepEqual(row.current_execution, {
        action: 'HOLD', suggested_position: 1.9, position_gap: 0, reason: 'NO_POSITION_ADJUSTMENT'
      });
    }
    assert.equal(card.action, action);
    assert.equal(detail.decision.final_action, action);
    assert.equal(detail.decision.final_target, 0);
    assert.equal(detail.position.split_status, 'UNCONFIRMED');
    assert.equal(detail.position.core_position, null);
    assert.equal(detail.position.trade_position, null);
    assert.equal(headline.most_defend, null);
  }

  for (const [position, action, decision, reason] of [
    [held, 'STRATEGIC_REDUCE', { ...unchanged, suggested_position: 1.5, position_gap: -0.4 }, 'POSITION_SPLIT_UNCONFIRMED'],
    [held, 'STRATEGIC_REDUCE', { ...unchanged, suggested_position: 1.88 }, 'POSITION_SPLIT_UNCONFIRMED'],
    [held, 'STRATEGIC_REDUCE', { ...unchanged, position_gap: null }, 'POSITION_SPLIT_UNCONFIRMED'],
    [held, 'STRATEGIC_REDUCE', { ...unchanged, risk_flag: 'RED' }, 'POSITION_SPLIT_UNCONFIRMED'],
    [held, 'STRATEGIC_REDUCE', { ...unchanged, risk_override: true }, 'POSITION_SPLIT_UNCONFIRMED'],
    [held, 'EXIT', unchanged, 'POSITION_SPLIT_UNCONFIRMED'],
    [{ ...held, shares: null }, 'STRATEGIC_REDUCE', unchanged, 'POSITION_SPLIT_UNCONFIRMED'],
    [{ ...held, current_position: 2 }, 'STRATEGIC_REDUCE', unchanged, 'POSITION_CHANGED']
  ]) {
    const [, , detail] = await fixture(position, action, true, decision)();
    assert.deepEqual(detail.current_execution, { reason });
  }
});

test('缺行或资料矛盾时不显示空仓，匹配发布仓位时仍展示正式建议', async () => {
  for (const position of [null, { ...flat, shares: null }, { ...flat, current_position: 1 }]) {
    const [card, list, detail] = await fixture(position, 'EXIT')();
    for (const row of [card, list, detail]) assert.deepEqual(row.current_execution, { reason: 'POSITION_UNCONFIRMED' });
    assert.deepEqual([card.current_position, list.current_position, detail.position.current_position], [null, null, null]);
  }
  const current = { ...flat, shares: 100, current_position: 12.3, core_position: 8.3, trade_position: 4 };
  const [card, list, detail, headline] = await fixture(current, 'STRATEGIC_REDUCE')();
  for (const row of [card, list, detail]) assert.equal(row.current_execution, null);
  assert.equal(headline.most_defend.code, etf.code);
  const [pendingCard, pendingList, pendingDetail, pendingHeadline] = await fixture({ ...current, trade_position: 9 }, 'STRATEGIC_REDUCE')();
  for (const row of [pendingCard, pendingList, pendingDetail]) {
    assert.deepEqual(row.current_execution, { reason: 'POSITION_SPLIT_UNCONFIRMED' });
  }
  assert.equal(pendingHeadline.most_defend, null);
  for (const row of (await fixture(flat, 'STRATEGIC_REDUCE', false)()).slice(0, 3)) {
    assert.equal(row.current_execution, null);
  }
});

test('仓位比例未变但账户分仓比正式批次更新时，先重新评估卖出量', async () => {
  const held = { ...flat, shares: 100, current_position: 12.3, core_position: 8.3, trade_position: 4,
    core_shares: 67, trade_shares: 33, split_opening_ratio: 0.6, split_source: 'SYSTEM_TRADE_ALLOCATION',
    split_revision: 3 };
  const [card, list, detail, headline] = await fixture(held, 'STRATEGIC_REDUCE', true,
    { account_split_revision: 2 })();
  for (const row of [card, list, detail]) assert.deepEqual(row.current_execution, { reason: 'POSITION_SPLIT_CHANGED' });
  assert.equal(headline.most_defend, null);
  assert.equal(detail.position.split_source, held.split_source);
  for (const key of ['core_shares', 'trade_shares', 'split_opening_ratio']) {
    assert.equal(Object.hasOwn(detail.position, key), false);
  }
  for (const row of (await fixture(held, 'STRATEGIC_REDUCE', true,
    { account_split_revision: 3 })()).slice(0, 3)) {
    assert.equal(row.current_execution, null);
  }
});

test('组合接口和标的接口对已空仓、缺份额和分仓异常使用同一口径', async () => {
  const stale = { ...flat, core_position: 9, trade_position: 6, avg_cost: 2 };
  const [, , flatDetail, , flatBook, flatOverview] = await fixture(stale, 'WAIT')();
  assert.deepEqual([flatBook.rows[0].current_position, flatBook.rows[0].core_position, flatBook.rows[0].trade_position], [0, 0, 0]);
  assert.equal(flatDetail.position.avg_cost, null);
  assert.equal(flatBook.summary.cash_ratio, 100);
  assert.equal(flatOverview.cash_ratio, 100);

  const [, , , , missingBook, missingOverview] = await fixture({ ...stale, shares: undefined }, 'WAIT')();
  assert.equal(missingBook.rows[0].current_position, null);
  assert.equal(missingBook.rows[0].add_space, null);
  assert.equal(missingBook.rows[0].over_max, null);
  assert.equal(missingBook.summary.tech_total, null);
  assert.equal(missingOverview.etf_total, null);
  assert.equal(missingOverview.cash_ratio, null);

  const [, , , , heldBook] = await fixture({ ...stale, shares: 1400, current_position: 1.9 }, 'WAIT')();
  assert.deepEqual([heldBook.rows[0].current_position, heldBook.rows[0].core_position, heldBook.rows[0].trade_position,
    heldBook.rows[0].split_status], [1.9, null, null, 'UNCONFIRMED']);
});


test('已发布的正式市场环境和动作原因在各读接口统一', async () => {
  const prior = { market_regime: 'defensive', decision_market_regime: 'crisis', snapshot_date: '2026-12-04' };
  const reason = { code: 'ADD_GAP_BELOW_THRESHOLD', text: '内部描述', gap_pp: 1.5, threshold_pp: 3 };
  const [card, list, detail, headline, portfolio, overview] = await fixture(flat, 'WAIT', true,
    { suggested_position: 0, position_gap: 0, decision_reason: reason }, prior)();
  assert.equal(overview.market_regime, 'crisis');
  assert.equal(overview.snapshot_market_regime, 'defensive');
  assert.equal(headline.market_status, constants.MARKET_REGIME_LABELS.crisis);
  assert.equal(portfolio.summary.market_regime, 'crisis');
  const expected = '目标差距 1.5 个百分点，常规加仓门槛 3 个百分点';
  assert.equal(card.wait_reason, expected);
  assert.equal(list.decision_reason.text, expected);
  assert.equal(detail.decision.decision_reason.text, expected);
});
