'use strict';
// Separate isolated probe entry. Metadata-only, no SDK init or database use.
const plan = require('./causal-plan.json');
const {createCausalProbe} = require('./causal-probe');
let probe;
async function main(event, context) {
  if (!probe) {
    const sdk = require('@cloudbase/node-sdk');
    if (require('@cloudbase/node-sdk/package.json').version !== plan.sdk_version ||
        require('@cloudbase/database/package.json').version !== plan.database_version) throw Error('ISOLATED_SDK_VERSION_MISMATCH');
    probe = createCausalProbe({sdk, probePlan: plan, readSchedule: () => process.env[plan.schedule_env_name]});
  }
  const result = await probe(event, context);
  console.log('V3_CORE_CAUSAL_QUAL_V1 ' + JSON.stringify(result));
  return result;
}
module.exports = {main};
