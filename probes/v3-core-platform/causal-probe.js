'use strict';
// Offline prototype; not part of the previously sealed or deployed probe.
// Marker is confined to one instance and is never taken from the event.
const {createProbe} = require('./runtime');
function createCausalProbe(options) {
  const base = createProbe({...options, observe: () => {}});
  let timerId = null, ambiguous = false;
  return async (event, context) => {
    const result = await base(event, context);
    const id = result.observation && result.observation.request_id;
    if (result.status === 'NATIVE_TIMER_OBSERVED' && id) {
      if (timerId !== null) ambiguous = true;
      else timerId = id;
    }
    // This proves the marker was set before this read in this JS instance;
    // it does not prove provider completion or lack of concurrent invocation.
    return {...result, causal: {timer_request_id: timerId, ambiguous}};
  };
}
module.exports = {createCausalProbe};
