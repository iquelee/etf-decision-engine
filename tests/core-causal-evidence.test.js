'use strict';
const assert = require('assert');
const {cloneJson} = require('./lib/clone-json');
const {evaluate} = require('../probes/v3-core-platform/causal-evidence');
const time = '2026-11-12T07:42:00.000Z';
function row(id, timer, marker) {
  return {protocol: 'core-platform-qualification-v1', status: timer ? 'NATIVE_TIMER_OBSERVED' : 'REJECTED_NON_TIMER',
    observation: {node_major: 24, environment_matches: true, function_name_matches: true, scheduled_for: time,
      runtime_instance: '0123456789abcdef01234567', request_id: id, trigger_source: timer ? 'timer' : null},
    event_shape: {unknown_key_count: 0, empty_metadata: true, exact_timer_keys: true, empty_message: true,
      trigger_name_matches: true, type_matches: true, time_matches: true},
    causal: {timer_request_id: marker, ambiguous: false}, business_executed: false, database_operations: 0, child_calls: 0};
}
const input = {before: row('before', false, null), native: row('native', true, 'native'), after: row('after', false, 'native'),
  prepared: {schedule: {scheduled_for: time}}, provider: {complete: true, requests: ['before', 'native', 'after'].map((id, i) =>
    ({request_id: id, source: i === 1 ? 'TRIGGER_TIMER' : 'API', terminal: true, status: 200, ret: 0}))}};
assert.strictEqual(evaluate(input).status, 'CAUSAL_MODEL_CANDIDATE_ONLY');
const tcbInput = cloneJson(input);
tcbInput.provider.requests[0].source = 'TCB_API';
tcbInput.provider.requests[2].source = 'TCB_API';
assert.strictEqual(evaluate(tcbInput).status, 'CAUSAL_MODEL_CANDIDATE_ONLY');
function reject(change) {const x = cloneJson(input); change(x); assert.strictEqual(evaluate(x).status, 'NOT_QUALIFIED');}
reject(x => x.after.causal.timer_request_id = null);
reject(x => x.after.causal.ambiguous = true);
reject(x => x.before.causal.timer_request_id = 'native');
reject(x => x.after.observation.runtime_instance = '1123456789abcdef01234567');
reject(x => x.after.observation.trigger_source = 'timer');
reject(x => x.provider.requests[1].source = 'API');
reject(x => x.provider.requests[1].source = 'TCB_API');
reject(x => x.provider.requests[0].source = 'TRIGGER_TIMER');
reject(x => x.provider.requests[1].terminal = false);
reject(x => x.provider.complete = false);
reject(x => x.provider.requests.push({...x.provider.requests[1], request_id: 'retry'}));
console.log('causal evidence remains model-only; negative cases rejected');
