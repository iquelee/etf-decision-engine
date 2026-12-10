'use strict';
const plan = require('./plan.json');let probe;
exports.main = async (event, context) => {
  if (!probe) {
    if (require('@cloudbase/node-sdk/package.json').version !== plan.sdk_version ||
      require('@cloudbase/database/package.json').version !== plan.database_version) throw Error('ISOLATED_VERSION_MISMATCH');
    probe = require('./runtime').createProbe({sdk: require('@cloudbase/node-sdk'), readSchedule: () => process.env[plan.schedule_env_name]});
  }
  return probe(event, context);
};
