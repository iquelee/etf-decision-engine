'use strict';
// A new, separately approved execution ledger. The original stopped ledger is
// immutable. Database audit identity remains the ORIGINAL application so the
// existing rollout CLOSE -> activation -> OPEN chain is not severed.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFileSync}=require('child_process');
const root=path.resolve(__dirname,'../..'),originalRepo=path.resolve(root,'../_writer-child-owner-20261103');
const legacy=require('./host-executor'),flow=require('./execution-ledger'),q=require('./quiescence-plan'),evidence=require('./evidence-contract');
const originalApplicationSha='166237df961ed928a33420a5f4678ddf9b6bd0e56c9c3d84454895790c692fd7';
const originalSource='86838bb8bcfcb3b3e1c48020ef1c7f47a87423ec';
const originalOut=path.resolve(root,'../_v3-core-review-20261027/production-recovery-20261122');
const forbiddenObject='fnzip-upload/1795396856-6d9e5a82accc82ba/materializeIndicatorsNode24.zip';
const controllerPaths=Object.freeze([...require('./source-manifest').files(),...['upload-transport','continuation-policy','continuation-host','seal-continuation'].map(x=>'probes/v3-core-recovery/'+x+'.js')]);
const steps=Object.freeze(flow.steps.slice(flow.steps.indexOf('grant_materializeIndicators')));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function previous(state){assert(state&&state.application_sha256===originalApplicationSha&&state.phase==='STOPPED');
  assert.deepStrictEqual(Object.keys(state.steps),flow.steps);
  for(const step of flow.steps){const r=state.steps[step],n=flow.steps.indexOf(step),failed=flow.steps.indexOf('upload_materializeIndicators');
    assert(r.status===(n<failed?'SUCCEEDED':n===failed?'FAILED_OR_UNKNOWN':'PENDING')&&r.attempts===(n<=failed?1:0));
    if(n<=failed)assert(hex(r.payload_sha256));if(n<failed)assert(hex(r.result_sha256));
  }return state;
}
function initial(supplementSha){assert(hex(supplementSha));return{schema:1,protocol:'core-recovery-continuation-ledger-v1',original_application_sha256:originalApplicationSha,
  supplement_sha256:supplementSha,phase:'READY',steps:Object.fromEntries(steps.map(s=>[s,{status:'PENDING',attempts:0}]))};}
function validateSupplement(s){evidence.publicOnly(s);assert(s&&s.protocol==='core-recovery-upload-continuation-v1'&&s.status==='SEALED_REQUIRES_NEW_APPROVAL');
  assert(s.original_application_sha256===originalApplicationSha&&s.original_controller_source===originalSource);
  assert(s.original_execution_root===originalOut&&s.original_repository===originalRepo&&/^[a-f0-9]{40}$/.test(s.controller_source));
  assert(hex(s.original_stopped_ledger_sha256)&&hex(s.original_closure_file_sha256)&&hex(s.original_approval_record_sha256));
  assert.deepStrictEqual(s.ordered_steps,steps);assert.deepStrictEqual(Object.keys(s.controller_files_sha256).sort(),[...controllerPaths].sort());
  assert(Object.values(s.controller_files_sha256).every(hex));assert(s.forbidden_object_key===forbiddenObject&&s.bucket_full==='7472-tradingview-etf-d0fa42yy57cbc11b-1253568636');
  assert(s.new_grants===3&&s.additional_materializer_grant===1&&s.new_put_attempts===3&&s.remaining_mutation_submissions===17);
  assert(s.new_maintenance_document_writes===13&&s.maximum_cumulative_put_attempts===4&&s.business_invocations===0&&s.gen_changes===0);
  assert(s.reuse_original_application_for_database_audits===true&&s.reset_original_ledger===false&&s.reset_closure_clock===false);
  const expected=path.resolve(root,'../_v3-core-review-20261027/production-recovery-continuation-20261123');assert(s.execution_root===expected);
  return s;
}
function verifySource(s){assert(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()===s.controller_source);
  assert(execFileSync('git',['status','--porcelain','--untracked-files=all'],{cwd:root,encoding:'utf8'}).trim()==='');
  for(const file of controllerPaths){const full=path.resolve(root,file);assert(!fs.lstatSync(full).isSymbolicLink());const b=fs.readFileSync(full);
    assert(sha(b)===s.controller_files_sha256[file]);const committed=execFileSync('git',['show',s.controller_source+':'+file],{cwd:root});
    const lf=x=>Buffer.from(x.toString('utf8').replace(/\r\n/g,'\n'));assert(sha(lf(b))===sha(lf(committed)));}
}
function loadOriginal(){return require(path.join(originalRepo,'probes/v3-core-recovery/host-executor')).load(originalOut);}
function base(s){validateSupplement(s);verifySource(s);
  assert(sha(fs.readFileSync(path.join(originalOut,'EXECUTION_STATE.json')))===s.original_stopped_ledger_sha256);previous(JSON.parse(fs.readFileSync(path.join(originalOut,'EXECUTION_STATE.json'))));
  assert(sha(fs.readFileSync(path.join(originalOut,'CLOSURE.json')))===s.original_closure_file_sha256);
  assert(sha(fs.readFileSync(path.join(originalOut,'APPROVAL_RECORD.json')))===s.original_approval_record_sha256);
  const b=loadOriginal();assert(b.applicationSha===originalApplicationSha&&b.a.controller_source===originalSource);
  assert(require('util').isDeepStrictEqual(s.packages,b.a.packages)&&s.payload_source===b.a.payload_source);return b;
}
function load(out,{authorization=true}={}){assert(!fs.lstatSync(out).isSymbolicLink());out=fs.realpathSync(out);
  const bytes=fs.readFileSync(path.join(out,'SUPPLEMENT.json')),s=validateSupplement(JSON.parse(bytes)),supplementSha=sha(bytes);
  assert(fs.realpathSync(s.execution_root)===out);const b=base(s);
  assert(sha(fs.readFileSync(path.join(out,'CLOSURE.json')))===s.original_closure_file_sha256);
  if(authorization){const auth=JSON.parse(fs.readFileSync(path.join(out,'SUPPLEMENT_AUTHORIZATION.json')));
    assert.deepStrictEqual(Object.keys(auth).sort(),['approved','controller_source','operator_reference','original_application_sha256','supplement_sha256']);
    assert(auth.approved===true&&auth.original_application_sha256===originalApplicationSha&&auth.supplement_sha256===supplementSha&&auth.controller_source===s.controller_source);
    assert(typeof auth.operator_reference==='string'&&/^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(auth.operator_reference));}
  const state=JSON.parse(fs.readFileSync(path.join(out,'EXECUTION_STATE.json')));
  assert(state.supplement_sha256===supplementSha&&state.original_application_sha256===originalApplicationSha&&state.protocol==='core-recovery-continuation-ledger-v1');
  assert.deepStrictEqual(Object.keys(state.steps),steps);verifyReceipts(out,state,supplementSha);return{...b,originalOut:b.out,out,s,supplementSha,state};
}
function verifyReceipts(out,state,supplementSha){let pending=false;
  for(const step of steps){const row=state.steps[step];
    if(row.status==='PENDING'){assert(row.attempts===0);pending=true;continue;}
    assert(!pending&&row.status==='SUCCEEDED'&&row.attempts===1,'only a successful prefix can continue');
    const read=suffix=>JSON.parse(fs.readFileSync(path.join(out,step+'-'+suffix+'.json'))),intent=read('INTENT'),request=read('REQUEST'),result=read('RESULT');
    assert(intent.original_application_sha256===originalApplicationSha&&intent.supplement_sha256===supplementSha&&intent.step===step);
    assert(hex(row.payload_sha256)&&row.payload_sha256===intent.payload_sha256&&row.payload_sha256===q.digest(request));
    assert(hex(row.result_sha256)&&row.result_sha256===q.digest(result));evidence.publicOnly(result);
  }
}
function order(state,step,supplementSha){assert(state.schema===1&&state.protocol==='core-recovery-continuation-ledger-v1'&&state.original_application_sha256===originalApplicationSha);
  assert(state.phase==='READY'&&state.supplement_sha256===supplementSha&&steps.includes(step));
  const row=state.steps[step];assert(row.status==='PENDING'&&row.attempts===0);assert(steps.slice(0,steps.indexOf(step)).every(s=>state.steps[s].status==='SUCCEEDED'));return row;}
async function run({state,step,supplementSha,payload,claim,persist,submit,verify}){const row=order(state,step,supplementSha);
  const sealed=JSON.parse(JSON.stringify(payload)),identity={original_application_sha256:originalApplicationSha,supplement_sha256:supplementSha,step,payload_sha256:q.digest(sealed)};
  await claim(identity);row.status='INTENT';row.attempts=1;row.payload_sha256=identity.payload_sha256;
  try{await persist(state);}catch(_){state.phase='STOPPED';throw Error('INTENT_PERSIST_FAILED_NO_SUBMISSION');}
  try{const result=await verify(await submit(sealed));row.status='SUCCEEDED';row.result_sha256=q.digest(result);state.phase=step==='acceptance'?'COMPLETE':'READY';}
  catch(_){row.status='FAILED_OR_UNKNOWN';state.phase='STOPPED';}
  try{await persist(state);}catch(_){state.phase='STOPPED';throw Error('RESULT_PERSIST_FAILED_NO_RESUBMISSION');}
  assert(row.status==='SUCCEEDED','CONTINUATION_STOPPED_NO_RETRY');return state;
}
function resumeEvidence({e,s,supplementSha,a,closure,nowMs}){
  assert(e.step==='quiescence'&&e.payload.supplement_sha256===supplementSha&&e.payload.original_stopped_ledger_sha256===s.original_stopped_ledger_sha256);
  const result=evidence.verify({evidence:e,application:a,step:'quiescence',applicationSha:originalApplicationSha,lockedClosure:closure,nowMs});
  const codes=e.payload.code_readbacks;assert(Array.isArray(codes)&&codes.length===14&&new Set(codes.map(c=>c.function_name)).size===14);
  for(const [name,hash]of Object.entries(a.code_baseline)){const c=codes.find(c=>c.function_name===name);assert(c&&c.code_sha256===hash);evidence.queryId(c.query_request_id);}
  const r=e.payload.root;assert(r&&r.request_id===a.baseline.root.request_id&&r.identity_sha256===a.baseline.root.identity_sha256&&r.state==='HOLD'&&r.revision===2&&r.epoch===1&&r.receipt_status==='UNKNOWN'&&r.dual_index_equal===true);
  assert(require('util').isDeepStrictEqual(e.payload.controls.materializeIndicators,a.baseline.controls.materializeIndicators));return result;
}
module.exports={root,originalRepo,originalOut,originalApplicationSha,originalSource,forbiddenObject,controllerPaths,steps,sha,previous,initial,validateSupplement,verifySource,base,loadOriginal,load,verifyReceipts,order,run,resumeEvidence,legacy,q,evidence};
