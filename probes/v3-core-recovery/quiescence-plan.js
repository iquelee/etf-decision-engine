'use strict';
// Pure recovery planning. No timer mutation, platform queue claim, or SDK calls.
const assert = require('assert'), crypto = require('crypto');
const {canonical} = require('../../release/writer-admission-cloudbase');
const inventory = require('../../release/runtime24-core-async-trigger-inventory-20261113.json');
const producers = Object.freeze(['fetchDailyData', 'materializeIndicators', 'runDecisionEngine', 'adminGateway',
  'fetchRealtimeData', 'fetchFundamentalNews', 'extractFundamental']);
const edges = Object.freeze({fetchDailyData: ['materializeIndicators'], materializeIndicators: ['runDecisionEngine'],
  adminGateway: ['runDecisionEngine'], runDecisionEngine: [], fetchRealtimeData: [], fetchFundamentalNews: [], extractFundamental: []});
const environment = 'tradingview-etf-d0fa42yy57cbc11b';
const digest = x => crypto.createHash('sha256').update(canonical(x)).digest('hex');
const instant = x => {assert(typeof x === 'string' && new Date(x).toISOString() === x);return Date.parse(x);};
function profile(rows) {
  assert(Array.isArray(rows) && rows.length === 7);
  assert.deepStrictEqual(rows.map(r => r.producer).sort(), [...producers].sort());
  for (const r of rows) {
    assert(r.functionName === r.producer + 'Node24' && r.runtime === 'Nodejs24.11' && r.status === 'Active');
    assert(typeof r.functionId === 'string' && /^lam-[a-z0-9]+$/.test(r.functionId));
    assert(Number.isSafeInteger(r.timeout_seconds) && r.timeout_seconds > 0 && r.timeout_seconds <= 900);
    assert(Number.isSafeInteger(r.init_timeout_seconds) && r.init_timeout_seconds > 0 && r.init_timeout_seconds <= 900);
    assert(r.async && typeof r.async.RequestId === 'string' && r.async.RequestId.length > 0);
    const c = r.async.AsyncTriggerConfig;assert(c && Number.isSafeInteger(c.MsgTTL) && c.MsgTTL > 0 && c.MsgTTL <= 86400);
    assert(Array.isArray(c.RetryConfig) && c.RetryConfig.length === 2);
    const codes = c.RetryConfig.map(v => {assert(Array.isArray(v.ErrorCode) && v.ErrorCode.length === 1 && v.RetryInterval === 60);
      assert(Number.isSafeInteger(v.RetryNum) && v.RetryNum >= -1);return v.ErrorCode[0];});
    assert.deepStrictEqual(codes.sort(), ['432', 'default']);
  }return rows;
}
function plan(rows, cutoffAt) {
  profile(rows);const cutoff = instant(cutoffAt), by = Object.fromEntries(rows.map(r => [r.producer, r]));
  function longest(name, includeChildTtl) {
    const r = by[name], own = r.timeout_seconds + r.init_timeout_seconds;
    const children = edges[name].map(child => ({child, ...longest(child, includeChildTtl)}));
    const best = children.sort((a,b) => b.seconds - a.seconds)[0];
    return {seconds: own + (includeChildTtl ? r.async.AsyncTriggerConfig.MsgTTL : 0) + (best ? best.seconds : 0),
      chain: [name, ...(best ? best.chain : [])]};
  }
  const bounds = rows.map(r => {
    const runtime = longest(r.producer, false), perHop = longest(r.producer, true);
    return {producer: r.producer, entry_queue_only_seconds: r.async.AsyncTriggerConfig.MsgTTL + runtime.seconds + 60,
      conservative_per_hop_seconds: perHop.seconds + 60, conservative_chain: perHop.chain};
  });
  const wait = Math.max(...bounds.map(b => b.conservative_per_hop_seconds));
  return {protocol: 'core-recovery-quiescence-plan-v1', environment, profile_sha256: digest(rows), cutoff_at: cutoffAt,
    bounds, wait_seconds: wait, not_before: new Date(cutoff + wait * 1000).toISOString(),
    queue_model: 'CONSERVATIVE_TTL_AT_EACH_HOP_UNTIL_PLATFORM_SEMANTICS_PROVEN',
    earliest_entry_only_seconds: Math.max(...bounds.map(b => b.entry_queue_only_seconds)),
    platform_queue_semantics_proven: false, platform_quiescence_proven: false, activation_authorized: false};
}
function validateClosure(closure, nowMs) {
  assert(closure && closure.environment === environment && Array.isArray(closure.timers));
  const expected = inventory.functions.flatMap(f => f.triggers.flatMap(t =>
    [f.name, f.name + 'Node24'].map(functionName => ({functionName, triggerName: t.name || t.TriggerName}))));
  assert(expected.length === 14 && closure.timers.length === 14);
  const keys = new Set();
  for (const t of closure.timers) {
    assert(expected.some(e => e.functionName === t.functionName && e.triggerName === t.triggerName));
    const key = t.functionName + ':' + t.triggerName;assert(!keys.has(key));keys.add(key);
    assert(t.enable === 'CLOSE' && typeof t.query_request_id === 'string' && t.query_request_id.length > 0);
    assert(typeof t.modification_time === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(t.modification_time));
    assert(instant(t.observed_at) <= nowMs);
  }
  const a = closure.admin;assert(a && a.id === 'rollout:adminGateway' && a.state === 'CLOSED');
  assert(Number.isSafeInteger(a.revision) && a.revision >= 0 && typeof a.query_request_id === 'string' && a.query_request_id.length > 0);
  assert(instant(a.observed_at) <= nowMs);
  const cutoff = instant(closure.cutoff_at);assert(cutoff <= nowMs);
  assert([...closure.timers.map(t => instant(t.observed_at)), instant(a.observed_at)].every(n => n <= cutoff));
  return closure;
}
function verify({rows, closure, census, nowMs}) {
  validateClosure(closure, nowMs);const p = plan(rows, closure.cutoff_at);
  assert(nowMs >= instant(p.not_before), 'full conservative retry/chain horizon has not elapsed');
  assert(census && census.profile_sha256 === p.profile_sha256 && census.closure_sha256 === digest(closure));
  assert(instant(census.observed_at) <= nowMs && instant(census.observed_at) >= nowMs - 300000);
  // The covered endpoint is the observation time, not the later decision
  // instant. Collection/validation may consume part of the five-minute window.
  assert(census.window_start_ms <= instant(p.cutoff_at) && census.window_end_ms >= instant(census.observed_at) - 1000);
  assert(census.full_pagination === true && census.all_executions_terminal === true && census.nonterminal_count === 0);
  // Re-read every entry after the long wait. Current CLOSED alone cannot hide
  // timer reopening/reclosing during the horizon: modification times must match.
  const latest=validateClosure(census.closure_recheck,nowMs);
  assert(instant(latest.cutoff_at)>=nowMs-300000&&latest.admin.revision>=closure.admin.revision);
  for(const t of latest.timers){assert(instant(t.observed_at)>=nowMs-300000);
    const old=closure.timers.find(x=>x.functionName===t.functionName&&x.triggerName===t.triggerName);assert(old.modification_time===t.modification_time);}
  assert(instant(latest.admin.observed_at)>=nowMs-300000);
  assert(census.dispatch_job_count === 0 && census.unfinished_cycle_count === 0 && Array.isArray(census.query_request_ids) && census.query_request_ids.length > 0);
  assert(typeof census.reference === 'string' && /^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(census.reference));
  assert(census.query_request_ids.every(s => typeof s === 'string' && s.length > 0));
  assert(new Set(census.query_request_ids).size === census.query_request_ids.length);
  return {protocol: p.protocol, evidence_sha256: digest({plan:p,closure,census}), observed_at: census.observed_at,
    entries_closed: true, executions_terminal: true, retries_accounted_for: true, not_before: p.not_before,
    reference: census.reference, attestations_validated_only: true, platform_quiescence_proven: false, activation_authorized: false};
}
module.exports = {environment, producers, edges, digest, profile, plan, validateClosure, verify};
