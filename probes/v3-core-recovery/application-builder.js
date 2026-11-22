'use strict';
// Offline sealing only. Produces NO authorization and performs NO cloud calls.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert'),{execFileSync}=require('child_process');
const contract=require('./execution-application'),flow=require('./execution-ledger'),q=require('./quiescence-plan');
const {publicOnly}=require('./evidence-contract'),manifest=require('./source-manifest'),{exclusive}=require('./host-executor');
const root=path.resolve(__dirname,'../..'),audit=path.resolve(root,'../_v3-core-review-20261027');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function build({input,out,source,now=Date.now()}){
  publicOnly(input);assert(/^[a-f0-9]{40}$/.test(source));
  assert(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()===source);
  assert(execFileSync('git',['status','--porcelain','--untracked-files=all'],{cwd:root,encoding:'utf8'}).trim()==='');
  assert(Date.parse(input.observed_at)<=now&&Date.parse(input.observed_at)>=now-3600000,'refresh the read-only seal input');
  const destination=path.resolve(out);assert(path.dirname(destination)===audit&&!fs.existsSync(destination),'one new audit directory, no overwrite');
  // Validate all artifacts before creating the execution directory.
  const packages=flow.producers.map(producer=>{
    const group=producer==='fetchDailyData'?'child-budget-01649a6-core':'child-budget-01649a6-admin',target=producer+'Node24';
    const expected=require('../../release/v3-core-child-budget-candidates-20261121.json').groups.flatMap(g=>g.packages).find(p=>p.producer===producer);
    const zip_file=path.join(audit,group,target+'.zip'),map_file=path.join(audit,group,target+'.files.json'),bytes=fs.readFileSync(zip_file);
    assert(sha(bytes)===expected.zip_sha256&&sha(fs.readFileSync(map_file))===expected.map_sha256);
    return{...expected,zip_file,map_file,zip_bytes:bytes.length,zip_md5:crypto.createHash('md5').update(bytes).digest('hex')};
  });
  const application={protocol:'v3-core-recovery-execution-v1',status:'SEALED_REQUIRES_EXACT_APPROVAL',scope:'V3_CORE_ONLY',
    environment:contract.environment,region:contract.region,payload_source:'01649a6e1f5fb1c86ccb819e69529e31ca3fc855',controller_source:source,
    execution_root:destination,sealed_at:new Date(now).toISOString(),input_sha256:q.digest(input),ordered_steps:[...flow.steps],
    production_business_invocations:0,new_infrastructure_resources:0,new_storage_objects:3,gen_changes:0,packages,
    sdk:{version:'2.11.0',database_version:'1.4.1',root:path.join(audit,'runtime24-writer-plan/runDecisionEngine-download'),
      map_file:path.join(audit,'runtime24-writer-plan/runDecisionEngine.files.json'),map_sha256:'42850ff5c0566162cbbff51c414549e337223b0df1f5dcddd163ab491194f08f'},
    baseline:input.baseline,core_functions:input.core_functions,code_baseline:input.code_baseline,configuration_baseline:input.configuration_baseline,timer_baseline:input.timer_baseline,
    quiescence_profile:input.quiescence_profile,quiescence_model:'CONSERVATIVE_PER_HOP_TTL',
    minimum_quiescence_seconds:q.plan(input.quiescence_profile,new Date(now).toISOString()).wait_seconds,
    controller_files_sha256:manifest.hashes(),
    exact_scope:{database_decisions:flow.databaseSteps,maximum_database_document_writes:15,
      timer_updates:flow.timers.flatMap(t=>[{...t,enable:'CLOSE'},{...t,enable:'OPEN'}]),timer_update_count:14,
      code_update_targets:flow.producers.map(p=>p+'Node24'),single_object_uploads:3,mutation_submissions:25,
      infrastructure_resource_creation:0,new_storage_objects:3,invocations:0,iam_changes:0,cls_changes:0,index_changes:0,collection_creation:0,
      environment_variable_changes:0,async_policy_changes:0,cron_changes:0,route_changes:0,legacy_timer_changes:0,gen_changes:0},
    execution_policy:{application_approval_required:true,each_step_attempts:1,retry_or_resume_intent:false,
      exception:'STOP_NO_RESUBMIT_NO_FALLBACK_NO_CLEANUP',exclusive_intent_fsync_before_submission:true,
      temporary_credentials:'Fresh account login capability, raw non-echo TTY, RAM only, explicit env, retries=0',
      production_signing_key_files:'NEVER_READ_OR_HASH',closure_clock:'after all fourteen timers read CLOSED and admin rollout CLOSED',
      closure_snapshot:'one permanent exclusive CLOSURE.json; timer modification times must survive the wait unchanged',
      quiescence:'65415 seconds minimum plus full native pagination and fresh closed-entry/database census; no automatic activation',
      quiescence_limitation:'Conservative TTL-at-each-hop model, not independent proof of provider queue semantics. Logs do not expose unstarted queued messages.',
      business_status_of_old_root:'NOT_ASSERTED; CLOSE_WITHOUT_REPLAY is not business completion',
      restore_order:'materializer first, daily second; seven new timers restored, admin opened last',
      acceptance:'read-only new natural daily root plus materializer/RDE dual receipts, six finalized bars, advanced formal pointer and matching COMPLETE v3.6.8 run manifest; full system readiness is a separate review; no manual replay'},
    transport_qualification:require('../../release/v3-core-production-recovery-draft-20261121.json').transport_qualification};
  contract.validate(application);publicOnly(application);
  require('../../scripts/lib/verified-writer-package').verifyPackage(application.sdk.root,application.sdk.map_file);
  fs.mkdirSync(destination);exclusive(path.join(destination,'APPLICATION.json'),application);
  const applicationSha=sha(fs.readFileSync(path.join(destination,'APPLICATION.json')));
  exclusive(path.join(destination,'EXECUTION_STATE.json'),flow.ledger(applicationSha));
  exclusive(path.join(destination,'SEAL_INPUT.json'),input);
  exclusive(path.join(destination,'REQUEST_TEMPLATES.json'),{
    application_sha256:applicationSha,
    timers:flow.steps.filter(s=>/^(close|open)_timer_/.test(s)).map(step=>({step,request:contract.nativePayload(application,step)})),
    code:flow.producers.map(producer=>({producer,grant:contract.nativePayload(application,'grant_'+producer),
      update:contract.nativePayload(application,'update_'+producer,{cosBucketName:contract.bucket,cosBucketRegion:contract.region,
        cosObjectName:'fnzip-upload/APPROVED_SINGLE_GRANT/'+producer+'Node24.zip'}),cos_selection:'must equal preceding one-shot grant result'})),
    database:'Five exact decision schemas and builders are bound by controller_files_sha256; only current times/evidence references/revisions from qualified inputs vary.'});
  return{status:'SEALED_NOT_AUTHORIZED',application_sha256:applicationSha,controller_source:source,out:destination,steps:flow.steps.length,
    maximum_mutation_submissions:25,authorization_file_created:false,cloud_calls:0};
}
module.exports={build};
if(require.main===module){try{const args=process.argv.slice(2);assert(args.length===6&&args[0]==='--input'&&args[2]==='--out'&&args[4]==='--source');
  console.log(JSON.stringify(build({input:JSON.parse(fs.readFileSync(args[1],'utf8')),out:args[3],source:args[5]})));
}catch(_){console.error('SEAL_REJECTED_NO_CLOUD_CALLS');process.exitCode=1;}}
