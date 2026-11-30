'use strict';

const { CORE_RATIOS } = require('./constants');
const { sortTradesAsc } = require('./utils/pnl');

const SYSTEM_SPLIT = 'SYSTEM_TRADE_ALLOCATION';
const validRatio = (ratio) => Number.isFinite(ratio) && ratio >= 0 && ratio <= 1;
const sameShares = (left, right) => Math.abs(left - right) < 0.000001;

function inspectAccountPosition(row) {
  const total = row?.current_position;
  const shares = row?.shares;
  if (!Number.isFinite(total) || total < 0 || shares < 0
    || (total === 0 && !Number.isFinite(shares)) || (shares === 0 && total !== 0)) {
    return { current_position: null, core_position: null, trade_position: null, split_status: 'UNCONFIRMED' };
  }
  if (shares === 0) {
    return { current_position: 0, core_position: 0, trade_position: 0, split_status: 'CONFIRMED' };
  }
  const core = row.core_position;
  const trade = row.trade_position;
  const quantitiesMatch = row.split_source !== SYSTEM_SPLIT || (
    Number.isFinite(row.core_shares) && row.core_shares >= 0 &&
    Number.isFinite(row.trade_shares) && row.trade_shares >= 0 &&
    sameShares(row.core_shares + row.trade_shares, shares)
  );
  const valid = row.split_status !== 'UNCONFIRMED' && Number.isFinite(core) && core >= 0
    && Number.isFinite(trade) && trade >= 0 && Math.abs(core + trade - total) < 0.051 && quantitiesMatch;
  return {
    current_position: total, core_position: valid ? core : null, trade_position: valid ? trade : null,
    split_status: valid ? 'CONFIRMED' : 'UNCONFIRMED'
  };
}

function confirmedCoreRatio(position, tradeDate) {
  const changedAt = position?.core_ratio_changed_at;
  const effectiveDate = changedAt instanceof Date ? changedAt.toISOString().slice(0, 10) : String(changedAt || '').slice(0, 10);
  if (tradeDate && effectiveDate && tradeDate < effectiveDate) return null;
  const grade = position?.core_ratio_grade;
  return Object.hasOwn(CORE_RATIOS, grade) ? CORE_RATIOS[grade] : null;
}

function openingCoreRatio(position) {
  if (validRatio(position?.split_opening_ratio)) return position.split_opening_ratio;
  const basis = inspectAccountPosition(position);
  if (basis.current_position > 0 && basis.split_status === 'CONFIRMED' && position.split_source !== SYSTEM_SPLIT) {
    return Math.min(1, basis.core_position / basis.current_position);
  }
  return confirmedCoreRatio(position);
}

function targetCoreShares(shares, ratio) {
  return Math.min(shares, Math.round(shares * ratio));
}

/** Legacy trades establish the opening holding. Captured ratios make corrections replayable. */
function replayAccountSplits(trades, positions) {
  const openingRatios = new Map(positions.map((position) => [position.code, openingCoreRatio(position)]));
  const splits = new Map();

  for (const trade of sortTradesAsc(trades)) {
    const quantity = Number(trade.shares);
    if (!Number.isFinite(quantity) || quantity <= 0 || !(Number(trade.price) > 0)) continue;
    if (trade.action !== 'buy' && trade.action !== 'sell') continue;
    const openingRatio = openingRatios.get(trade.code) ?? null;
    const split = splits.get(trade.code) || { shares: 0, coreShares: null, managed: false, invalid: false, openingRatio };
    splits.set(trade.code, split);
    const captured = Object.hasOwn(trade, 'split_core_ratio');
    const ratio = captured ? trade.split_core_ratio : openingRatio;
    if (captured && !split.managed) {
      if (validRatio(openingRatio)) split.coreShares = targetCoreShares(split.shares, openingRatio);
      split.managed = true;
    }

    if (trade.action === 'sell') {
      if (quantity > split.shares && !sameShares(quantity, split.shares)) split.invalid = true;
      split.shares = Math.max(0, split.shares - quantity);
      if (split.managed && split.coreShares != null) split.coreShares = Math.min(split.coreShares, split.shares);
      continue;
    }

    const nextShares = split.shares + quantity;
    if (split.managed) {
      if (validRatio(ratio)) {
        const coreBefore = split.coreShares ?? targetCoreShares(split.shares, ratio);
        const missingCore = Math.max(0, targetCoreShares(nextShares, ratio) - coreBefore);
        split.coreShares = coreBefore + Math.min(quantity, missingCore);
      } else {
        split.coreShares = null;
      }
    }
    split.shares = nextShares;
  }

  for (const split of splits.values()) {
    if (!split.managed && validRatio(split.openingRatio)) {
      split.coreShares = targetCoreShares(split.shares, split.openingRatio);
    }
  }
  return splits;
}

function projectAccountPositionSplit(previous, shares, total, split) {
  const openingRatio = split?.openingRatio ?? openingCoreRatio(previous);
  const coreShares = shares === 0 ? 0 : (
    split && !split.invalid && split.coreShares != null && sameShares(shares, split.shares)
      ? Math.min(shares, split.coreShares) : null
  );
  const tradeShares = coreShares == null ? null : shares - coreShares;
  const confirmed = coreShares != null;
  const core = confirmed ? (shares === 0 ? 0 : Math.min(total, Math.round(total * coreShares / shares * 10) / 10)) : null;
  const previousRevision = previous?.split_revision ?? 0;
  const splitChanged = coreShares !== (previous?.core_shares ?? null) || tradeShares !== (previous?.trade_shares ?? null);
  return {
    core_shares: coreShares,
    trade_shares: tradeShares,
    core_position: core,
    trade_position: confirmed ? Math.round((total - core) * 10) / 10 : null,
    split_status: confirmed ? 'CONFIRMED' : 'UNCONFIRMED',
    split_source: confirmed ? SYSTEM_SPLIT : null,
    split_revision: splitChanged ? previousRevision + 1 : previousRevision,
    split_opening_ratio: openingRatio
  };
}

/** Summarize registered holdings. Sector totals and cash require complete inputs. */
function bookFromRegisteredPositions(etfs, positions) {
  const technologySectors = ['storage', 'ai_network', 'semi_equip'];
  const roundPct = (value) => Math.round(value * 10) / 10;
  const byCode = new Map((positions || []).map((row) => [row.code, row]));
  const rows = (etfs || []).map(({ code, sector }) => ({
    code, sector, current: inspectAccountPosition(byCode.get(code)).current_position
  }));
  const sum = (items) => roundPct(items.reduce((total, row) => total + row.current, 0));
  const sectorTotal = (sectors) => {
    const items = rows.filter((row) => sectors.includes(row.sector));
    return items.every((row) => row.current !== null) ? sum(items) : null;
  };
  const known = rows.filter((row) => row.current !== null);
  const total = sum(known);
  return {
    tech_position: sectorTotal(technologySectors),
    semi_position: sectorTotal(['storage', 'semi_equip']),
    gold_position: sectorTotal(['gold']),
    drug_position: rows.find((row) => row.code === '159570')?.current ?? null,
    cash_ratio: known.length === rows.length ? roundPct(Math.max(0, 100 - total)) : null,
    etf_total: rows.length && !known.length ? null : total
  };
}

module.exports = {
  SYSTEM_SPLIT, confirmedCoreRatio, replayAccountSplits,
  inspectAccountPosition, projectAccountPositionSplit, bookFromRegisteredPositions
};
