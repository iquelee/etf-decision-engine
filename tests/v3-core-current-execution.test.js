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

function fixture(position, finalAction, available = true) {
  const decision = { code: etf.code, final_action: finalAction, final_target: 0, suggested_position: 8.3, position_gap: -4 };
  const db = {
    getEtf: async () => etf,
    getEtfList: async () => [etf],
    getLatestSnapshot: async () => null,
    getLatestFundamentalState: async () => null,
    getActiveRiskEvents: async () => [],
    getPosition: async () => position,
    getParamConfig: async () => ({ params: {} }),
    query: async (name) => name === constants.COLLECTIONS.PORTFOLIO_POSITION && position ? [position] : []
  };
  const modules = {
    '@cloudbase/node-sdk': { init: () => ({}) },
    './common/utils/db': db,
    './common/constants': constants,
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
      readAuthoritativeDataset: async () => ({ available, decision_map: { [etf.code]: decision } }),
      readActiveDecision: async () => ({ available, decision }),
      buildAuthoritativeProvenance: () => ({}),
      buildMutableStateProvenance: () => ({})
    },
    './common/utils/release-identity': { buildReleaseIdentity: () => ({}) }
  };
  const exports = {};
  vm.runInNewContext(source, { exports, console, require: (id) => modules[id] || {} }, { filename: 'apiGateway/index.js' });

  return async () => {
    const paths = ['/api/dashboard', '/api/etf/list', `/api/etf/${etf.code}`];
    const result = await Promise.all(paths.map(async (path) => {
      const response = await exports.main({ httpMethod: 'GET', path });
      assert.equal(response.code, 0, response.message);
      return JSON.parse(JSON.stringify(response.data));
    }));
    return [result[0].cards[0], result[1].list[0], result[2]];
  };
}

test('空仓后，当前读接口统一给出等待，保留发布时卖出动作和执行值', async () => {
  for (const action of ['STRATEGIC_REDUCE', 'TACTICAL_REDUCE', 'EXIT']) {
    const [card, list, detail] = await fixture(flat, action)();
    for (const row of [card, list, detail]) assert.deepEqual(row.current_execution, wait);
    assert.equal(card.action, action);
    assert.equal(list.action, action);
    assert.equal(detail.decision.final_action, action);
    assert.equal(detail.decision.suggested_position, 8.3);
  }
});

test('份额非零、仓位资料缺失、建仓动作或无正式决策时，保留现有口径', async () => {
  for (const [position, action, available] of [
    [{ ...flat, shares: 1 }, 'STRATEGIC_REDUCE', true],
    [{ ...flat, shares: null }, 'STRATEGIC_REDUCE', true],
    [{ ...flat, current_position: 1 }, 'STRATEGIC_REDUCE', true],
    [null, 'STRATEGIC_REDUCE', true],
    [flat, 'BUILD', true],
    [flat, 'STRATEGIC_REDUCE', false]
  ]) {
    for (const row of await fixture(position, action, available)()) assert.equal(row.current_execution, null);
  }
});
