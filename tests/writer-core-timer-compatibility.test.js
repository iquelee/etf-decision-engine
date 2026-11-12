'use strict';
const assert = require('assert');
const {createTimerIdentity, coreProducers, message} = require('../release/writer-timer-identity');
const {productionNamespace: ns} = require('../release/writer-journal-cloudbase');
const {fixture} = require('./writer-worker-bootstrap.test');
const cases = [
  ['fetchDailyData', 'dailyFetch-2200', '2026-11-12T14:00:00Z'],
  ['materializeIndicators', 'dailyPipeline-0800', '2026-11-12T00:00:00Z'],
  ['fetchRealtimeData', 'realtime-5min', '2026-11-12T01:05:00Z'],
  ['fetchFundamentalNews', 'newsFetch-1630', '2026-11-12T08:30:00Z'],
  ['fetchFundamentalNews', 'intelFetch-30min', '2026-11-12T08:30:00Z'],
  ['extractFundamental', 'newsExtract-1640', '2026-11-12T08:40:00Z'],
  ['extractFundamental', 'intelExtract-30min', '2026-11-12T08:35:00Z']
];
async function main() {
  assert.strictEqual(coreProducers.length, 5);
  for (const [producer, TriggerName, Time] of cases) {
    const input = {Type: 'Timer', TriggerName, Time, Message: ''};
    const f = await fixture(producer), before = f.b.calls.length;
    for (const source of [undefined, 'sdk', 'http']) {
      f.state.triggerSource = source;
      assert.strictEqual((await f.bootstrap.main(input, f.context)).executed, false);
      assert.strictEqual((await f.bootstrap.main({...input, TRIGGER_SRC: 'timer'}, f.context)).executed, false);
    }
    f.state.triggerSource = 'timer';
    const missing = {...input};delete missing.Message;
    for (const bad of [missing, ...[null, {}, false, 'unexpected'].map(Message => ({...input, Message})),
      {...input, force: true}, {...input, TriggerName: 'unknown'}, {...input, Time: Time.replace('Z', '+00:00')},
      {...input, Time: Time.replace(':00Z', ':01Z')}, {...input, tcbContext: {TRIGGER_SRC: 'timer'}}])
      assert.strictEqual((await f.bootstrap.main(bad, f.context)).executed, false);
    f.state.cloudEnvironment = 'elsewhere';
    assert.strictEqual((await f.bootstrap.main(input, f.context)).executed, false);f.state.cloudEnvironment = ns.environment;
    f.state.node = 16;assert.strictEqual((await f.bootstrap.main(input, f.context)).executed, false);f.state.node = 24;
    assert.strictEqual((await f.bootstrap.main(input, {function_name: 'other'})).executed, false);
    assert.strictEqual(f.b.calls.length, before);assert.strictEqual(f.state.inits.length, 0);
    assert.deepStrictEqual(await f.bootstrap.main(input, f.context), {ok: false, echoed: input});
    const writes = () => f.b.calls.filter(c => /insert|modify/.test(c.action)).length;
    const writeCount = writes();
    assert.strictEqual((await f.bootstrap.main({...input, Message: message, Time: Time.replace('Z', '.000Z')},
      {...f.context, request_id: 'another-attempt'})).reason, 'ALREADY_COMPLETE');
    assert.strictEqual(f.state.loads, 1);assert.strictEqual(writes(), writeCount);
    assert(f.state.contextArguments.every(args => args.length === 0));
  }
  for (const producer of ['runGen1ShadowEod', 'runGen2ShadowEod']) {
    const f = await fixture(producer);f.state.triggerSource = 'timer';
    const gen2 = producer === 'runGen2ShadowEod';
    assert.strictEqual((await f.bootstrap.main({Type: 'Timer', Message: '',
      TriggerName: gen2 ? 'gen2-eod-weekdays-2230' : 'gen1-eod-weekdays-2220',
      Time: gen2 ? '2026-11-12T14:30:00Z' : '2026-11-12T14:20:00Z'}, f.context)).executed, false);
    assert.strictEqual(f.state.inits.length, 0);
    assert.throws(() => createTimerIdentity({producer, target: producer + 'Node24', environment: ns.environment,
      runtimeIdentity: () => ({}), profile: 'cloudbase-core-v1'}), /Core timer profile/);
  }
  for (const overrides of [{owner: 'old'}, {environment: 'elsewhere'}, {profile: 'unknown'}])
    assert.throws(() => createTimerIdentity({producer: 'fetchDailyData', target: 'fetchDailyDataNode24',
      environment: ns.environment, runtimeIdentity: () => ({}), profile: 'cloudbase-core-v1', ...overrides}));
  console.log(JSON.stringify({status: 'MODEL_ONLY', core_triggers: cases.length, empty_message_dedup: true,
    gen_contracts_unchanged: true, actual_platform_event: 'NOT_PROVEN'}));
}
main().catch(error => {console.error(error);process.exitCode = 1;});
