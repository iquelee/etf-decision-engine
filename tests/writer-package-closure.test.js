'use strict';
// Static closure guard for the candidate packages. It does not build, deploy or
// read any captured input; it only proves that every module a package would load
// is actually shipped with it.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {modules,dispatchFiles}=require('../release/prepare-writer-workers');
const release=path.resolve(__dirname,'../release');
const generated=new Set(['business','writer-sdk']);
const local=file=>{
  const text=fs.readFileSync(path.join(release,file+'.js'),'utf8');
  const all=[...text.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)].map(m=>m[1].replace(/\.js$/,''));
  // A top-level require runs on load; anything indented runs only when called.
  const eager=[...text.matchAll(/^const\s+.*require\(['"]\.\/([^'"]+)['"]\)/gm)].map(m=>m[1].replace(/\.js$/,''));
  return {all:all.filter(name=>!generated.has(name)),eager};
};
const toFile=name=>name.endsWith('.json')?name:name+'.js';
function main(){
  const declared=new Set([...modules.map(toFile),...dispatchFiles]);
  // 1. Both lists name real files, and they do not overlap.
  for(const file of [...modules.map(toFile),...dispatchFiles])
    assert(fs.existsSync(path.join(release,file)),'declared module missing from release/: '+file);
  assert.strictEqual(new Set([...modules,...dispatchFiles]).size,modules.length+dispatchFiles.length,'module lists overlap');
  // 2. Every local require anywhere resolves to something the package ships.
  const reached=new Set();
  const queue=[...modules,...dispatchFiles.filter(file=>file.endsWith('.js')).map(file=>file.replace(/\.js$/,''))];
  while(queue.length){
    const name=queue.shift();
    if(reached.has(name)||generated.has(name)) continue;
    reached.add(name);
    if(name.endsWith('.json')) continue;
    const file=toFile(name);
    assert(fs.existsSync(path.join(release,file)),'required module does not exist in release/: '+file);
    for(const next of local(name).all){
      assert(declared.has(toFile(next))||generated.has(next),'module not shipped by any package: '+next+' (required by '+file+')');
      if(!reached.has(next)) queue.push(next);
    }
  }
  // 3. Eager closure: what a module loads at import time must be in the same
  //    package. The four data producers get `modules` only, so that set has to be
  //    closed on its own; the adminGateway set adds the dispatch files.
  for(const file of modules.map(toFile)) for(const name of local(file.replace(/\.js$/,'')).eager)
    assert(modules.includes(name),'eager require outside the shared module set: '+name+' (from '+file+')');
  for(const file of dispatchFiles.filter(file=>file.endsWith('.js'))) for(const name of local(file.replace(/\.js$/,'')).eager)
    assert(modules.includes(name)||dispatchFiles.includes(toFile(name)),'eager require outside the adminGateway set: '+name+' (from '+file+')');
  // 4. The admin HTTP entry must not pull dispatch modules into every producer.
  const http=local('writer-admin-http').eager;
  for(const name of ['writer-dispatch-plan','writer-dispatch-cloudbase','writer-dispatch-reconcile','writer-disposition-record','writer-drain-store'])
    assert(!http.includes(name),'writer-admin-http must load '+name+' lazily, not at import time');
  // 5. Nothing the admin entry adds may be required eagerly by a producer-only module.
  for(const name of dispatchFiles.filter(file=>file.endsWith('.js')&&!modules.includes(file.replace(/\.js$/,''))))
    for(const producer of modules) assert(!local(producer).eager.includes(name.replace(/\.js$/,'')),
      'producer module '+producer+' eagerly requires adminGateway-only '+name);
  console.log(JSON.stringify({status:'PASS_PACKAGE_CLOSURE',modules:modules.length,dispatch_files:dispatchFiles.length,
    reachable:reached.size,eager_rule:'ENFORCED',http_lazy_dispatch:'ENFORCED',
    note:'static source graph only; captured node_modules and platform qualification are separate',
    cloud_calls:0,network_attempts:0}));
}
if(require.main===module)try{main();}catch(error){console.error(error);process.exitCode=1;}
