'use strict';

const { COLLECTIONS } = require('../constants');
const { replayAverageCost, unrealizedPnl } = require('./pnl');
const {
  cashDeltaFromTrade, holdingsMarketValue, liveTotalAsset, roundMoney, snapshotHoldingsMv
} = require('./live-asset');

const INITIAL_CASH = 100000;
const isMoney = (value) => value != null && value !== '' && Number.isFinite(Number(value));

async function readAccountSnapshots(db) {
  const limit = 30;
  const options = { orderBy: [{ field: 'snapshot_date', direction: 'desc' }], limit }; // v365-reader-allow:mutable-axis (账户现金基准)
  const latest = await db.query(COLLECTIONS.PORTFOLIO_SNAPSHOT, {}, options);
  const hasMoney = (rows) => rows.some((row) => isMoney(row.cash_balance) || isMoney(row.total_asset));
  let page = latest;
  for (let offset = limit; page.length === limit && !hasMoney(page); offset += limit) {
    page = await db.query(COLLECTIONS.PORTFOLIO_SNAPSHOT, {}, { ...options, offset });
    if (hasMoney(page)) return [latest[0], ...page];
  }
  return latest;
}

async function readAccountLedger(db) {
  const trades = await db.query(COLLECTIONS.TRADE_LOG, {}, {
    orderBy: [{ field: 'trade_date', direction: 'asc' }]
  });
  const holdings = replayAverageCost(trades);
  const netShares = new Map();
  for (const trade of trades) {
    const signedShares = (trade.action === 'sell' ? -1 : 1) * Number(trade.shares);
    netShares.set(trade.code, (netShares.get(trade.code) ?? 0) + signedShares);
  }
  const complete = [...netShares].every(([code, shares]) => Number.isFinite(shares)
    && Math.abs(shares - (holdings[code]?.shares ?? 0)) < 0.000001);
  const cashFlow = roundMoney(trades.reduce((sum, trade) => sum + cashDeltaFromTrade(trade), 0));
  return { trades, holdings, cashFlow, complete };
}

/** A checkpoint pairs cash with the net flow already included in that cash. */
function accountCheckpoint(snapshots, ledger, positions) {
  const saved = snapshots.find((row) => isMoney(row.cash_balance) && isMoney(row.trade_cash_flow));
  if (saved) return { snapshot: saved, cash: Number(saved.cash_balance), flow: Number(saved.trade_cash_flow), recorded: true };

  const cashSnapshot = snapshots.find((row) => isMoney(row.cash_balance));
  if (cashSnapshot) return { snapshot: cashSnapshot, cash: Number(cashSnapshot.cash_balance), flow: ledger.cashFlow };

  const assetSnapshot = snapshots.find((row) => isMoney(row.total_asset));
  if (assetSnapshot) {
    const mv = snapshotHoldingsMv(assetSnapshot);
    if (isMoney(mv)) {
      return { snapshot: assetSnapshot, cash: roundMoney(Number(assetSnapshot.total_asset) - mv), flow: ledger.cashFlow };
    }
    return null;
  }

  if (ledger.trades.length
    || positions.some((row) => Number(row.shares) > 0 || Number(row.current_position) > 0)) return null;
  return { snapshot: null, cash: INITIAL_CASH, flow: 0 };
}

function checkpointCash(checkpoint, ledger) {
  return checkpoint && isMoney(ledger.cashFlow) ? roundMoney(checkpoint.cash + ledger.cashFlow - checkpoint.flow) : null;
}

async function valueAccountHoldings(db, ledger, positions) {
  const { holdings } = ledger;
  const untracked = positions.some((row) => !Object.hasOwn(holdings, row.code)
    && (Number(row.shares) > 0 || Number(row.current_position) > 0));
  const held = Object.keys(holdings).filter((code) => holdings[code].shares > 0);
  const priceEntries = await Promise.all(held.map(async (code) => {
    const rows = await db.query(COLLECTIONS.ETF_DAILY, { code }, {
      orderBy: [{ field: 'trade_date', direction: 'desc' }], limit: 1
    }).catch(() => []);
    return [code, Number(rows[0]?.close)];
  }));
  const prices = Object.fromEntries(priceEntries);
  const mv = holdingsMarketValue(holdings, prices);
  const complete = ledger.complete && !untracked && held.every((code) => Number.isFinite(prices[code]) && prices[code] > 0
    && Number.isFinite(holdings[code].avgCost) && holdings[code].avgCost > 0);
  const pnl = complete ? (held.length ? unrealizedPnl(holdings, prices) : 0) : null;
  return { mv, complete, pnl };
}

function accountOverview(cash, valuation, checkpoint) {
  const mv = valuation?.complete ? valuation.mv.total : null;
  const pnl = valuation?.pnl ?? null;
  return {
    total_asset: liveTotalAsset(mv, cash),
    cash_balance: cash,
    holdings_mv: mv,
    total_pnl: pnl,
    auto_pnl: pnl,
    asset_source: mv != null && cash != null ? (checkpoint?.snapshot ? 'live' : 'initial') : null,
    account_status: !valuation ? 'unavailable' : !valuation.complete ? 'valuation_incomplete' : cash == null ? 'cash_unconfirmed' : 'ready'
  };
}

async function readAccountOverview(db, snapshots, positions, ledger) {
  if (!ledger) return accountOverview(null, null, null);
  try {
    const checkpoint = snapshots ? accountCheckpoint(snapshots, ledger, positions) : null;
    return accountOverview(checkpointCash(checkpoint, ledger), await valueAccountHoldings(db, ledger, positions), checkpoint);
  } catch (_) {
    return accountOverview(null, null, null);
  }
}

module.exports = { readAccountSnapshots, readAccountLedger, accountCheckpoint, checkpointCash, valueAccountHoldings, readAccountOverview };
