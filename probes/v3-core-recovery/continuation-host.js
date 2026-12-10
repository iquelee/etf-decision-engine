'use strict';
// New host for the explicitly approved supplement. No changes to original
// application, ledger, intents, closure, SDK, payload ZIPs or database audit ID.
const assert=require('assert'),fs=require('fs'),path=require('path');
const policy=require('./continuation-policy'),transport=require('./upload-transport');
const {legacy,evidence,q}=policy,contract=require('./execution-application');
const {channel}=require('./raw-channel');
function readPublic(out,file){const full=fs.realpathSync(file);assert(path.dirname(full)===out&&!fs.lstatSync(file).isSymbolicLink());
  assert(/^[A-Za-z0-9_.-]+\.json$/.test(path.basename(full)));const e=JSON.parse(fs.readFileSync(full));evidence.publicOnly(e);return e;}
function persist(out,state){const temp=path.join(out,'EXECUTION_STATE.tmp');legacy.exclusive(temp,state);fs.renameSync(temp,path.join(out,'EXECUTION_STATE.json'));}
function ensureFresh(e,ctx,step,nowMs){assert(e.payload.supplement_sha256===ctx.supplementSha);
  return evidence.verify({evidence:e,application:ctx.a,step,applicationSha:policy.originalApplicationSha,lockedClosure:ctx.closure,nowMs});}
function uploadInput(ctx,step,message){const producer=step.slice(7),receipt=contract.packageFor(ctx.a,producer);
  assert(message&&message.step===step);const grant=JSON.parse(fs.readFileSync(path.join(ctx.out,'grant_'+producer+'-RESULT.json')));
  assert(grant.selection.cosObjectName!==policy.forbiddenObject);
  return{capability:message,selection:grant.selection,receipt,bytes:fs.readFileSync(receipt.zip_file),bucketFull:ctx.s.bucket_full};}
function context(out){const ctx=policy.load(out);ctx.closure=JSON.parse(fs.readFileSync(path.join(ctx.out,'CLOSURE.json')));return ctx;}
async function execute({out,step,evidenceFile,input=process.stdin,output=process.stdout,now=()=>Date.now(),load=context,
  dbFactory=legacy.database,uploader=transport.createUploader,packageInput=uploadInput}){
  const io=channel(input,output);let ctx,ordered=false;
  try{ctx=load(out);out=ctx.out;policy.order(ctx.state,step,ctx.supplementSha);ordered=true;
    let e=null,payload,capability=null;
    if(step==='grant_materializeIndicators'){
      assert(evidenceFile);e=readPublic(out,evidenceFile);
      policy.resumeEvidence({e,s:ctx.s,supplementSha:ctx.supplementSha,a:ctx.a,closure:ctx.closure,nowMs:now()});
    }
    if(['close_root','activate_materializer','activate_daily','open_admin','historical_review','acceptance'].includes(step)){
      assert(evidenceFile);e=readPublic(out,evidenceFile);ensureFresh(e,ctx,step,now());
      payload=['close_root','activate_materializer','activate_daily','open_admin'].includes(step)?
        contract.databasePayload(ctx.a,step,policy.originalApplicationSha,e,legacy.sha(fs.readFileSync(evidenceFile)),now()):{step,evidence_sha256:legacy.sha(fs.readFileSync(evidenceFile))};
    }else{let code;const m=/^(upload|update)_(.+)$/.exec(step);if(m)code=JSON.parse(fs.readFileSync(path.join(out,'grant_'+m[2]+'-RESULT.json'))).selection;
      payload=contract.nativePayload(ctx.a,step,code);}
    if(step.startsWith('upload_')){
      io.send({protocol:'core-recovery-continuation-host-v1',phase:'CAPABILITY_PRECHECK_NO_INTENT',step});
      capability=await io.receive();io.check();
      try{const p=transport.prepare({...packageInput(ctx,step,capability),nowMs:now(),minimumRemainingSeconds:120});
        legacy.exclusive(path.join(out,step+'-CAPABILITY-PREFLIGHT.json'),p.public);
      }catch(error){const safe=error instanceof transport.UploadError?error.safe:{reason:'UPLOAD_CAPABILITY_REJECTED'};
        legacy.exclusive(path.join(out,step+'-PREFLIGHT-FAILURE.json'),{phase:'BEFORE_INTENT',...safe});
        ctx.state.phase='STOPPED';ctx.state.steps[step]={status:'REJECTED_BEFORE_INTENT',attempts:0};persist(out,ctx.state);throw Error('CAPABILITY_REJECTED_NO_REQUEST');}
    }
    await policy.run({state:ctx.state,step,supplementSha:ctx.supplementSha,payload,
      claim:identity=>legacy.exclusive(path.join(out,step+'-INTENT.json'),identity),persist:state=>persist(out,state),
      submit:async request=>{
        legacy.exclusive(path.join(out,step+'-REQUEST.json'),request);io.send({protocol:'core-recovery-continuation-host-v1',phase:'SUBMIT_ONCE',step});
        if(['historical_review','acceptance'].includes(step))return{evidence:e};
        if(step.startsWith('upload_')){io.check();return{upload:await uploader({record:observation=>{
          evidence.publicOnly(observation);legacy.exclusive(path.join(out,step+'-TRANSPORT.json'),observation);},now})(packageInput(ctx,step,capability))};}
        const message=await io.receive();assert(message.step===step);io.check();
        if(['close_root','activate_materializer','activate_daily','open_admin'].includes(step)){
          ensureFresh(e,ctx,step,now());assert(message.original_application_sha256===policy.originalApplicationSha&&message.supplement_sha256===ctx.supplementSha);
          const cap=legacy.credentials(message.credentials,now()),db=dbFactory(ctx.sdk.root,cap);
          return{database:await legacy.databaseStep(db,step,request,now)};
        }
        if(step.startsWith('grant_')){
          assert(message.original_application_sha256===policy.originalApplicationSha&&message.supplement_sha256===ctx.supplementSha&&message.provider_success===true);
          const producer=step.slice(6),receipt=contract.packageFor(ctx.a,producer),selection=contract.selection(message.selection,receipt.target);
          assert(selection.cosObjectName!==policy.forbiddenObject);
          const validated=transport.prepare({capability:{step,uploadUrl:message.uploadUrl,uploadHeaders:message.uploadHeaders},selection,receipt,
            bytes:fs.readFileSync(receipt.zip_file),bucketFull:ctx.s.bucket_full,nowMs:now(),minimumRemainingSeconds:120});
          if(step==='grant_materializeIndicators')policy.resumeEvidence({e,s:ctx.s,supplementSha:ctx.supplementSha,a:ctx.a,closure:ctx.closure,nowMs:now()});
          return{grant:{selection,request_id:'local-intent:'+ctx.supplementSha+':'+q.digest(request),request_id_kind:'LOCAL_PERMANENT_INTENT_REFERENCE',
            provider_request_id:null,capability_metadata:validated.public}};
        }
        return message;
      },verify:async response=>{
        io.check();let result;
        if(['historical_review','acceptance'].includes(step))result=ensureFresh(e,ctx,step,now());
        else if(response.grant)result=response.grant;
        else if(response.database){result=response.database;evidence.publicOnly(result);
          if(result.ok!==true){legacy.exclusive(path.join(out,step+'-FAILURE.json'),result);throw Error('DATABASE_OUTCOME_REJECTED_OR_UNKNOWN');}}
        else if(response.upload){result=response.upload;const receipt=contract.packageFor(ctx.a,step.slice(7));
          assert(result.http_status===200&&result.etag===receipt.zip_md5,'UPLOAD_NOT_CONFIRMED');}
        else{assert(response.evidence.payload.supplement_sha256===ctx.supplementSha);result=evidence.nativeResult({application:ctx.a,step,response:response.response,
          evidence:response.evidence,applicationSha:policy.originalApplicationSha,request:payload,nowMs:now()});}
        evidence.publicOnly(result);legacy.exclusive(path.join(out,step+'-RESULT.json'),result);return result;
      }});
    io.send({protocol:'core-recovery-continuation-host-v1',phase:'SUCCEEDED_NO_RETRY',step});return ctx.state;
  }catch(error){if(ctx&&ordered&&ctx.state.phase==='READY'&&ctx.state.steps[step].status==='PENDING'){
      ctx.state.phase='STOPPED';ctx.state.steps[step]={status:'REJECTED_BEFORE_INTENT',attempts:0};persist(out,ctx.state);
    }throw error;
  }finally{io.close();}
}
module.exports={execute,context,readPublic,uploadInput,ensureFresh,persist};
if(require.main===module){const args=process.argv.slice(2);Promise.resolve().then(()=>{
  assert([4,6].includes(args.length)&&args[0]==='--out'&&args[2]==='--step'&&(args.length===4||args[4]==='--evidence'));
  return execute({out:args[1],step:args[3],evidenceFile:args[5]});
}).catch(()=>{process.stdout.write('STOPPED_CONTINUATION_NO_RETRY\n');process.exitCode=1;});}
