'use strict';
// Metadata-only isolated probe. No SDK init, storage, child RPC, secret or
// production module is used. A successful return never means business ran.
const crypto = require('crypto');
const plan = require('./plan.json');
const instance = crypto.randomBytes(12).toString('hex');
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.000)?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z');
function createProbe({sdk, nodeVersion = () => process.versions.node,
  readSchedule = () => process.env[plan.schedule_env_name], runtimeInstance = instance,
  observe = row => console.log('V3_CORE_PLATFORM_QUAL_V1 ' + JSON.stringify(row)), probePlan = plan}) {
  return async function main(event, context) {
    // Only select the two public SDK metadata fields. Never return or log its
    // complete context, process.env, original event, headers or error messages.
    let result;
    try {
      const cloud = sdk.getCloudbaseContext(); // Deliberately NO event argument.
      const version = nodeVersion(), scheduled = readSchedule();
      const source = typeof cloud.TRIGGER_SRC === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(cloud.TRIGGER_SRC) ? cloud.TRIGGER_SRC : null;
      const observation = {node_version: version, node_major: Number(version.split('.')[0]),
        environment_matches: (cloud.TCB_ENV || cloud.SCF_NAMESPACE) === probePlan.environment,
        function_name_matches: context && context.function_name === probePlan.function_name,
        trigger_source: source, runtime_instance: runtimeInstance,
        request_id: context && typeof context.request_id === 'string' && /^[A-Za-z0-9_:-]{1,200}$/.test(context.request_id) ? context.request_id : null,
        scheduled_for: utc(scheduled) ? new Date(scheduled).toISOString() : null};
      const plain = event && typeof event === 'object' && !Array.isArray(event);
      const e = plain ? {...event} : {};
      const known = ['Message', 'Time', 'TriggerName', 'Type', 'tcbContext', 'userInfo'];
      const eventShape = {known_keys: Object.keys(e).filter(key => known.includes(key)).sort(),
        unknown_key_count: Object.keys(e).filter(key => !known.includes(key)).length};
      let metadataEmpty = true;
      for (const key of ['tcbContext', 'userInfo']) if (Object.hasOwn(e, key)) {
        const v = e[key];metadataEmpty = metadataEmpty && v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
        delete e[key];
      }
      eventShape.empty_metadata = metadataEmpty;
      eventShape.exact_timer_keys = plain && JSON.stringify(Object.keys(e).sort()) === JSON.stringify(['Message', 'Time', 'TriggerName', 'Type']);
      eventShape.empty_message = e.Message === '';
      eventShape.trigger_name_matches = e.TriggerName === probePlan.timer_name;
      eventShape.type_matches = e.Type === 'Timer';
      eventShape.time_matches = utc(e.Time) && utc(scheduled) && Date.parse(e.Time) === Date.parse(scheduled);
      const valid = observation.node_major === 24 && observation.environment_matches && observation.function_name_matches &&
        observation.scheduled_for !== null;
      result = {protocol: 'core-platform-qualification-v1', status: !valid ? 'NOT_QUALIFIED' :
        source !== 'timer' ? 'REJECTED_NON_TIMER' : metadataEmpty && eventShape.exact_timer_keys && eventShape.empty_message &&
          eventShape.trigger_name_matches && eventShape.type_matches && eventShape.time_matches ? 'NATIVE_TIMER_OBSERVED' : 'NOT_QUALIFIED',
        observation, event_shape: eventShape, business_executed: false, database_operations: 0, child_calls: 0};
    } catch (_) {
      result = {protocol: 'core-platform-qualification-v1', status: 'NOT_QUALIFIED', reason: 'RUNTIME_METADATA_UNAVAILABLE',
        business_executed: false, database_operations: 0, child_calls: 0};
    }
    observe(result);return result;
  };
}
let native;
async function main(event, context) {
  if (!native) {
    const sdk = require('@cloudbase/node-sdk');
    if (require('@cloudbase/node-sdk/package.json').version !== plan.sdk_version ||
      require('@cloudbase/database/package.json').version !== plan.database_version) throw Error('ISOLATED_SDK_VERSION_MISMATCH');
    native = createProbe({sdk});
  }
  return native(event, context);
}
module.exports = {createProbe, main};
