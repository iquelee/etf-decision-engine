'use strict';
// Offline evidence evaluation only. No invocation, credentials, or cloud access.
const {qualify} = require('./requests');

function evaluate({before, native, after, prepared, provider}) {
  try {
    qualify({before, native, after, prepared});
    if (!provider || provider.complete !== true || !Array.isArray(provider.requests) || provider.requests.length !== 3)
      throw Error('incomplete provider evidence');
    const observations = [before, native, after];
    const sources = ['API', 'TRIGGER_TIMER', 'API'];
    const rows = observations.map((observation, i) => {
      const id = observation.observation.request_id;
      const matches = provider.requests.filter(row => row.request_id === id);
      if (matches.length !== 1) throw Error('missing or duplicate provider request');
      const row = matches[0];
      if (row.source !== sources[i] || row.terminal !== true || row.status !== 200 || row.ret !== 0)
        throw Error('provider source or terminal mismatch');
      return row;
    });
    // These timestamps must come from provider START and END records, parsed by
    // an independent collector; absent or ambiguous timestamps fail closed.
    const end = rows[1].end_epoch_ms, start = rows[2].start_epoch_ms;
    if (!Number.isSafeInteger(end) || !Number.isSafeInteger(start) || start <= end)
      throw Error('provider ordering not proved');
    // CLS timestamps may represent collection time, and this module has no
    // authenticated evidence of clock semantics or a delay bound. Ordered
    // timestamps are a candidate, not proof of execution order.
    return {status: 'NOT_QUALIFIED_TIME_SEMANTICS_UNVERIFIED', production_entry_qualified: false};
  } catch (_) {
    return {status: 'NOT_QUALIFIED', production_entry_qualified: false};
  }
}
module.exports = {evaluate};
