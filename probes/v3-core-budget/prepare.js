#!/usr/bin/env node
'use strict';
// Offline-only immutable build. No install, credential read or cloud operation.
const assert = require('assert'), fs = require('fs'), path = require('path');
const {execFileSync} = require('child_process');
const {verifyPackage, sha} = require('../../scripts/lib/verified-writer-package');
const {fileMap} = require('../../release/prepare-writer-workers');
const repo = path.resolve(__dirname, '../..');
const git = (...args) => execFileSync('git', args, {cwd: repo, maxBuffer: 16 * 1024 * 1024});
const localFiles = ['plan.json', 'runtime.js', 'entry.js'].map(f => 'probes/v3-core-budget/' + f);
const protocolFiles = ['writer-admission', 'writer-admission-cloudbase', 'writer-admission-journal', 'writer-entry', 'writer-direct-caller'].map(f => 'release/' + f + '.js');
function build({source, dependencyRoot, fileMapPath, out}) {
  assert(/^[a-f0-9]{40}$/.test(source) && git('rev-parse', 'HEAD').toString().trim() === source);
  assert.strictEqual(git('status', '--porcelain').toString().trim(), '', 'clean committed source required');
  const input = verifyPackage(path.resolve(dependencyRoot), path.resolve(fileMapPath));
  const plan = JSON.parse(git('show', source + ':probes/v3-core-budget/plan.json'));
  assert(plan.function_name === 'writerCoreBudgetProbe20261121' && plan.timer_name === 'coreBudgetOnce20261121');
  assert.strictEqual(plan.worker_name, 'writerCoreBudgetWorker20261121');
  const policy = require('../../release/writer-worker-bootstrap').childBudgets.fetchDailyData;
  assert.deepStrictEqual(policy, {parentTimeoutMs: plan.parent_timeout_ms, finishReserveMs: plan.finish_reserve_ms});
  const deps = Object.keys(input.files).filter(f => f.startsWith('node_modules/'));assert.strictEqual(deps.length, 1703);
  out = path.resolve(out);const parent = fs.realpathSync(path.dirname(out));
  assert(parent !== repo && !parent.startsWith(repo + path.sep) && !fs.existsSync(out));
  fs.mkdirSync(out);const root = path.join(out, plan.function_name);fs.mkdirSync(root);
  const hashes = {};
  for (const file of [...localFiles, ...protocolFiles]) {
    const from = protocolFiles.includes(file) ? plan.protocol_source : source;
    const bytes = git('show', from + ':' + file);
    if (protocolFiles.includes(file)) assert.deepStrictEqual(bytes, git('show', source + ':' + file), 'repaired protocol changed since seal');
    const dest = path.join(root, file);fs.mkdirSync(path.dirname(dest), {recursive: true});fs.writeFileSync(dest, bytes);hashes[file] = sha(bytes);
  }
  for (const file of deps) {const dest = path.join(root, file);fs.mkdirSync(path.dirname(dest), {recursive: true});fs.copyFileSync(path.join(input.root, file), dest);}
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
  fs.writeFileSync(path.join(root, 'index.js'), "'use strict';\nexports.main = require('./probes/v3-core-budget/entry').main;\n");
  json(path.join(root, 'package.json'), {name: 'isolated-core-child-budget', version: '1.0.0', private: true, dependencies: {'@cloudbase/node-sdk': plan.sdk_version}});
  json(path.join(root, 'config.json'), {timeout: plan.timeout_seconds, permissions: {openapi: []}, envVariables: {}, triggers: []});
  json(path.join(root, 'SOURCE_IDENTITY.json'), {source_commit: source, protocol_source: plan.protocol_source,
    function_names: [plan.function_name, plan.worker_name], native_timeouts_seconds: [plan.timeout_seconds, plan.worker_timeout_seconds],
    source_files_sha256: hashes, parent_budget_policy: policy, dependency_files: deps.length, production_business_imports: [], database_operations: 0});
  const map = fileMap(root);assert.strictEqual(Object.keys(map).length, 1715);for (const file of deps) assert.strictEqual(map[file], input.files[file]);
  const mapPath = path.join(out, 'candidate.files.json'), zip = path.join(out, plan.function_name + '.zip');json(mapPath, map);
  execFileSync('python', ['-c', 'import sys,pathlib,json,zipfile,hashlib\nr=pathlib.Path(sys.argv[1]);m=json.loads(pathlib.Path(sys.argv[2]).read_text())\nwith zipfile.ZipFile(sys.argv[3],"w",compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n for n in sorted(m):\n  i=zipfile.ZipInfo(n,(1980,1,1,0,0,0));i.compress_type=zipfile.ZIP_DEFLATED;i.external_attr=0o100644<<16;z.writestr(i,(r/n).read_bytes())\nwith zipfile.ZipFile(sys.argv[3]) as z:assert {i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()}==m', root, mapPath, zip]);
  verifyPackage(input.root, path.resolve(fileMapPath));assert.strictEqual(git('status', '--porcelain').toString().trim(), '');
  assert.strictEqual(git('rev-parse', 'HEAD').toString().trim(), source);
  const result = {status: 'OFFLINE_NOT_AUTHORIZED', source_commit: source, protocol_source: plan.protocol_source,
    function_name: plan.function_name, worker_name: plan.worker_name, files: 1715, unchanged_dependency_files: 1703, zip_bytes: fs.statSync(zip).size,
    zip_sha256: sha(fs.readFileSync(zip)), zip_md5: require('crypto').createHash('md5').update(fs.readFileSync(zip)).digest('hex'),
    map_sha256: sha(fs.readFileSync(mapPath)), source_files_sha256: hashes, cloud_mutations: 0, manual_invocations: 0};
  json(path.join(out, 'build-receipt.json'), result);return result;
}
module.exports = {build, localFiles, protocolFiles};
if (require.main === module) {const a = process.argv.slice(2);assert(a.length === 8 && a[0] === '--source' && a[2] === '--dependency-root' && a[4] === '--file-map' && a[6] === '--out');
  console.log(JSON.stringify(build({source: a[1], dependencyRoot: a[3], fileMapPath: a[5], out: a[7]})));}
