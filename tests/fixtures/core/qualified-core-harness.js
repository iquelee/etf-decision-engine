'use strict';

const fs = require('fs');
const path = require('path');
const { createHarness: legacyHarness } = require('../../../scripts/lib/rde-offline-harness');

function createHarness(root, options = {}) {
  const harness = legacyHarness(root, options);
  const common = options.common || path.join(root, 'common');
  if (!fs.existsSync(path.join(common, 'utils/core-daily-input.js'))) return harness;

  const daily = harness.load('./common/utils/core-daily-input');
  const indicators = harness.load('./common/utils/indicators');
  const { DEFAULT_PARAMS } = harness.load('./common/constants');
  const byCode = new Map();
  for (const row of harness.rows('etf_daily')) {
    let series = byCode.get(row.code);
    if (!series) {
      series = [];
      byCode.set(row.code, series);
    }
    series.push(row);
  }
  const bars = [];
  const snapshots = [];
  for (const [code, series] of byCode) {
    const tagged = daily.tagCoreDailySeries(series.slice(-360).map(row => ({ ...row, source: 'tencent' })));
    const snapshot = indicators.computeSnapshot(tagged, DEFAULT_PARAMS,
      { code, calc_date: harness.date, premium_rate: 0, version: 1 });
    snapshot.core_daily_input = daily.readCoreDailySeries(tagged, harness.date).evidence;
    bars.push(...tagged);
    snapshots.push(snapshot);
  }
  harness.setRows('etf_daily', bars);
  harness.setRows('indicator_snapshot', snapshots);

  // These review tests do not seed legacy history. The scalar-only SDK model
  // therefore returns an empty legacy segment for each synthetic date selector.
  const command = harness.load('./common/utils/db').getCommand();
  for (const name of ['lt', 'lte', 'gte', 'and']) {
    command[name] = (...args) => ({ [name]: args });
  }
  return harness;
}

module.exports = { createHarness };
