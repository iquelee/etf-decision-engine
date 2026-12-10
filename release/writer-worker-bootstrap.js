'use strict';
// Offline signed RPC / local Timer / admin HTTP wiring. No cloud bootstrap.
const assert = require('assert');
const {AsyncLocalStorage} = require('async_hooks');
const {performance} = require('perf_hooks');
const entry = require('./writer-entry');
const {createInvocationWorker} = require('./writer-invocation-worker');
const {createLocalRoot} = require('./writer-local-root');
const {createTimerIdentity, policies: timerPolicies, coreProducers: coreTimerProducers, dailyRecoveryTrigger} = require('./writer-timer-identity');
const {createAdminHttpRoot, inspect: inspectAdmin} = require('./writer-admin-http');
const {createAdminMaintenanceCheck} = require('./writer-admin-maintenance');
const {createProductionStore, productionNamespace} = require('./writer-journal-cloudbase');
const plans = Object.freeze({
  runDecisionEngine: Object.freeze({target: 'runDecisionEngineNode24', key: 'WRITER_RDE_SIGNING_KEY_HEX'}),
  materializeIndicators: Object.freeze({target: 'materializeIndicatorsNode24', key: 'WRITER_MATERIALIZER_SIGNING_KEY_HEX'}),
  adminGateway: Object.freeze({target: 'adminGatewayNode24', key: 'WRITER_ADMIN_SIGNING_KEY_HEX'}),
  fetchDailyData: Object.freeze({target: 'fetchDailyDataNode24', key: 'WRITER_DAILY_SIGNING_KEY_HEX'}),
  fetchRealtimeData: Object.freeze({target: 'fetchRealtimeDataNode24', key: 'WRITER_REALTIME_SIGNING_KEY_HEX'}),
  fetchFundamentalNews: Object.freeze({target: 'fetchFundamentalNewsNode24', key: 'WRITER_NEWS_SIGNING_KEY_HEX'}),
  extractFundamental: Object.freeze({target: 'extractFundamentalNode24', key: 'WRITER_EXTRACT_SIGNING_KEY_HEX'}),
  runGen1ShadowEod: Object.freeze({target: 'runGen1ShadowEodNode24', key: 'WRITER_GEN1_SIGNING_KEY_HEX'}),
  runGen2ShadowEod: Object.freeze({target: 'runGen2ShadowEodNode24', key: 'WRITER_GEN2_SIGNING_KEY_HEX'})
});
// Package name / signed target remains Node24; only the explicit Core in-place
// profile binds that logical identity to the existing physical function name.
// No event, environment value or caller-supplied alias can select this mapping.
const coreDeploymentBindings = Object.freeze(Object.fromEntries(
  ['runDecisionEngine', 'adminGateway', ...coreTimerProducers].map(producer =>
    [producer, Object.freeze({function_name: producer, target: plans[producer].target})])));
function deploymentBinding(producer, profile = 'candidate-node24-v1') {
  assert(Object.hasOwn(plans, producer), 'package producer not declared');
  assert(['candidate-node24-v1', 'core-in-place-v1'].includes(profile), 'unknown deployment profile');
  if (profile === 'core-in-place-v1') {
    assert(Object.hasOwn(coreDeploymentBindings, producer), 'V3_CORE_ONLY deployment profile');
    return coreDeploymentBindings[producer];
  }
  return Object.freeze({function_name: plans[producer].target, target: plans[producer].target});
}
// Only awaited business edges are declared here. Detached refresh work still
// requires a durable enqueue design before the production candidates can run.
const children = Object.freeze({
  fetchDailyData: Object.freeze({producer: 'materializeIndicators', action: 'materialize'}),
  materializeIndicators: Object.freeze({producer: 'runDecisionEngine', action: 'decision'}),
  adminGateway: Object.freeze({producer: 'runDecisionEngine', action: 'decision'})
});
// Only V3 Core's three synchronous edges use this budget. Function timeouts
// remain the sealed 120/120/60 seconds. Reserve ten seconds for the original
// caller's callbacks and journal settlement; never extend a parent's lifetime.
const childBudgets = Object.freeze(Object.fromEntries([
  ['fetchDailyData', 120000], ['materializeIndicators', 120000], ['adminGateway', 60000]
].map(([producer, parentTimeoutMs]) => [producer, Object.freeze({parentTimeoutMs, finishReserveMs: 10000})])));
const denied = () => ({protocol: 'writer-result-v1', executed: false, admission: 'ENTRY_AUTHENTICATION_FAILED'});
// Only the two completion-enabled Core producers carry durable evidence; the
// sealed completion protocol rejects every other scope. These keys are read
// lazily so a missing supply never blocks login or ordinary admin writes.
const reconcileTargets = Object.freeze(['fetchFundamentalNews', 'extractFundamental']);
// Producers that own a timer and a dispatch route drain their own queue on the
// tick they already have. Nothing is pushed, so no async channel is required.
const pullTargets = Object.freeze(['fetchDailyData', 'fetchRealtimeData', 'fetchFundamentalNews', 'extractFundamental']);
function createBootstrap({producer, sdk, sdkVersion, databaseVersion, loadMain, deployment = 'candidate-node24-v1',
  readEnvironment = name => process.env[name], nodeMajor = () => Number(process.versions.node.split('.')[0]),
  budgetClock = () => performance.now()}) {
  assert(Object.hasOwn(plans, producer), 'package producer not declared');
  assert(sdkVersion === '2.11.0' && databaseVersion === '1.4.1', 'captured SDK versions required');
  assert(sdk && typeof sdk.init === 'function' && typeof sdk.getCloudbaseContext === 'function');
  assert(typeof loadMain === 'function');
  assert(typeof budgetClock === 'function');
  const invocationBudget = new AsyncLocalStorage(), childBudget = childBudgets[producer];
  const plan = plans[producer], environment = productionNamespace.environment;
  const physical = deploymentBinding(producer, deployment);
  const binding = Object.freeze({environment, scope: 'production/' + producer});
  let service, timerRoot, httpRoot, sealedKeys, sealedReconcileKeys, pull;
  function keys() {
    const names = [plan.key];
    if (Object.hasOwn(children, producer)) names.push(plans[children[producer].producer].key);
    return names.map(name => {
      const raw = readEnvironment(name);
      assert(typeof raw === 'string' && /^[0-9a-fA-F]{64}$/.test(raw), 'explicit 32-byte signing key required');
      return Buffer.from(raw, 'hex');
    });
  }
  function runtime(context) {
    // Qualified SDK API takes NO event argument. Never read identity from input.
    const observed = sdk.getCloudbaseContext();
    assert(observed && (observed.TCB_ENV || observed.SCF_NAMESPACE) === environment);
    assert(context && context.function_name === physical.function_name && nodeMajor() === 24);
    return {environment, function_name: plan.target, node_major: 24, trigger_source: observed.TRIGGER_SRC};
  }
  const timerIdentity = Object.hasOwn(timerPolicies, producer) ?
    createTimerIdentity({environment, producer, target: plan.target, runtimeIdentity: runtime,
      profile: coreTimerProducers.includes(producer) ? 'cloudbase-core-v1' : 'marked-v1'}) : null;
  const configuredSdk = new Proxy(sdk, {get(original, property) {
    if (property !== 'init') return Reflect.get(original, property, original);
    return (config = {}) => {
      assert(config && typeof config === 'object' && !Array.isArray(config));
      assert(config.env === undefined || config.env === environment ||
        (original.SYMBOL_CURRENT_ENV !== undefined && config.env === original.SYMBOL_CURRENT_ENV), 'SDK environment mismatch');
      assert(config.retries === undefined || config.retries === 0, 'SDK retry forbidden');
      assert(config.keepalive === undefined || config.keepalive === false, 'socket resend forbidden');
      const app = original.init({...config, env: environment, retries: 0, keepalive: false});
      if (deployment !== 'core-in-place-v1' || !Object.hasOwn(children, producer)) return app;
      const child = children[producer].producer, destination = deploymentBinding(child, deployment);
      const methods = new Map();
      return new Proxy(app, {get(native, name) {
        if (name === 'callFunction') return (request, options) => {
          assert(request && request.name === destination.target && request.data &&
            request.data.protocol === 'writer-entry-v1' && request.data.target === destination.target &&
            request.data.environment === environment && request.data.scope === 'production/' + child &&
            request.data.owner === 'new', 'only the declared signed Core child may use in-place transport');
          // Change only the transport address. The signed wire and business
          // payload keep their original target, token, epoch and request ID.
          return native.callFunction({...request, name: destination.function_name}, options);
        };
        const value = Reflect.get(native, name, native);
        if (typeof value !== 'function') return value;
        if (!methods.has(name)) methods.set(name, value.bind(native));
        return methods.get(name);
      }});
    };
  }});
  function prepare(currentKeys) {
    if (service) {
      assert(currentKeys.every((key, i) => key.equals(sealedKeys[i])), 'warm key rotation requires restart');
      return;
    }
    const database = configuredSdk.init({timeout: 15000}).database();
    const recordCompletion = ['fetchFundamentalNews', 'extractFundamental'].includes(producer);
    const store = recordCompletion ? require('./writer-journal-cloudbase').createCoreCompletionStore({database, binding}) : createProductionStore({database, binding});
    const childRoutes = {};
    if (Object.hasOwn(children, producer)) {
      const child = children[producer], childBinding = {environment, scope: 'production/' + child.producer};
      childRoutes[child.producer] = {binding: childBinding, store: createProductionStore({database, binding: childBinding}),
        key: currentKeys[1], action: child.action, transportTimeoutMs: childBudget.parentTimeoutMs - childBudget.finishReserveMs,
        remainingTimeMs: () => {
          const budget = invocationBudget.getStore(), current = budgetClock();
          assert(budget && Number.isFinite(budget.started) && Number.isFinite(current) && current >= budget.started,
            'trusted monotonic invocation budget required');
          return childBudget.parentTimeoutMs - childBudget.finishReserveMs - (current - budget.started);
        },
        targets: {old: child.producer, new: plans[child.producer].target}, allowedOwners: ['new']};
    }
    let beforeAdmission;
    const rolloutBinding = {environment, scope: 'production/writer-rollout'};
    const checkedRows = r => {
      assert(r && !r.code && typeof r.requestId === 'string' && r.requestId.length && Array.isArray(r.data));return r.data;
    };
    if (producer === 'adminGateway') beforeAdmission = createAdminMaintenanceCheck({binding: rolloutBinding, readRollout: async () => {
      const rows = checkedRows(await database.collection(productionNamespace.collection).doc('rollout:adminGateway').get());
      assert(rows.length <= 1);if (!rows.length) return null;
      const {_id, ...record} = rows[0];assert.strictEqual(_id, 'rollout:adminGateway');return record;
    }});
    const dispatchStore = producer === 'adminGateway' ? require('./writer-dispatch-cloudbase').createStore({database}) : undefined;
    // Lazy for the same reason as the admin entry: only the four data writers
    // carry these modules, and no producer may grow them at import time.
    if (pullTargets.includes(producer)) {
      pull = require('./writer-dispatch-pull').createPull({
        store: require('./writer-dispatch-cloudbase').createStore({database, target: producer}),
        queue: require('./writer-dispatch-queue').createQueue({database, target: producer}),
        key: currentKeys[0], limit: 2});
    }
    let inspectJob, applyDisposition, applyDrain;
    if (producer === 'adminGateway') {
      // Exact read-only reconciliation. Construction never reads a key, so the
      // whole admin entry keeps working before the two completion keys exist.
      const seal = () => {
        const read = () => Object.fromEntries(reconcileTargets.map(name => {
          const raw = readEnvironment(plans[name].key);
          assert(typeof raw === 'string' && /^[0-9a-fA-F]{64}$/.test(raw), 'explicit 32-byte completion signing key required');
          return [name, Buffer.from(raw, 'hex')];
        }));
        if (!sealedReconcileKeys) return (sealedReconcileKeys = read());
        const current = read();
        assert(reconcileTargets.every(name => current[name].equals(sealedReconcileKeys[name])), 'reconcile key rotation requires restart');
        return sealedReconcileKeys;
      };
      const examine = require('./writer-completion-inspector').createInspector({database,
        readKey: async name => {assert(reconcileTargets.includes(name), 'undeclared reconciliation target');return seal()[name];}});
      inspectJob = async id => {seal();return examine(id);};
      // The adapter owns the write order; the gateway only decides who and what.
      applyDisposition = require('./writer-disposition-store').createDispositionStore({database}).apply;
      applyDrain = require('./writer-drain-store').createDrainStore({database}).apply;
    }
    const candidate = createInvocationWorker({sdk: configuredSdk, store, binding, key: currentKeys[0], target: plan.target,
      owner: 'new', producer, runtimeIdentity: runtime, loadMain, childRoutes, beforeAdmission, recordCompletion,
      ...(dispatchStore ? {dispatchStore} : {})});
    const candidateRoot = timerIdentity ? createLocalRoot({store, binding, target: plan.target, owner: 'new', key: currentKeys[0],
      identify: timerIdentity, runtimeIdentity: runtime, worker: candidate.main}) : null;
    const candidateHttp = producer === 'adminGateway' ? createAdminHttpRoot({binding, target: plan.target, owner: 'new',
      key: currentKeys[0], store, runtimeIdentity: runtime, beforeAdmission, worker: candidate.main,
      readToken: async () => {
        const rows = checkedRows(await database.collection('param_config').where({key: 'admin_token'}).limit(2).get());
        return rows.length === 1 && rows[0].value ? rows[0].value : null;
      }, readDispatch: id => dispatchStore.read(id), inspectJob, applyDisposition, applyDrain, loadReadMain: () => loadMain(candidate.sdk)}) : null;
    service = candidate;timerRoot = candidateRoot;httpRoot = candidateHttp;
    sealedKeys = currentKeys.map(key => Buffer.from(key));
  }
  async function invoke(event, context) {
      let mode = producer === 'adminGateway' && !(event && event.protocol === 'writer-entry-v1') ? 'http' : 'signed', cycle = null;
      try {
        runtime(context);
        const currentKeys = keys();
        if (event && event.protocol === 'writer-entry-v1')
          entry.authenticate(event, {binding, target: plan.target, owner: 'new', key: currentKeys[0]});
        else if (mode === 'http') {
          try {inspectAdmin(event);} catch (_) {return {code: 400, data: null, message: '请求或操作标识无效'};}
        } else {
          assert(timerIdentity, 'no native timer declared');
          const identity = await timerIdentity(event, context);cycle = identity.request_id;mode = 'timer';
        }
        prepare(currentKeys);
      } catch (_) { return mode === 'http' ? {code: 503, data: null, message: '写入入口不可用'} : denied(); }
      if (mode === 'timer' && pull && event.TriggerName !== dailyRecoveryTrigger) {
        const drained = await pull({cycle, context, execute: (wire, ctx) => service.main(wire, ctx)});
        // A job that ran IS this tick's run, with the operator's force intent.
        // Zero drained jobs means nothing was queued: keep the scheduled path.
        if (drained.executed > 0) return {ok: true, protocol: 'writer-pull-v1',
          executed: drained.executed, held: drained.held, cycle_state: drained.cycle_state};
      }
      return mode === 'timer' ? timerRoot(event, context) : mode === 'http' ? httpRoot(event, context) : service.main(event, context);
  }
  return {
    async main(event, context) {
      // Start before authentication, preparation and queue draining. ALS keeps
      // concurrent/warm invocations from inheriting another request's budget.
      return childBudget ? invocationBudget.run({started: budgetClock()}, () => invoke(event, context)) : invoke(event, context);
    },
    getBusinessSdk() { assert(service, 'authenticated invocation required before SDK import');return service.sdk; }
  };
}
module.exports = {createBootstrap, plans, deploymentBinding, coreDeploymentBindings, childBudgets};
