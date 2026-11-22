'use strict';
// Host only; never packaged/deployed. No implicit credentials or business calls.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),https=require('https');
const {execFileSync}=require('child_process'),flow=require('./execution-ledger'),contract=require('./execution-application');
const evidence=require('./evidence-contract'),q=require('./quiescence-plan'),{channel}=require('./raw-channel');
const rootTool=require('./natural-root-disposition'),activation=require('./natural-activation-store'),gate=require('./rollout-maintenance-store');
const {verifyPackage}=require('../../scripts/lib/verified-writer-package');
const manifest=require('./source-manifest');
const root=path.resolve(__dirname,'../..'),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function exclusive(file,value){const fd=fs.openSync(file,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function real(file){assert(!fs.lstatSync(file).isSymbolicLink());return fs.realpathSync(file);}
function sourceBound(a,{git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()}={}){
  assert(git('rev-parse','HEAD')===a.controller_source,'approved exact controller source required');
  assert(git('status','--porcelain','--untracked-files=all')==='','clean controller tree required');
  assert.deepStrictEqual(Object.keys(a.controller_files_sha256).sort(),manifest.files());
  for(const [file,hash]of Object.entries(a.controller_files_sha256)){
    const absolute=path.resolve(root,file);assert(absolute.startsWith(root+path.sep)&&real(absolute)===absolute);
    const physical=fs.readFileSync(absolute);assert(sha(physical)===hash,'approved physical controller bytes required');
    const committed=execFileSync('git',['show',a.controller_source+':'+file],{cwd:root});
    const lf=bytes=>Buffer.from(bytes.toString('utf8').replace(/\r\n/g,'\n'));
    assert(sha(lf(physical))===sha(lf(committed)),'committed source must agree (only checkout CRLF permitted)');
  }
}
function load(out){out=real(out);const applicationFile=path.join(out,'APPLICATION.json'),text=fs.readFileSync(applicationFile),a=contract.validate(JSON.parse(text));
  assert(real(a.execution_root)===out,'execution root must be the approved physical directory');sourceBound(a);
  const applicationSha=sha(text),auth=read(path.join(out,'AUTHORIZATION.json'));
  assert(auth.approved===true&&auth.application_sha256===applicationSha&&auth.controller_source===a.controller_source);
  assert(Object.keys(auth).sort().join(',')==='application_sha256,approved,controller_source,operator_reference');
  assert(typeof auth.operator_reference==='string'&&/^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(auth.operator_reference));
  const state=read(path.join(out,'EXECUTION_STATE.json'));assert(state.application_sha256===applicationSha);
  // Hash-verify the captured SDK before loading any package code. No installs.
  const sdk=verifyPackage(a.sdk.root,a.sdk.map_file);assert(sha(fs.readFileSync(a.sdk.map_file))===a.sdk.map_sha256);
  assert(require(path.join(sdk.root,'node_modules/@cloudbase/node-sdk/package.json')).version===a.sdk.version);
  assert(require(path.join(sdk.root,'node_modules/@cloudbase/database/package.json')).version===a.sdk.database_version);
  for(const p of a.packages){assert(sha(fs.readFileSync(p.zip_file))===p.zip_sha256&&fs.statSync(p.zip_file).size===p.zip_bytes);}
  return{out,a,applicationSha,auth,state,sdk};
}
function credentials(c,now){assert(c&&Object.keys(c).sort().join(',')==='obtained_at,secretId,secretKey,sessionToken');
  const at=Date.parse(c.obtained_at);assert(new Date(at).toISOString()===c.obtained_at&&at<=now&&now-at<=120000);
  for(const k of ['secretId','secretKey','sessionToken'])assert(typeof c[k]==='string'&&c[k].length>=16&&c[k].length<=8192&&!c[k].includes('*'));
  return{secretId:c.secretId,secretKey:c.secretKey,sessionToken:c.sessionToken};
}
function database(sdkRoot,c){const sdk=require(path.join(sdkRoot,'node_modules/@cloudbase/node-sdk'));
  const client=sdk.init({env:contract.environment,...c,retries:0,keepalive:false,timeout:15000,debug:false,throwOnCode:true}),db=client.database();
  assert(db.config.envName===contract.environment&&db.config.retries===0&&db.config.keepalive===false);return db;}
async function databaseStep(db,step,decision,now){
  if(step==='close_admin'||step==='open_admin')return gate.createStore({database:db}).apply(decision,now);
  if(step==='close_root')return rootTool.createStore({database:db}).close(decision,now);
  assert(['activate_materializer','activate_daily'].includes(step));return activation.createStore({database:db}).activate(decision,now);
}
function put({capability,selection,bytes,receipt}){
  assert(capability&&Object.keys(capability).every(k=>['step','uploadUrl','uploadHeaders'].includes(k)));
  const url=new URL(capability.uploadUrl);assert(url.protocol==='https:'&&url.username===''&&url.password==='');
  assert(url.hostname.startsWith(contract.bucket+'-')&&url.hostname.endsWith('.cos.ap-shanghai.myqcloud.com'));
  assert(decodeURIComponent(url.pathname).replace(/^\//,'')===selection.cosObjectName);
  assert(sha(bytes)===receipt.zip_sha256&&bytes.length===receipt.zip_bytes);
  assert(crypto.createHash('md5').update(bytes).digest('hex')===receipt.zip_md5);
  const supplied=capability.uploadHeaders||{};assert(supplied&&typeof supplied==='object'&&!Array.isArray(supplied));
  assert(Object.keys(supplied).every(k=>!['host','content-length','transfer-encoding'].includes(k.toLowerCase())));
  return new Promise((resolve,reject)=>{const req=https.request(url,{method:'PUT',headers:{...supplied,'Content-Type':'application/zip','Content-Length':String(bytes.length)}},res=>{
    res.resume();res.on('error',()=>reject(Error('UPLOAD_UNKNOWN')));res.on('end',()=>resolve({http_status:res.statusCode,etag:String(res.headers.etag||'').replace(/"/g,'').toLowerCase()}));});
    req.setTimeout(60000,()=>req.destroy(Error('UPLOAD_UNKNOWN')));req.on('error',()=>reject(Error('UPLOAD_UNKNOWN')));req.end(bytes);});
}
function persistence(out){return value=>{const temporary=path.join(out,'EXECUTION_STATE.tmp');
  exclusive(temporary,value);fs.renameSync(temporary,path.join(out,'EXECUTION_STATE.json'));};}
async function execute({out,step,evidenceFile,input=process.stdin,output=process.stdout,now=()=>Date.now(),dbFactory=database,upload=put,loadState=load}){
  const io=channel(input,output); // Refuse pipes BEFORE reading or writing state.
  try{const {a,applicationSha,state,sdk,out:directory}=loadState(out);out=directory;flow.validateOrder(state,step,applicationSha);
    const closureFile=path.join(out,'CLOSURE.json'),closure=fs.existsSync(closureFile)?read(closureFile):null;
    let e=null,payload;
    if(flow.databaseSteps.includes(step)||['preflight','quiescence','historical_review','acceptance'].includes(step)){
      assert(evidenceFile);e=read(evidenceFile);evidence.verify({evidence:e,application:a,step,applicationSha,lockedClosure:closure,nowMs:now()});
      payload=flow.databaseSteps.includes(step)?contract.databasePayload(a,step,applicationSha,e,sha(fs.readFileSync(evidenceFile)),now()):{step,evidence_sha256:sha(fs.readFileSync(evidenceFile))};
    }else{let code;const m=/^(upload|update)_(.+)$/.exec(step);
      if(m)code=read(path.join(out,'grant_'+m[2]+'-RESULT.json')).selection;
      payload=contract.nativePayload(a,step,code);
    }
    await flow.run({state,step,applicationSha,payload,persist:persistence(out),
      claim:identity=>exclusive(path.join(out,step+'-INTENT.json'),identity),
      submit:async request=>{
        exclusive(path.join(out,step+'-REQUEST.json'),request);io.send({protocol:'core-recovery-host-v1',phase:'SUBMIT_ONCE',step});
        if(e&&!flow.databaseSteps.includes(step))return{public_evidence:e};
        const message=await io.receive();assert(message.step===step);io.check();
        if(flow.databaseSteps.includes(step)){
          // Revalidate after the operator/channel delay and before a transaction.
          evidence.verify({evidence:e,application:a,step,applicationSha,lockedClosure:closure,nowMs:now()});
          assert(message.application_sha256===applicationSha);
          const cap=credentials(message.credentials,now()),db=dbFactory(sdk.root,cap);
          const result=await databaseStep(db,step,request,now);return{database_result:result};
        }
        if(step.startsWith('upload_')){const producer=step.slice(7),receipt=contract.packageFor(a,producer);
          return{upload_result:await upload({capability:message,selection:read(path.join(out,'grant_'+producer+'-RESULT.json')).selection,bytes:fs.readFileSync(receipt.zip_file),receipt})};}
        return message;
      },verify:async response=>{
        io.check();let result;
        if(response.public_evidence)result=evidence.verify({evidence:e,application:a,step,applicationSha,lockedClosure:closure,nowMs:now()});
        else if(flow.databaseSteps.includes(step)){result=response.database_result;evidence.publicOnly(result);
          if(!result||result.ok!==true){exclusive(path.join(out,step+'-FAILURE.json'),result||{reason:'MISSING_ACK'});assert(false,'database rejected or outcome unknown');}}
        else if(step.startsWith('grant_')){assert(response.step===step&&response.application_sha256===applicationSha);evidence.queryId(response.request_id);
          result={selection:contract.selection(response.selection,step.slice(6)+'Node24'),request_id:response.request_id};}
        else if(step.startsWith('upload_')){result=response.upload_result;const p=contract.packageFor(a,step.slice(7));assert(result.http_status===200&&result.etag===p.zip_md5);}
        else result=evidence.nativeResult({application:a,step,response:response.response,evidence:response.evidence,applicationSha,request:payload,nowMs:now()});
        evidence.publicOnly(result);exclusive(path.join(out,step+'-RESULT.json'),result);return result;
      }});
    io.send({protocol:'core-recovery-host-v1',phase:'SUCCEEDED_NO_RETRY',step});return state;
  }finally{io.close();}
}
function lockClosure(out,file,now=Date.now()){
  const c=load(out);assert(c.state.phase==='READY');const last='close_timer_'+(flow.timers.length-1);
  assert(c.state.steps[last].status==='SUCCEEDED'&&c.state.steps.quiescence.status==='PENDING');
  const value=read(file);evidence.publicOnly(value);q.validateClosure(value,now);
  for(const t of value.timers)evidence.fresh(t.observed_at,now);evidence.fresh(value.admin.observed_at,now);evidence.fresh(value.cutoff_at,now);
  assert(value.admin.revision===c.a.baseline.rollout_revision+1);
  for(const [i,t]of flow.timers.entries()){
    const receipt=read(path.join(c.out,'close_timer_'+i+'-RESULT.json')),row=value.timers.find(x=>x.functionName===t.functionName&&x.triggerName===t.triggerName);
    assert(receipt.kind==='TIMER_UPDATED_AND_READ_BACK'&&receipt.enable==='CLOSE'&&receipt.modification_time===row.modification_time);
  }
  exclusive(path.join(c.out,'CLOSURE.json'),value);return q.plan(c.a.quiescence_profile,value.cutoff_at);
}
async function selfTest(input=process.stdin,output=process.stdout){const io=channel(input,output);try{io.send({phase:'RAW_INPUT_READY_NO_NETWORK'});
  const v=await io.receive();assert(v.operation==='ROUND_TRIP');io.check();io.send({phase:'RAW_RECEIVED_NOT_ECHOED',fields:Object.keys(v).length});}finally{io.close();}}
async function fingerprint(input=process.stdin,output=process.stdout){const io=channel(input,output);try{io.send({phase:'RAW_PRIVATE_SNAPSHOT_READY_NO_NETWORK'});
  const v=await io.receive();io.check();const c=v.control,r=v.request;
  assert(c.revision===2&&c.epoch===1&&r.request_id===activation.root.request_id);
  const at=new Date().toISOString(),identity=rootTool.fingerprint(r);
  rootTool.record({source:'MANUAL_OPERATOR',decision:'CLOSE_WITHOUT_REPLAY',root:activation.root,identity_sha256:identity,
    control_revision:2,epoch:1,operator_reference:'READ_ONLY_FINGERPRINT_NO_DECISION',evidence_reference:'READ_ONLY_SNAPSHOT',
    application_sha256:'0'.repeat(64),evidence_sha256:'0'.repeat(64),decided_at:at,
    quiescence:{reference:'SHAPE_CHECK_ONLY_NOT_ATTESTATION',observed_at:at,entries_closed:true,executions_terminal:true,retries_accounted_for:true}},c,r,v.token);
  const admission=require('../../release/writer-admission'),next=admission.transition(c,{...c.active,revision:2,type:'finish'},activation.bind('fetchDailyData'));
  assert(next.ok);next.next.receipts=[];
  io.send({phase:'PUBLIC_FINGERPRINT_ONLY',root:{request_id:r.request_id,revision:2,epoch:1,identity_sha256:identity},closed_control:next.next,
    database_calls:0,decision_created:false});
}finally{io.close();}}
module.exports={sha,exclusive,sourceBound,load,credentials,database,databaseStep,put,persistence,execute,lockClosure,selfTest,fingerprint};
if(require.main===module){const args=process.argv.slice(2);Promise.resolve().then(()=>{
  if(args.length===1&&args[0]==='--self-test')return selfTest();
  if(args.length===1&&args[0]==='--fingerprint')return fingerprint();
  assert([4,6].includes(args.length)&&args[0]==='--out');
  if(args[2]==='--lock-closure'&&args.length===4)return console.log(JSON.stringify(lockClosure(args[1],args[3])));
  assert(args[2]==='--step'&&(args.length===4||args[4]==='--evidence'));
  return execute({out:args[1],step:args[3],evidenceFile:args[5]});
}).catch(()=>{process.stdout.write('STOPPED_HOST_NO_RETRY\n');process.exitCode=1;});}
