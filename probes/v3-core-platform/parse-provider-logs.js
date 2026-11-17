'use strict';
// Parses an already-collected CloudBase response; does not fetch or authenticate.
const assert = require('assert');
function timestamp(value) {
  assert(typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(value));
  const iso = value.replace(' ', 'T') + '+08:00';
  const epoch = Date.parse(iso);
  assert(Number.isSafeInteger(epoch));
  assert.strictEqual(new Date(epoch + 8 * 3600000).toISOString().slice(0, 23).replace('T', ' '), value);
  return epoch;
}
function parse(response, ids) {
  assert(response && response.success === true && response.data && response.data.hasMore === false);
  assert(Array.isArray(response.data.logs) && response.data.count === response.data.logs.length);
  assert(Array.isArray(ids) && ids.length === 3 && new Set(ids).size === 3);
  // Census the entire returned page before selecting START/END/Report. An
  // unexpected invocation may be a platform retry, even if the intended three
  // invocations all succeeded. Unknown IDs must not disappear in filtering.
  for (const row of response.data.logs) {
    assert(row && typeof row.requestId === 'string' && ids.includes(row.requestId), 'unexpected or missing request id');
  }
  const requests = ids.map((id, index) => {
    assert(typeof id === 'string' && /^[A-Za-z0-9_:-]{1,200}$/.test(id));
    const allowedSources = index === 1 ? ['TRIGGER_TIMER'] : ['API', 'TCB_API'];
    const rows = response.data.logs.filter(row => row.requestId === id);
    let source = null;
    const record = type => {
      const matches = rows.filter(row => typeof row.log === 'string' &&
        (type === 'Report' ? row.log.startsWith('Report RequestId: ' + id + ' ') : row.log === type + ' RequestId: ' + id));
      assert.strictEqual(matches.length, 1);
      assert(allowedSources.includes(matches[0].requestSource), 'unexpected requestSource for ' + id + ': ' + matches[0].requestSource);
      if (source === null) source = matches[0].requestSource;
      else assert.strictEqual(matches[0].requestSource, source, 'mixed requestSource within request ' + id);
      return matches[0];
    };
    const start = record('START'), end = record('END'), report = record('Report');
    assert.strictEqual(end.statusCode, '200'); assert.strictEqual(end.retCode, '0');
    assert.strictEqual(report.statusCode, '200'); assert.strictEqual(report.retCode, '0');
    const startMs = timestamp(start.timestamp), endMs = timestamp(end.timestamp);
    assert(endMs >= startMs);
    return {request_id: id, source, terminal: true, status: 200, ret: 0, start_epoch_ms: startMs, end_epoch_ms: endMs};
  });
  return {complete: true, requests};
}
module.exports = {parse, timestamp};
