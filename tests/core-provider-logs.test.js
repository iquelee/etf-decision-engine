'use strict';
const assert = require('assert');
const {cloneJson} = require('./lib/clone-json');
const {parse, timestamp} = require('../probes/v3-core-platform/parse-provider-logs');
const ids = ['api-before', 'timer', 'api-after'];
const logs = ids.flatMap((id, i) => ['START', 'END', 'Report'].map((type, n) => ({requestId: id,
  log: type + ' RequestId: ' + id + (type === 'Report' ? ' Duration: 1ms' : ''),
  timestamp: `2026-11-12 15:42:0${i}.${n === 0 ? '001' : '002'}`,
  requestSource: i === 1 ? 'TRIGGER_TIMER' : 'API', statusCode: n ? '200' : '202', retCode: n ? '0' : '2'})));
const input = {success: true, data: {count: logs.length, hasMore: false, logs}};
const parsed = parse(input, ids);
assert(parsed.requests[1].end_epoch_ms < parsed.requests[2].start_epoch_ms);
const tcbInput = cloneJson(input);
for (const row of tcbInput.data.logs) {
  if (row.requestSource === 'API') row.requestSource = 'TCB_API';
}
const parsedTcb = parse(tcbInput, ids);
assert.strictEqual(parsedTcb.requests[0].source, 'TCB_API');
assert.strictEqual(parsedTcb.requests[1].source, 'TRIGGER_TIMER');
assert.strictEqual(parsedTcb.requests[2].source, 'TCB_API');
function fails(change) {const x = cloneJson(input); change(x); assert.throws(() => parse(x, ids));}
fails(x => x.data.hasMore = true);
fails(x => {x.data.logs.push(x.data.logs[0]); x.data.count++;});
fails(x => x.data.logs[4].requestSource = 'API');
fails(x => x.data.logs[4].requestSource = 'TCB_API');
fails(x => x.data.logs[0].requestSource = 'TRIGGER_TIMER');
fails(x => x.data.logs[1].requestSource = 'TCB_API');
fails(x => x.data.logs[4].retCode = '2');
fails(x => x.data.logs[3].timestamp = '2026-02-30 15:42:00.000');
fails(x => {x.data.logs.push({...x.data.logs[3], requestId: 'extra-retry', log: 'START RequestId: extra-retry'}); x.data.count++;});
fails(x => {x.data.logs.push({...x.data.logs[3], requestId: ''}); x.data.count++;});
assert.throws(() => timestamp('2026-11-12 15:42:00'));
assert.throws(() => parse(input, ['timer', 'timer', 'api-after']));
console.log('provider log parsing: pagination, provenance fields, ordering and ambiguity checks passed');
