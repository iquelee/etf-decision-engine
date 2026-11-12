#!/usr/bin/env node
'use strict';

/**
 * 控制台初始化清单生成器。
 *
 * 控制台需要的是**能粘贴的文档**，不是描述。这个脚本把要建的记录按模块自己的
 * encode 函数算出来，因此主键、字段和 canonical payload 与代码一致，不需要任何人
 * 手抄 sha256。
 *
 * 它只读、只打印：不写云、不写文件、不生成密钥。密钥由操作人本地生成并自行保管，
 * 本脚本不产生也不接收任何密钥值。
 *
 * 用法：node scripts/render-console-bootstrap.js [--json]
 */

const assert = require('assert');
const path = require('path');

const REPO = path.join(__dirname, '..');
const plan = require(path.join(REPO, 'release/writer-dispatch-plan'));
const queue = require(path.join(REPO, 'release/writer-dispatch-queue'));
const journal = require(path.join(REPO, 'release/writer-journal-cloudbase'));
const admission = require(path.join(REPO, 'release/writer-admission'));
const {writers} = require(path.join(REPO, 'release/runtime24-v3-core-scope.json'));

function build() {
  const environment = plan.environment;
  const producerControls = writers.map((name) => {
    const binding = {environment, scope: 'production/' + name};
    // ACTIVE with owner new and an empty slot is the only state the timer path accepts.
    const control = {...admission.initial(binding), owner: 'new', epoch: 1, state: 'ACTIVE', revision: 0};
    admission.validate(control, binding);
    return {function_name: name, scope: binding.scope, id: journal.id(binding, 'control'),
      document: journal.encodeControl(control, binding)};
  });
  const queueControls = Object.keys(plan.routes).map((target) => {
    const control = {schema: 1, environment, scope: queue.scope, revision: 0, state: 'OPEN', active: null, after: null};
    queue.validate(control);
    return {target, id: queue.controlIdFor(target), document: queue.encode(control)};
  });
  const rollout = {schema: 1, environment, scope: 'production/writer-rollout', revision: 0, state: 'OPEN'};
  assert.deepStrictEqual(Object.keys(rollout).sort(), ['environment', 'revision', 'schema', 'scope', 'state']);

  return {
    status: 'OFFLINE_RENDER_ONLY_NO_CLOUD_WRITE',
    environment,
    collection: journal.productionNamespace.collection,
    producer_controls: producerControls,
    queue_controls: queueControls,
    rollout: {id: 'rollout:adminGateway', document: rollout},
    index: {collection: journal.productionNamespace.collection, name: 'dispatch_pull_discovery',
      fields: [...queue.discoverKeys('fetchDailyData'), queue.cursorField], unique: false, auto_create: false},
    secrets: 'GENERATE_AND_KEEP_LOCALLY_NEVER_IN_THIS_OUTPUT',
    counters: {cloud_mutations: 0, cloud_invocations: 0, network_calls: 0}
  };
}

if (require.main === module) {
  const result = build();
  console.log(JSON.stringify(result, null, 2));
}
module.exports = {build};
