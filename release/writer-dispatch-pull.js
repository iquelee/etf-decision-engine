'use strict';
// OFFLINE PULL-MODE CANDIDATE. No SDK init, no secret and no cloud I/O here.
//
// A writer takes its own queued jobs on the timer tick it already has, so the
// platform never has to deliver anything asynchronously. The job wire is sealed
// by `claim`, which means the in-process worker authenticates it exactly like a
// pushed call: pull changes who calls, not what is verified.
const assert = require('assert');
const cyclePattern = /^scheduled:[a-f0-9]{64}$/;

function createPull({store, queue, key, limit = 2}) {
  assert(store && typeof store.claim === 'function' && typeof store.settle === 'function');
  assert(queue && typeof queue.reserve === 'function' && typeof queue.discover === 'function' && typeof queue.finish === 'function');
  assert(Buffer.isBuffer(key) && key.length === 32, 'explicit 32-byte signing key required');
  assert(Number.isInteger(limit) && limit >= 1 && limit <= 10, 'bounded batch required');
  key = Buffer.from(key);

  // Returns how many jobs really ran. The caller skips its own scheduled run
  // when at least one job ran: the job was the run, with force semantics.
  return async function drain({cycle, execute, context}) {
    assert(typeof cycle === 'string' && cyclePattern.test(cycle), 'timer identity required as the cycle');
    assert(typeof execute === 'function', 'in-process worker required');
    let reserved;
    try {reserved = await queue.reserve(cycle);}
    // Dispatch is an add-on to the schedule, not a precondition for it: an
    // unprovisioned or unreadable queue must never stop the timer's own run.
    // Nothing is lost here — queued jobs stay PREPARED for the next tick.
    catch (_) {return {executed: 0, held: false, reason: 'QUEUE_UNAVAILABLE', cycle_state: 'NOT_RESERVED'};}
    if (!reserved.reserved) return {executed: 0, held: false, reason: reserved.reason, cycle_state: 'NOT_RESERVED'};
    // Claim fences the queue control, so the reservation must follow it.
    let reservation = reserved.reservation, cursor = reserved.after, executed = 0, failure = null;
    try {
      const page = await queue.discover(reservation, cursor, limit);
      for (const id of page.ids) {
        const claimed = await store.claim(id, key, reservation);
        if (!claimed.claimed) {failure = claimed.reason; break;}
        if (claimed.reservation) reservation = claimed.reservation;
        let response = null;
        try {
          // `settle` reads the SDK envelope, not the bare worker result, so the
          // adapter wraps it here. A thrown or denied result stays null and the
          // job is held, never retried.
          const result = await execute(claimed.job.wire, context);
          response = {requestId: 'pull:' + claimed.job.wire.request_id, result};
        } catch (_) {response = null;}
        const settled = await store.settle(claimed.job, response, key);
        executed += 1;
        if (settled.job.state !== 'COMPLETE') {failure = 'JOB_' + settled.job.state; break;}
        cursor = id;
      }
    } catch (_) {failure = failure || 'DRAIN_FAILED';}
    try {
      const finished = await queue.finish(reservation, cursor, failure !== null);
      return {executed, held: failure !== null, reason: failure, after: cursor, cycle_state: finished.state};
    } catch (_) {
      // The cycle may or may not have moved. Never claim it finished.
      return {executed, held: true, reason: failure || 'FINISH_UNKNOWN', after: cursor, cycle_state: 'UNKNOWN'};
    }
  };
}
module.exports = {createPull};
