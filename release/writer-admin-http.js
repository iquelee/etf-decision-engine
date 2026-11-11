'use strict';
// Offline HTTP-to-local-worker bridge. Original business authentication remains.
const assert = require('assert');
const {isDeepStrictEqual} = require('util');
const {manualRequest} = require('./writer-entry');
const {potentialMutation} = require('./writer-admin-maintenance');
const {createLocalRoot} = require('./writer-local-root');
const operationHeader = 'x-writer-operation-id';
const operationPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
// Exact read-only Core queries. They never consume an operation ID, never enter
// admission and never depend on the maintenance OPEN record. Both paths stay
// literal here so no dispatch module enters every producer's load-time closure;
// the projection itself is required lazily and pinned by the route test.
const statusRoute = '/api/admin/dispatch/status', reconcileRoute = '/api/admin/dispatch/reconcile';
const dispositionRoute = '/api/admin/dispatch/disposition', drainRoute = '/api/admin/dispatch/drain';
const readOnlyRoutes = new Set([statusRoute, reconcileRoute]);
const jobPattern = /^dispatch:[a-f0-9]{64}$/;
// The only operator identity this gateway can establish today: a single shared
// admin session carries no subject. A second operator needs a session subject
// first, and that record field must then come from the session, not the body.
const consoleOperator = 'admin:console';
// Literal for the same closure reason as the routes; pinned by the route test.
const dispositionDecisions = Object.freeze(['CLOSED_VERIFIED', 'CLOSED_ABANDONED']);
function dispositionBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (Object.keys(body).sort().join(',') !== 'decision,evidence_reference,job_id') return null;
  if (typeof body.job_id !== 'string' || !jobPattern.test(body.job_id)) return null;
  if (!dispositionDecisions.includes(body.decision)) return null;
  if (typeof body.evidence_reference !== 'string' || !/^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(body.evidence_reference)) return null;
  return body;
}
const drainTargets = Object.freeze(['fetchDailyData', 'fetchRealtimeData', 'fetchFundamentalNews', 'extractFundamental']);
const drainFields = 'census_reference,cursor,entries_closed,evidence_reference,executions_terminal,job_ids,retries_accounted_for,target';
function drainBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (Object.keys(body).sort().join(',') !== drainFields) return null;
  if (!drainTargets.includes(body.target)) return null;
  if (!Array.isArray(body.job_ids) || !body.job_ids.length || body.job_ids.length > 64) return null;
  if (new Set(body.job_ids).size !== body.job_ids.length) return null;
  if (!body.job_ids.every(id => typeof id === 'string' && jobPattern.test(id))) return null;
  for (const key of ['census_reference', 'evidence_reference'])
    if (typeof body[key] !== 'string' || !/^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(body[key])) return null;
  if (body.cursor !== null && !(typeof body.cursor === 'string' && jobPattern.test(body.cursor))) return null;
  // Each requirement is asserted separately: one click must not become three proofs.
  for (const key of ['entries_closed', 'executions_terminal', 'retries_accounted_for'])
    if (body[key] !== true) return null;
  return body;
}
function exactJobQuery(business) {
  const query = business.queryStringParameters || business.query || {}, body = business.body;
  const emptyBody = body === undefined || body === null || body === '' ||
    (typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0);
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).join(',') !== 'job_id' ||
      typeof query.job_id !== 'string' || !jobPattern.test(query.job_id) || !emptyBody) return null;
  return query.job_id;
}
function inspect(event) {
  assert(event && typeof event === 'object' && !Array.isArray(event));
  const business = JSON.parse(JSON.stringify(event));assert(isDeepStrictEqual(event, business), 'plain JSON request required');
  const method = (business.httpMethod || business.method || 'GET').toUpperCase();
  const route = (business.path || business.url || '/').replace(/^\/(apiGateway|adminGateway)/, '') || '/';
  assert(route.startsWith('/api/admin/') && route.length <= 140, 'admin route required');
  const headers = {};
  assert(!business.headers || (typeof business.headers === 'object' && !Array.isArray(business.headers)));
  for (const [name, value] of Object.entries(business.headers || {})) {
    assert(typeof value === 'string');const lower = name.toLowerCase();
    assert(!Object.hasOwn(headers, lower), 'duplicate header spelling');headers[lower] = value;
  }
  const mutation = readOnlyRoutes.has(route) ? false : potentialMutation(business), operationId = headers[operationHeader] && headers[operationHeader].toLowerCase();
  if (mutation) assert(typeof operationId === 'string' && operationPattern.test(operationId), 'stable UUIDv4 operation ID required');
  // The gateway ordinarily lowercases HTTP headers; normalize the SDK path too.
  business.headers = headers;
  return {business, method, route, mutation, operationId};
}
const failure = (code, message, extra = {}) => ({code, data: null, message, ...extra});
const acknowledge = (result, request, outcome) => ({...result, operation_id: request.operationId, writer_outcome: outcome});
function createAdminHttpRoot({binding, target, owner, key, store, runtimeIdentity, beforeAdmission, readToken,
  worker, loadReadMain, readDispatch, inspectJob, applyDisposition, applyDrain, now = () => Date.now()}) {
  assert([runtimeIdentity, beforeAdmission, readToken, worker, loadReadMain, now].every(fn => typeof fn === 'function'));
  assert(inspectJob === undefined || typeof inspectJob === 'function', 'exact reconciliation reader must be a function');
  assert(applyDisposition === undefined || typeof applyDisposition === 'function', 'disposition writer must be a function');
  assert(applyDrain === undefined || typeof applyDrain === 'function', 'drain writer must be a function');
  const local = createLocalRoot({store, binding, target, owner, key, runtimeIdentity, worker,
    identify: request => ({request_id: manualRequest({environment: binding.environment, producer: 'adminGateway',
      action: request.method + ':' + request.route,
      operation_id: (request.route === '/api/admin/login' ? 'login:' : 'admin:') + request.operationId}), business: request.business})});
  async function authorized(request) {
    // Login's original password verification/rate-limit writes run INSIDE the
    // admitted worker. Do not skip failed-password accounting or pre-verify it.
    if (request.route === '/api/admin/login') return true;
    const h = request.business.headers;
    const primary = h['x-admin-token'], bearer = h.authorization && h.authorization.replace(/^Bearer\s+/i, '');
    if (primary && bearer && primary.replace(/^Bearer\s+/i, '') !== bearer) return false;
    const token = (primary || bearer || '').replace(/^Bearer\s+/i, '');if (!token) return false;
    try {
      const saved = await readToken();
      if (!saved || typeof saved.v !== 'string' || saved.v !== token) return false;
      // Legacy invalid/missing expiries do not become a new trust credential.
      const expiry = saved.exp && new Date(saved.exp).getTime(), instant = now();
      return Number.isFinite(expiry) && Number.isFinite(instant) && expiry >= instant;
    } catch (_) {return false;}
  }
  return async (event, context) => {
    let request;
    try {
      const r = await runtimeIdentity(context);
      assert(r.environment === binding.environment && r.function_name === target && r.node_major === (owner === 'new' ? 24 : 16));
      request = inspect(event);
    } catch (_) {return failure(400, '请求或操作标识无效');}
    if (request.route === statusRoute) {
      if (request.method !== 'GET') return failure(405,'任务状态查询仅支持 GET');
      if (!(await authorized(request))) return failure(401,'未登录或登录已过期');
      const jobId = exactJobQuery(request.business);
      if (!jobId) return failure(400,'任务标识无效');
      try {
        assert.strictEqual(typeof readDispatch,'function');const job=await readDispatch(jobId);
        if (!job) return failure(404,'未找到该任务');
        return {code:0,data:require('./writer-dispatch-status').publicStatus(job),message:'ok'};
      } catch (_) {return failure(503,'任务状态暂不可核验');}
    }
    if (request.route === reconcileRoute) {
      if (request.method !== 'GET') return failure(405,'任务核验仅支持 GET');
      if (!(await authorized(request))) return failure(401,'未登录或登录已过期');
      const jobId = exactJobQuery(request.business);
      if (!jobId) return failure(400,'任务标识无效');
      if (typeof inspectJob !== 'function') return failure(503,'任务核验暂不可用');
      try {
        // One read-only snapshot. The inspector rolls back; a missing or
        // ambiguous acknowledgement never becomes a confirmation.
        const report = await inspectJob(jobId);
        return {code:0,data:require('./writer-dispatch-reconcile').publicReconciliation(report,jobId),message:'ok'};
      } catch (_) {return failure(503,'任务核验暂不可用');}
    }
    if (request.route === dispositionRoute) {
      // A manual disposition is a write: maintenance first, then the session,
      // then a strict body. It never forwards to the original business entry.
      if (request.method !== 'POST') return acknowledge(failure(405,'处置仅支持 POST'), request, 'DENIED');
      let allowed = false;try {allowed = await beforeAdmission(request.business, context) === true;} catch (_) { /* closed */ }
      if (!allowed) return acknowledge(failure(503,'写入维护中，请稍后重试'), request, 'DENIED');
      if (!(await authorized(request))) return acknowledge(failure(401,'未登录或登录已过期'), request, 'DENIED');
      const body = dispositionBody(request.business.body);
      if (!body) return acknowledge(failure(400,'处置请求无效'), request, 'DENIED');
      if (typeof applyDisposition !== 'function') return acknowledge(failure(503,'处置暂不可用'), request, 'DENIED');
      let result;
      try {
        result = await applyDisposition({jobId: body.job_id, now, decision: {source: 'MANUAL_OPERATOR', job_id: body.job_id,
          decision: body.decision, operator_reference: consoleOperator, evidence_reference: body.evidence_reference,
          decided_at: new Date(now()).toISOString()}});
      } catch (_) {return acknowledge(failure(503,'处置结果待核对，请刷新确认'), request, 'UNKNOWN');}
      if (result && result.ok === true) return acknowledge({code: 0, data: {schema: 1, job_id: body.job_id,
        decision: result.record.decision, decided_at: result.record.decided_at,
        applied: result.applied === true, already: result.already === true}, message: 'ok'}, request, 'COMPLETE');
      const reason = result && result.reason;
      const uncertain = ['SLOT_CLOSE_FAILED', 'DISPOSITION_PERSIST_UNAVAILABLE', 'DISPOSITION_RECORD_CORRUPT'].includes(reason);
      const code = reason === 'JOB_NOT_FOUND' ? 404 : uncertain ? 503 : 409;
      return acknowledge(failure(code, code === 404 ? '未找到该任务' : uncertain ? '处置结果待核对，请刷新确认' : '任务状态已变化，请刷新后核对',
        {reason}), request, uncertain ? 'UNKNOWN' : 'DENIED');
    }
    if (request.route === drainRoute) {
      if (request.method !== 'POST') return acknowledge(failure(405,'排空仅支持 POST'), request, 'DENIED');
      let allowed = false;try {allowed = await beforeAdmission(request.business, context) === true;} catch (_) { /* closed */ }
      if (!allowed) return acknowledge(failure(503,'写入维护中，请稍后重试'), request, 'DENIED');
      if (!(await authorized(request))) return acknowledge(failure(401,'未登录或登录已过期'), request, 'DENIED');
      const body = drainBody(request.business.body);
      if (!body) return acknowledge(failure(400,'排空请求无效'), request, 'DENIED');
      if (typeof applyDrain !== 'function') return acknowledge(failure(503,'排空暂不可用'), request, 'DENIED');
      let result;
      try {
        result = await applyDrain({target: body.target, job_ids: [...body.job_ids], census_reference: body.census_reference,
          evidence_reference: body.evidence_reference, cursor: body.cursor, owner: 'new', operator_reference: consoleOperator, now,
          proof: {reference: body.evidence_reference, entries_closed: body.entries_closed,
            executions_terminal: body.executions_terminal, retries_accounted_for: body.retries_accounted_for}});
      } catch (_) {return acknowledge(failure(503,'排空结果待核对，请刷新确认'), request, 'UNKNOWN');}
      if (result && result.ok === true) return acknowledge({code: 0, data: {schema: 1, target: body.target,
        activated: result.activated === true, epoch: result.epoch, revision: result.revision,
        queue_released: result.queue_released === true, already: result.already === true}, message: 'ok'}, request, 'COMPLETE');
      const reason = result && result.reason;
      const uncertain = ['ACTIVATION_FAILED', 'QUEUE_RELEASE_UNAVAILABLE', 'QUEUE_RELEASE_DRIFT', 'DRAIN_RECORD_UNAVAILABLE', 'DRAIN_RECORD_CORRUPT'].includes(reason);
      const code = reason === 'CENSUS_JOB_NOT_FOUND' ? 404 : uncertain ? 503 : 409;
      return acknowledge(failure(code, code === 404 ? 'census 中列出的任务不存在' : uncertain ? '排空结果待核对，请刷新确认' : '排空前置未满足，请核对后重试',
        {reason}), request, uncertain ? 'UNKNOWN' : 'DENIED');
    }
    let allowed = false;try {allowed = await beforeAdmission(request.business, context) === true;} catch (_) { /* closed */ }
    if (!allowed) return request.mutation ? acknowledge(failure(503, '写入维护中，请稍后重试'), request, 'DENIED') : failure(503, '写入维护中，请稍后重试');
    if (!request.mutation) {
      const main = await loadReadMain();assert.strictEqual(typeof main, 'function');
      return main(request.business, context); // Original read auth remains authoritative.
    }
    if (!(await authorized(request))) return acknowledge(failure(401, '未登录或登录已过期'), request, 'DENIED');
    const result = await local(request, context);
    if (result && Object.hasOwn(result, 'code')) return acknowledge(result, request, 'COMPLETE');
    const uncertain = result.error_code === 'WRITER_EXECUTION_UNKNOWN';
    const duplicate = result.error_code === 'WRITER_ADMISSION_DENIED' && result.reason === 'ALREADY_COMPLETE';
    return acknowledge(failure(duplicate || uncertain ? 409 : 503,
      duplicate ? '该操作已执行，请刷新核对结果' : uncertain ? '操作结果待核对，请勿重复提交' : '写入暂不可用，请稍后核对',
      {operation_id: request.operationId, ...result}), request, duplicate ? 'ALREADY_COMPLETE' : 'UNKNOWN');
  };
}
module.exports = {createAdminHttpRoot, inspect, operationHeader, operationPattern};
