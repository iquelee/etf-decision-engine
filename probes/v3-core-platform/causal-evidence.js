'use strict';
// Offline model. Provider evidence must be independently obtained and bound.
const {qualify} = require('./requests');
function evaluate({before, native, after, prepared, provider}) {
  try {
    qualify({before, native, after, prepared});
    const timerId = native.observation.request_id;
    for (const row of [native, after]) {
      if (!row.causal || row.causal.ambiguous !== false || row.causal.timer_request_id !== timerId)
        throw Error('causal marker mismatch');
    }
    if (!before.causal || before.causal.ambiguous !== false || before.causal.timer_request_id !== null)
      throw Error('before marker not empty');
    if (!provider || provider.complete !== true || !Array.isArray(provider.requests) || provider.requests.length !== 3)
      throw Error('incomplete provider evidence');
    for (const [index, row] of [before, native, after].entries()) {
      const entries = provider.requests.filter(entry => entry.request_id === row.observation.request_id);
      const expectedNonTimer = ['API', 'TCB_API'];
      const validSource = index === 1 ? entries[0].source === 'TRIGGER_TIMER' : expectedNonTimer.includes(entries[0].source);
      if (entries.length !== 1 || !validSource ||
          entries[0].terminal !== true || entries[0].status !== 200 || entries[0].ret !== 0)
        throw Error('provider evidence mismatch');
    }
    // No PASS: collector provenance, exhaustive retry census, deployment and
    // production entry equivalence have not been established.
    return {status: 'CAUSAL_MODEL_CANDIDATE_ONLY', production_entry_qualified: false};
  } catch (_) { return {status: 'NOT_QUALIFIED', production_entry_qualified: false}; }
}
module.exports = {evaluate};
