'use strict';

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
  const valid = row.split_status !== 'UNCONFIRMED' && Number.isFinite(core) && core >= 0
    && Number.isFinite(trade) && trade >= 0 && Math.abs(core + trade - total) < 0.051;
  return {
    current_position: total, core_position: valid ? core : null, trade_position: valid ? trade : null,
    split_status: valid ? 'CONFIRMED' : 'UNCONFIRMED'
  };
}

/** Revalue a confirmed allocation. Trade records contain no core/trading lot attribution. */
function projectAccountPositionSplit(previous, shares, total) {
  if (shares === 0) return { core_position: 0, trade_position: 0, split_status: 'CONFIRMED' };

  const basis = inspectAccountPosition(previous);
  if (basis.split_status !== 'CONFIRMED' || previous.shares !== shares || basis.current_position <= 0) {
    return { split_status: 'UNCONFIRMED' };
  }
  const core = Math.min(total, Math.round(total * basis.core_position / basis.current_position * 10) / 10);
  return { core_position: core, trade_position: Math.round((total - core) * 10) / 10, split_status: 'CONFIRMED' };
}

module.exports = { inspectAccountPosition, projectAccountPositionSplit };
