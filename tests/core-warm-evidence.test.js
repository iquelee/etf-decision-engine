'use strict';
const assert = require('assert');
const {cloneJson} = require('./lib/clone-json');
const {evaluate} = require('../probes/v3-core-platform/warm-evidence');
const scheduled = '2026-11-12T07:42:00.000Z';
function observation(id, source, instance = '0123456789abcdef01234567') {
  return {protocol: 'core-platform-qualification-v1', status: source === 'timer' ? 'NATIVE_TIMER_OBSERVED' : 'REJECTED_NON_TIMER',
    observation: {node_major: 24, environment_matches: true, function_name_matches: true, scheduled_for: scheduled,
      runtime_instance: instance, request_id: id, trigger_source: source},
    event_shape: {unknown_key_count: 0, empty_metadata: true, exact_timer_keys: true, empty_message: true,
      trigger_name_matches: true, type_matches: true, time_matches: true},
    business_executed: false, database_operations: 0, child_calls: 0};
}
const input = {before: observation('before', null), native: observation('native', 'timer'), after: observation('after', null),
  prepared: {schedule: {scheduled_for: scheduled}}, provider: {complete: true, requests: [
    {request_id: 'before', source: 'API', terminal: true, status: 200, ret: 0},
    {request_id: 'native', source: 'TRIGGER_TIMER', terminal: true, status: 200, ret: 0, end_epoch_ms: 1000},
    {request_id: 'after', source: 'API', terminal: true, status: 200, ret: 0, start_epoch_ms: 1001} ]}};
assert.strictEqual(evaluate(input).status, 'NOT_QUALIFIED_TIME_SEMANTICS_UNVERIFIED');
function rejected(change) {const x = cloneJson(input);change(x);assert.strictEqual(evaluate(x).status, 'NOT_QUALIFIED');}
rejected(x => x.after.observation.runtime_instance = '1123456789abcdef01234567');
rejected(x => x.after.observation.trigger_source = 'timer');
rejected(x => x.provider.complete = false);
rejected(x => x.provider.requests[1].source = 'API');
rejected(x => x.provider.requests[2].start_epoch_ms = 1000);
rejected(x => delete x.provider.requests[1].end_epoch_ms);
rejected(x => x.provider.requests[2].ret = 1);
rejected(x => x.provider.requests[2].request_id = 'native');
console.log('warm evidence: observed transition and fail-closed cases passed');
