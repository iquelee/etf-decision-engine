'use strict';
const assert = require('assert');
const {createCausalProbe} = require('../probes/v3-core-platform/causal-probe');
const plan = require('../probes/v3-core-platform/plan.json');
const schedule = '2026-11-12T07:42:00.000Z';
const event = {Type: 'Timer', TriggerName: plan.timer_name, Time: schedule, Message: ''};
let source = null;
const make = () => createCausalProbe({sdk: {getCloudbaseContext: () => ({TCB_ENV: plan.environment, TRIGGER_SRC: source})},
  nodeVersion: () => '24.11.1', readSchedule: () => schedule, runtimeInstance: '0123456789abcdef01234567'});
const ctx = request_id => ({request_id, function_name: plan.function_name});
(async () => {
  const warm = make(), cold = make();
  assert.strictEqual((await warm(event, ctx('before'))).causal.timer_request_id, null);
  source = 'timer';
  assert.strictEqual((await warm({...event, Message: 'bad'}, ctx('invalid'))).causal.timer_request_id, null);
  const timer = await warm(event, ctx('native'));
  assert.strictEqual(timer.causal.timer_request_id, 'native');
  source = null;
  const after = await warm(event, ctx('after'));
  assert.strictEqual(after.status, 'REJECTED_NON_TIMER');
  assert.deepStrictEqual(after.causal, {timer_request_id: 'native', ambiguous: false});
  assert.strictEqual((await cold(event, ctx('cold'))).causal.timer_request_id, null);
  source = 'timer'; await warm(event, ctx('retry'));
  source = null; assert.strictEqual((await warm(event, ctx('after-retry'))).causal.ambiguous, true);
  console.log('causal marker: same instance, invalid timer, cold and retry cases passed');
})().catch(error => {console.error(error); process.exitCode = 1;});
