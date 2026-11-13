#!/usr/bin/env node
'use strict';
// Offline-only builder; no cloud operations or dependency installation.
const assert = require('assert'), fs = require('fs'), path = require('path');
const {execFileSync} = require('child_process');
const {verifyPackage, sha} = require('../../scripts/lib/verified-writer-package');
const {fileMap} = require('../../release/prepare-writer-workers');
const repo = path.resolve(__dirname, '../..');
const git = (...args) => execFileSync('git', args, {cwd: repo, maxBuffer: 16 * 1024 * 1024});
function build({source, dependencyRoot, fileMapPath, out}) {
  assert(/^[a-f0-9]{40}$/.test(source) && git('rev-parse', 'HEAD').toString().trim() === source);
  assert.strictEqual(git('status', '--porcelain').toString().trim(), '', 'clean source required');
  const input = verifyPackage(path.resolve(dependencyRoot), path.resolve(fileMapPath));
  const files = ['runtime.js', 'plan.json', 'causal-probe.js', 'causal-plan.json', 'causal-entry.js'];
  const data = Object.fromEntries(files.map(file => [file, git('show', source + ':probes/v3-core-platform/' + file)]));
  const plan = JSON.parse(data['causal-plan.json']);
  assert(plan.function_name === 'writerCoreCausalProbe20261113' && plan.timer_name === 'coreCausalOnce20261113' && plan.runtime === 'Nodejs24.11');
  out = path.resolve(out); const parent = fs.realpathSync(path.dirname(out));
  assert(parent !== repo && !parent.startsWith(repo + path.sep) && !fs.existsSync(out));
  const deps = Object.keys(input.files).filter(file => file.startsWith('node_modules/')); assert.strictEqual(deps.length, 1703);
  fs.mkdirSync(out); const root = path.join(out, plan.function_name); fs.mkdirSync(root);
  for (const file of deps) {const dest = path.join(root, file); fs.mkdirSync(path.dirname(dest), {recursive:true}); fs.copyFileSync(path.join(input.root, file), dest);}
  for (const file of files) fs.writeFileSync(path.join(root, file), data[file]);
  fs.writeFileSync(path.join(root, 'index.js'), "'use strict';\nexports.main = require('./causal-entry').main;\n");
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
  json(path.join(root, 'package.json'), {name:'isolated-core-causal-metadata',version:'1.0.0',private:true,dependencies:{'@cloudbase/node-sdk':'2.11.0'}});
  json(path.join(root, 'config.json'), {timeout:10, permissions:{openapi:[]},envVariables:{},triggers:[]});
  json(path.join(root, 'SOURCE_IDENTITY.json'), {source_commit:source,source_files_sha256:Object.fromEntries(files.map(f => [f, sha(data[f])])),function_name:plan.function_name,production_imports:[],cloud_data_operations:0});
  const map = fileMap(root); for (const file of deps) assert.strictEqual(map[file], input.files[file]);
  const mapPath = path.join(out, 'candidate.files.json'), zip = path.join(out, plan.function_name + '.zip'); json(mapPath,map);
  execFileSync('python',['-c','import sys,pathlib,json,zipfile,hashlib\nr=pathlib.Path(sys.argv[1]);m=json.loads(pathlib.Path(sys.argv[2]).read_text())\nwith zipfile.ZipFile(sys.argv[3],"w",compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n for n in sorted(m):\n  i=zipfile.ZipInfo(n,(1980,1,1,0,0,0));i.compress_type=zipfile.ZIP_DEFLATED;i.external_attr=0o100644<<16;z.writestr(i,(r/n).read_bytes())\nwith zipfile.ZipFile(sys.argv[3]) as z:assert {i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()}==m',root,mapPath,zip]);
  verifyPackage(input.root, path.resolve(fileMapPath)); assert.strictEqual(git('status','--porcelain').toString().trim(),''); assert.strictEqual(git('rev-parse','HEAD').toString().trim(),source);
  const result={status:'OFFLINE_ONLY_NOT_AUTHORIZED_NOT_DEPLOYED',source_commit:source,function_name:plan.function_name,files:Object.keys(map).length,zip_sha256:sha(fs.readFileSync(zip)),map_sha256:sha(fs.readFileSync(mapPath)),cloud_mutations:0,cloud_invocations:0};json(path.join(out,'build-receipt.json'),result);return result;
}
if(require.main===module){const a=process.argv.slice(2);assert(a.length===8&&a[0]==='--source'&&a[2]==='--dependency-root'&&a[4]==='--file-map'&&a[6]==='--out');console.log(JSON.stringify(build({source:a[1],dependencyRoot:a[3],fileMapPath:a[5],out:a[7]})));}
module.exports={build};
