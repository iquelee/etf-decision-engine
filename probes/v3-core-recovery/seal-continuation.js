'use strict';
// Local-only. Does not create authorization or contact any cloud service.
const assert=require('assert'),fs=require('fs'),path=require('path'),{execFileSync}=require('child_process');
const p=require('./continuation-policy');
function build(){
  const git=(...args)=>execFileSync('git',args,{cwd:p.root,encoding:'utf8'}).trim();
  assert(git('status','--porcelain','--untracked-files=all')==='','commit clean controller before sealing');
  const a=p.loadOriginal();assert(a.applicationSha===p.originalApplicationSha&&a.a.controller_source===p.originalSource);
  p.previous(a.state);
  const hash=file=>p.sha(fs.readFileSync(path.join(p.originalOut,file)));
  const executionRoot=path.resolve(p.root,'../_v3-core-review-20261027/production-recovery-continuation-20261123');
  const s={protocol:'core-recovery-upload-continuation-v1',status:'SEALED_REQUIRES_NEW_APPROVAL',controller_source:git('rev-parse','HEAD'),
    controller_files_sha256:Object.fromEntries(p.controllerPaths.map(f=>[f,p.sha(fs.readFileSync(path.join(p.root,f)))])),
    original_controller_source:p.originalSource,original_application_sha256:p.originalApplicationSha,original_execution_root:p.originalOut,
    original_repository:p.originalRepo,original_stopped_ledger_sha256:hash('EXECUTION_STATE.json'),original_closure_file_sha256:hash('CLOSURE.json'),
    original_approval_record_sha256:hash('APPROVAL_RECORD.json'),execution_root:executionRoot,ordered_steps:[...p.steps],
    payload_source:a.a.payload_source,packages:a.a.packages,bucket_full:'7472-tradingview-etf-d0fa42yy57cbc11b-1253568636',forbidden_object_key:p.forbiddenObject,
    new_grants:3,additional_materializer_grant:1,new_put_attempts:3,maximum_cumulative_put_attempts:4,remaining_mutation_submissions:17,
    new_maintenance_document_writes:13,business_invocations:0,gen_changes:0,reuse_original_application_for_database_audits:true,
    reset_original_ledger:false,reset_closure_clock:false,original_upload_outcome:'FAILED_OR_UNKNOWN_UNCHANGED',
    diagnosis:'OFFICIAL_HEADER_ARRAY_REJECTED_BY_ORIGINAL_ADAPTER_REPRODUCED_OFFLINE; ORIGINAL_RAW_ERROR_NOT_RETAINED',
    provider_reference:{repository:'TencentCloudBase/CloudBase-AI-Toolkit',commit:'48d78b75939bae0695f6d34209afbaf9f6226fce',file:'mcp/src/tools/function-cos-upload.ts'},
    grant_provenance:'LOCAL_PERMANENT_INTENT_REFERENCE_IS_NOT_PROVIDER_ACKNOWLEDGEMENT',
    fresh_resume_required:['original_cutoff_full_window_census','14_code_baselines','14_closed_timers_unchanged_modification_time','admin_closed_revision_1',
      'fixed_root_unknown_identity','materializer_hold_revision_3','runtime_retry_profiles_unchanged','zero_jobs_and_unfinished_cycles'],
    failure_policy:'STOP_NO_RETRY_REGRANT_FALLBACK_RESET_RESCHEDULE_DELETE_OR_CLEANUP',
    deployment_authorized:false,cloud_mutations:0};
  p.validateSupplement(s);p.base(s);return s;
}
function seal(){const s=build(),out=s.execution_root;assert(!fs.existsSync(out),'never overwrite an existing continuation');
  fs.mkdirSync(out);p.legacy.exclusive(path.join(out,'SUPPLEMENT.json'),s);
  const supplementSha=p.sha(fs.readFileSync(path.join(out,'SUPPLEMENT.json')));
  fs.copyFileSync(path.join(p.originalOut,'CLOSURE.json'),path.join(out,'CLOSURE.json'),fs.constants.COPYFILE_EXCL);
  p.legacy.exclusive(path.join(out,'PREVIOUS_EXECUTION.json'),JSON.parse(fs.readFileSync(path.join(p.originalOut,'EXECUTION_STATE.json'))));
  p.legacy.exclusive(path.join(out,'EXECUTION_STATE.json'),p.initial(supplementSha));
  p.legacy.exclusive(path.join(out,'LOCAL_VERIFICATION.json'),{supplement_sha256:supplementSha,controller_source:s.controller_source,
    original_stopped_ledger_sha256:s.original_stopped_ledger_sha256,original_application_sha256:p.originalApplicationSha,
    ordered_steps:p.steps.length,authorization_created:false,cloud_calls:0,cloud_mutations:0});
  p.load(out,{authorization:false});return{execution_root:out,controller_source:s.controller_source,supplement_sha256:supplementSha,
    original_application_sha256:p.originalApplicationSha,steps:p.steps.length,authorization_created:false,cloud_mutations:0};
}
module.exports={build,seal};
if(require.main===module){assert(process.argv.length===2);console.log(JSON.stringify(seal()));}
