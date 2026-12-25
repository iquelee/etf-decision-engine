'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { COLLECTIONS } = require('../src/common/constants');
const { cloneJson } = require('./lib/clone-json');
const { readAccountSnapshots, readAccountLedger, readAccountOverview } = require('../src/common/utils/portfolio-account');

const CODE = '513310';
const OTHER = '515880';
const DATE = '2026-11-27';
const trade = (action, shares, price) => ({ trade_date: DATE, code: CODE, action, shares, price });

function fixture({ snapshots = [], trades = [], positions = [], prices = { [CODE]: 22, [OTHER]: 25 } } = {}) {
  const tables = {
    [COLLECTIONS.PORTFOLIO_SNAPSHOT]: snapshots,
    [COLLECTIONS.TRADE_LOG]: trades,
    [COLLECTIONS.PORTFOLIO_POSITION]: positions,
    [COLLECTIONS.ETF_DAILY]: Object.entries(prices).map(([code, close]) => ({ code, close, trade_date: DATE })),
    [COLLECTIONS.PARAM_CONFIG]: [{ key: 'admin_token', value: { v: 'fixture-token' } }]
  };
  let nextId = 1;
  const matches = (row, where) => Object.entries(where).every(([k, v]) => row[k] === v);
  const db = {
    async query(table, where = {}, { orderBy = [], limit, offset = 0 } = {}) {
      const rows = tables[table].filter((r) => matches(r, where));
      for (const { field, direction } of orderBy) {
        rows.sort((a, b) => (direction === 'desc' ? -1 : 1)
          * String(a[field] ?? '').localeCompare(String(b[field] ?? '')));
      }
      return cloneJson(rows.slice(offset, limit == null ? undefined : offset + limit));
    },
    async getEtf(code) { return { code }; },
    async getEtfList() { return [CODE, OTHER].map((code) => ({ code })); },
    async getPosition(code) { return cloneJson(positions.find((p) => p.code === code)); },
    async getById(table, id) { return cloneJson(tables[table].find((r) => r._id === id)); },
    async updateById(table, id, data) {
      const row = tables[table].find((r) => r._id === id);
      if (!row) return 0;
      Object.assign(row, data);
      return 1;
    },
    async removeById(table, id) {
      const rows = tables[table];
      const index = rows.findIndex((r) => r._id === id);
      if (index >= 0) rows.splice(index, 1);
    },
    async upsert(table, data, where) {
      const row = tables[table].find((r) => matches(r, where));
      if (row) Object.assign(row, data);
      else await this.getCollection(table).add(data);
    },
    getCollection(table) {
      return { async add(data) {
        const id = 'new-' + nextId++;
        tables[table].push({ ...data, _id: id });
        return { id };
      } };
    }
  };

  const filename = path.resolve(__dirname, '../cloudfunctions/adminGateway/index.js');
  const gateway = new Module(filename, module);
  gateway.filename = filename;
  gateway.require = (id) => {
    if (id === '@cloudbase/node-sdk') return { init: () => ({}) };
    if (id === './common/utils/db') return db;
    if (id === './common/utils/intel-refresh') return {};
    if (id.startsWith('./common/')) return require(path.resolve(__dirname, '../src', id));
    return require(id);
  };
  gateway._compile(fs.readFileSync(filename, 'utf8'), filename);
  const post = (body, route = 'trade') => gateway.exports.main({
    httpMethod: 'POST', path: '/api/admin/' + route, headers: { 'x-admin-token': 'fixture-token' }, body
  });
  const overview = async () => {
    const ledger = await readAccountLedger(db);
    return readAccountOverview(db, await readAccountSnapshots(db), positions, ledger);
  };
  return { db, post, overview, snapshots, trades, positions, quotes: tables[COLLECTIONS.ETF_DAILY] };
}

test('首笔成交初始化 10 万，买入、部分卖出和删除成交自动更新账户', async () => {
  const { post, overview, snapshots, positions } = fixture();
  const before = await overview();
  assert.deepEqual([before.total_asset, before.cash_balance, before.holdings_mv, before.total_pnl], [100000, 100000, 0, 0]);
  assert.equal(snapshots.length, 0, '查询不写快照');
  const bought = await post({ _op: 'create', ...trade('buy', 1000, 20) });
  assert.equal(bought.code, 0);
  assert.deepEqual([bought.data.sync.total_asset, bought.data.sync.cash_balance, bought.data.sync.position], [102000, 80000, 21.6]);
  assert.equal(snapshots[0].trade_cash_flow, -20000);
  assert.equal(snapshots[0].total_pnl, 2000);
  const sold = await post({ _op: 'create', ...trade('sell', 400, 22) });
  const afterSell = await overview();
  assert.deepEqual([afterSell.total_asset, afterSell.cash_balance, afterSell.total_pnl], [102000, 88800, 1200]);
  await post({ _op: 'delete', _id: sold.data.id });
  await post({ _op: 'delete', _id: bought.data.id });
  await post({ _op: 'delete', _id: bought.data.id });
  const afterDelete = await overview();
  assert.deepEqual([afterDelete.total_asset, afterDelete.cash_balance, afterDelete.total_pnl, positions[0].shares], [100000, 100000, 0, 0]);
});

test('已有账户保留快照现金，日线变化和改价、改标的都按同一基准计算', async () => {
  const { post, overview, quotes, positions } = fixture({
    snapshots: [{ _id: 'legacy', snapshot_date: DATE, cash_balance: 65000, holdings_mv: 22000, total_pnl: 9500 }],
    trades: [{ _id: 'buy', ...trade('buy', 1000, 20) }],
    positions: [{ code: CODE, shares: 1000, current_position: 25 }]
  });
  assert.equal((await overview()).total_pnl, 2000);
  quotes[0].close = 23;
  const updatedQuote = await overview();
  assert.deepEqual([updatedQuote.total_asset, updatedQuote.cash_balance, updatedQuote.total_pnl], [88000, 65000, 3000]);
  assert.equal(positions[0].current_position, 25, '查看估值不写策略使用的仓位');
  const edited = await post({ _op: 'update', _id: 'buy', code: OTHER, price: 21, position_after: 32 });
  assert.equal(edited.data.sync.manual, true);
  const updatedTrade = await overview();
  assert.deepEqual([updatedTrade.total_asset, updatedTrade.cash_balance, updatedTrade.total_pnl], [89000, 64000, 4000]);
  assert.equal(positions.find((p) => p.code === CODE).shares, 0);
  assert.equal(positions.find((p) => p.code === OTHER).current_position, 32);
  assert.equal((await post({ total_asset: 100000 }, 'portfolio/snapshot')).code, 410);
  assert.equal((await overview()).cash_balance, 64000);
});

test('只改备注时保留成交后的历史仓位，并且不回写账户仓位', async () => {
  const { post, positions, trades, snapshots } = fixture({
    trades: [{ _id: 'buy', ...trade('buy', 1000, 20), position_after: 21.6, amount: 20003 }],
    positions: [{ code: CODE, shares: 600, current_position: 13 }]
  });
  const edited = await post({
    _op: 'update', _id: 'buy', ...trade('buy', 1000, 20), position_after: 21.6, reason: '补记原因'
  });
  assert.equal(edited.code, 0);
  assert.equal(edited.data.sync, null);
  assert.equal(trades[0].reason, '补记原因');
  assert.deepEqual([trades[0].position_after, trades[0].amount, positions[0].current_position], [21.6, 20003, 13]);
  assert.equal(snapshots.length, 0);
});

test('旧账户保留原有核心仓，卖出先扣交易仓，清仓后两项归零', async () => {
  const { post, positions, trades } = fixture({
    snapshots: [{ _id: 'cash', snapshot_date: DATE, cash_balance: 80000 }],
    trades: [{ _id: 'buy', ...trade('buy', 1000, 20) }],
    positions: [{ code: CODE, shares: 1000, current_position: 21.6, core_position: 12.6, trade_position: 9 }]
  });
  const partial = await post({ _op: 'create', ...trade('sell', 400, 22) });
  assert.equal(partial.data.sync.position, 12.9);
  assert.deepEqual([positions[0].core_shares, positions[0].trade_shares, positions[0].split_status], [583, 17, 'CONFIRMED']);
  assert.equal(positions[0].avg_cost, 20);
  const cleared = await post({ _op: 'create', ...trade('sell', 600, 22), position_after: 11 });
  assert.equal(cleared.data.sync.manual, false);
  assert.equal(trades.find((row) => row._id === cleared.data.id).position_after, 0);
  const p = positions[0];
  assert.deepEqual([p.shares, p.current_position, p.core_position, p.trade_position, p.split_status],
    [0, 0, 0, 0, 'CONFIRMED']);
  assert.equal(p.avg_cost, null);
});

test('按确认等级分配新增份额，卖出及更正按登记时的比例回放', async () => {
  const { post, positions, trades } = fixture({
    positions: [{ code: CODE, shares: 0, current_position: 0, core_ratio_grade: 'B' }]
  });
  const first = await post({ _op: 'create', ...trade('buy', 1400, 20) });
  assert.equal(first.code, 0);
  const position = positions[0];
  const split = () => [position.shares, position.core_shares, position.trade_shares];
  assert.deepEqual(split(), [1400, 840, 560]);
  assert.equal(position.split_source, 'SYSTEM_TRADE_ALLOCATION');
  assert.equal(trades[0].split_core_ratio, 0.6);

  const sale = await post({ _op: 'create', ...trade('sell', 400, 20) });
  assert.deepEqual(split(), [1000, 840, 160]);
  const revision = position.split_revision;
  position.core_ratio_grade = 'D';
  await post({ _op: 'update', _id: first.data.id, price: 19 });
  assert.deepEqual(split(), [1000, 840, 160]);
  assert.equal(position.split_revision, revision);

  await post({ _op: 'update', _id: sale.data.id, shares: 650 });
  assert.deepEqual(split(), [750, 750, 0]);
  await post({ _op: 'delete', _id: sale.data.id });
  assert.deepEqual(split(), [1400, 840, 560]);

  const add = await post({ _op: 'create', ...trade('buy', 100, 20) });
  assert.deepEqual(split(), [1500, 840, 660], '降级后的新增份额进入交易仓，现有核心仓保持');
  assert.equal(trades.find((row) => row._id === add.data.id).split_core_ratio, 0.3);
});

test('旧有持仓自动初始化稳定分仓，缺少有效比例时保留待确认', async () => {
  const { post, positions } = fixture({
    snapshots: [{ _id: 'cash', snapshot_date: DATE, cash_balance: 70000 }],
    trades: [{ _id: 'buy', ...trade('buy', 1400, 20) }],
    positions: [{ code: CODE, shares: 1400, current_position: 30, core_ratio_grade: 'B',
      core_position: null, trade_position: null, split_status: 'UNCONFIRMED' }]
  });
  const sale = await post({ _op: 'create', ...trade('sell', 400, 20) });
  assert.equal(sale.code, 0);
  assert.deepEqual([positions[0].core_shares, positions[0].trade_shares], [840, 160]);

  const other = await post({ _op: 'create', ...trade('buy', 10, 25), code: OTHER, split_core_ratio: 1 });
  assert.equal(other.code, 0);
  const pending = positions.find((row) => row.code === OTHER);
  assert.deepEqual([pending.shares, pending.core_shares, pending.trade_shares, pending.split_status],
    [10, null, null, 'UNCONFIRMED']);
});

test('首次分配已有仓位无需新增成交，重复执行不改实际分仓和修订', async () => {
  const { post, positions, snapshots, trades } = fixture({
    trades: [{ _id: 'legacy', ...trade('buy', 1400, 20) }],
    positions: [{ _id: 'holding', code: CODE, shares: 1400, current_position: 1.9,
      core_ratio_grade: 'C', split_status: 'UNCONFIRMED' }]
  });
  assert.equal((await post({ _op: 'initialize_split', code: CODE })).data.initialized, true);
  const position = positions[0];
  assert.deepEqual([position.shares, position.current_position, position.core_shares, position.trade_shares,
    position.split_revision], [1400, 1.9, 700, 700, 1]);
  position.core_ratio_grade = 'A';
  assert.equal((await post({ _op: 'initialize_split', code: CODE })).data.initialized, false);
  assert.deepEqual([position.core_shares, position.trade_shares, position.split_revision], [700, 700, 1]);
  assert.equal(snapshots.length, 0);
  assert.equal(trades.length, 1);
});

test('成交落库后遇到仓位写失败，现金仍可从写前基准恢复', async () => {
  const { db, post, overview, trades } = fixture({
    snapshots: [{ _id: 'legacy', snapshot_date: DATE, cash_balance: 61000 }]
  });
  const upsert = db.upsert.bind(db);
  db.upsert = async (table, ...rest) => {
    if (table === COLLECTIONS.PORTFOLIO_POSITION) throw new Error('fixture position write failed');
    return upsert(table, ...rest);
  };
  await assert.rejects(post({ _op: 'create', ...trade('buy', 1000, 20) }), /fixture position write failed/);
  assert.equal(trades.length, 1);
  assert.equal((await overview()).cash_balance, 41000);
  db.upsert = upsert;
  await post({ _op: 'update', _id: trades[0]._id, price: 21 });
  assert.equal((await overview()).cash_balance, 40000);
});

test('有历史但没有现金基准时不注入 10 万，缺价也不按零市值估算', async () => {
  const historical = fixture({ trades: [{ _id: 'buy', ...trade('buy', 1000, 20) }] });
  assert.equal((await historical.overview()).account_status, 'cash_unconfirmed');
  assert.equal((await historical.post({ _op: 'create', ...trade('buy', 1, 20) })).code, 409);
  const missing = fixture({ snapshots: [{ cash_balance: 60000 }], trades: [trade('buy', 1000, 20)], prices: {} });
  const account = await missing.overview();
  assert.equal(account.account_status, 'valuation_incomplete');
  assert.deepEqual([account.cash_balance, account.total_asset, account.holdings_mv, account.total_pnl], [60000, null, null, null]);
});

test('引擎写建议时不回写旧实仓，快照读取最新已登记仓位', async () => {
  const filename = path.resolve(__dirname, '../cloudfunctions/runDecisionEngine/index.js');
  const source = fs.readFileSync(filename, 'utf8');
  const sections = [...source.matchAll(/\/\/ >>> v365-orch-zone: account_state([\s\S]*?)\/\/ <<< v365-orch-zone: account_state/g)]
    .map((entry) => entry[1]);
  const write = sections.find((section) => section.includes('db.upsert'));
  const snapshot = sections.find((section) => section.includes('positions: intendedPositions.map'));
  assert.ok(write && snapshot);

  const stale = { code: CODE, current_position: 15, shares: 300, core_position: 9, trade_position: 6 };
  const writes = [];
  await vm.runInNewContext('(async () => {' + write + '})()', {
    v365Mode: 'LEGACY',
    db: { upsert: async (collection, data) => { writes.push({ collection, data }); } },
    COLLECTIONS,
    etf: { code: CODE },
    result: { core_position: 9, trade_position: 6 },
    p: { position: stale, coreResolved: {} }
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].collection, COLLECTIONS.PORTFOLIO_POSITION);
  assert.equal(writes[0].data.suggested_core, 9);
  assert.equal(writes[0].data.suggested_trade, 6);
  for (const key of ['shares', 'current_position', 'avg_cost', 'core_position', 'trade_position', 'split_status']) {
    assert.equal(Object.hasOwn(writes[0].data, key), false, key);
  }

  const enforceWrites = [];
  const nextPositionState = [];
  await vm.runInNewContext('(async () => {' + write + '})()', {
    v365Mode: 'ENFORCE',
    db: { upsert: async (collection, data) => { enforceWrites.push({ collection, data }); } },
    COLLECTIONS,
    etf: { code: CODE },
    result: { core_position: 9, trade_position: 6 },
    p: { position: stale, coreResolved: {} },
    nextPositionState,
    extractPositionState: require('../src/common/utils/run-position-state').extractPositionState
  });
  assert.equal(enforceWrites.length, 0);
  assert.equal(nextPositionState.length, 1);
  assert.equal(nextPositionState[0].state.suggested_core, 9);

  const snapshotRows = vm.runInNewContext('({' + snapshot + '}).positions', {
    freshByCode: new Map([
      [CODE, { ...stale, shares: 0, current_position: 0 }],
      [OTHER, { ...stale, code: OTHER, shares: undefined, current_position: 0 }]
    ]),
    intendedPositions: [{ ...stale, suggested_position: 15 }, { ...stale, code: OTHER, suggested_position: 0 }],
    autoPnl: { perEtf: {} },
    inspectAccountPosition: require('../src/common/account-position').inspectAccountPosition
  });
  const [flat, unknown] = JSON.parse(JSON.stringify(snapshotRows));
  assert.deepEqual([flat.position, flat.shares, flat.core, flat.trade, flat.avg_cost, flat.value, flat.suggested_position],
    [0, 0, 0, 0, null, 0, 15]);
  assert.deepEqual([unknown.position, unknown.shares, unknown.core, unknown.trade, unknown.value], [null, null, null, null, null]);
});

test('正式批次保留计算时使用的分仓修订', async () => {
  const { createHarness } = require('./fixtures/core/qualified-core-harness');
  const harness = createHarness(path.resolve(__dirname, '../cloudfunctions/runDecisionEngine'), {
    common: path.resolve(__dirname, '../src/common')
  });
  const positions = harness.rows(COLLECTIONS.PORTFOLIO_POSITION);
  positions[0].split_revision = 3;
  positions[0].core_shares = 0;
  positions[0].trade_shares = 0;
  harness.setRows(COLLECTIONS.PORTFOLIO_POSITION, positions);
  assert.equal((await harness.run()).ok, true);
  const row = harness.rows('run_candidate_decision').find((item) => item.code === positions[0].code);
  assert.equal(row.account_split_revision, 3);
  assert.equal(harness.rows(COLLECTIONS.PORTFOLIO_POSITION)[0].split_revision, 3);
});
