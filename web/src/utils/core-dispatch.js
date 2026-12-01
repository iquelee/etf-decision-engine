const targets = new Set(['fetchDailyData','fetchRealtimeData','fetchFundamentalNews','extractFundamental']);
export const isDispatchEndpoint = endpoint => /\/api\/admin\/(fetch|intel\/refresh)(?:[?#]|$)/.test(endpoint);
export function validateDispatch(value) {
  if (!value || value.schema !== 1 || value.state !== 'QUEUED' || !Array.isArray(value.jobs) || !value.jobs.length || value.jobs.length > 4 ||
      Object.keys(value).sort().join(',') !== 'jobs,schema,state') throw Error('接单确认格式异常');
  const seen = new Set();
  for (const job of value.jobs) {
    if (!job || Object.keys(job).sort().join(',') !== 'job_id,state,target' || !/^dispatch:[a-f0-9]{64}$/.test(job.job_id) ||
        !targets.has(job.target) || job.state !== 'PREPARED' || seen.has(job.job_id)) throw Error('任务接单确认格式异常');
    seen.add(job.job_id);
  }
  return JSON.parse(JSON.stringify(value));
}
export function dispatchAcknowledgment(json, endpoint) {
  if (!isDispatchEndpoint(endpoint) || json?.code !== 0) return null;
  if (json.writer_dispatch) return validateDispatch(json.writer_dispatch);
  if (json.data?.cooled === true && json.data?.triggered === false) return null;
  throw Error('未收到持久接单确认，请先核对执行结果');
}
export function unwrapCoreDispatch(json, endpoint) {
  if (!isDispatchEndpoint(endpoint) || !json?.writer_dispatch) return json?.data;
  return {...json.data, writer_dispatch: validateDispatch(json.writer_dispatch)};
}
export function dispatchMessage(data) {
  if (data?.writer_dispatch) {validateDispatch(data.writer_dispatch);return '已接单，等待执行。请核对执行结果，勿重复提交。';}
  if (data?.cooled && data?.triggered === false) return '刷新冷却中，未创建新任务。';
  return '请求已返回，执行状态未确认，请核对抓取日志。';
}
export function validateDispatchStatus(value, expected) {
  const fields='attempt,business_status,execution_status,job_id,reconciliation_required,schema,state,target';
  const mapping={PREPARED:'NOT_STARTED',CLAIMED:'UNCONFIRMED',COMPLETE:'COMPLETED',HOLD:'UNKNOWN'};
  if(!value || Object.keys(value).sort().join(',')!==fields || value.schema!==1 || !targets.has(value.target) ||
    value.job_id!==expected.job_id || value.target!==expected.target || !/^dispatch:[a-f0-9]{64}$/.test(value.job_id) ||
    !Object.hasOwn(mapping,value.state) || value.execution_status!==mapping[value.state] || value.business_status!=='NOT_OBSERVED' ||
    value.attempt!==(value.state==='PREPARED'?0:1) || value.reconciliation_required!==['CLAIMED','HOLD'].includes(value.state)) throw Error('任务状态确认不匹配，请保持待核对');
  return JSON.parse(JSON.stringify(value));
}
export const targetLabels = {fetchDailyData:'日线',fetchRealtimeData:'实时行情',fetchFundamentalNews:'新闻搜集',extractFundamental:'情报抽取'};
// Only these two producers carry durable completion evidence. The sealed
// protocol rejects every other scope, so a task outside this set can never be
// "reconciled" and keeps the original call-level confirmation.
export const completionTargets = new Set(['fetchFundamentalNews','extractFundamental']);
const reconcileFields='business_status,can_release,can_retry,controls_held,counters,disposition,execution_status,generation_matches,job_id,job_state,reconciliation_required,reported_issue_count,schema,target';
const reconcileStatuses=new Set(['NOT_DISPATCHED','NOT_OBSERVED','IN_FLIGHT','UNKNOWN','LEGACY_COMPLETE_NO_SUMMARY','DURABLE_COMPLETE','UNVERIFIABLE']);
const reconcileJobStates=new Set(['PREPARED','CLAIMED','COMPLETE','HOLD']);
const reconcileBusiness=new Set(['NOT_OBSERVED','REPORTED_OK','REPORTED_PARTIAL','REPORTED_FAILURE','UNCLASSIFIED']);
const dispositionDecisions=new Set(['CLOSED_VERIFIED','CLOSED_ABANDONED']);
const counterName=/^[a-z][a-z0-9_]{0,31}$/;
const malformed=()=>Error('任务核验格式异常，请保持待核对');
export function validateReconciliation(value, expected) {
  if (!value || Object.keys(value).sort().join(',')!==reconcileFields || value.schema!==1 ||
      value.job_id!==expected.job_id || !/^dispatch:[a-f0-9]{64}$/.test(value.job_id) ||
      value.can_release!==false || value.can_retry!==false || value.reconciliation_required!==true ||
      !reconcileStatuses.has(value.execution_status)) throw malformed();
  if (value.execution_status==='UNVERIFIABLE') {
    for (const key of ['target','job_state','business_status','reported_issue_count','counters','generation_matches','controls_held','disposition'])
      if (value[key]!==null) throw malformed();
    return JSON.parse(JSON.stringify(value));
  }
  const durable=value.execution_status==='DURABLE_COMPLETE';
  if (value.target!==expected.target || !reconcileJobStates.has(value.job_state) || !reconcileBusiness.has(value.business_status) ||
      (value.job_state==='PREPARED')!==(value.execution_status==='NOT_DISPATCHED') ||
      (value.business_status!=='NOT_OBSERVED')!==durable ||
      (value.execution_status==='NOT_DISPATCHED' ? value.generation_matches!==null || value.controls_held!==null :
        typeof value.generation_matches!=='boolean' || typeof value.controls_held!=='boolean')) throw malformed();
  if (durable) {if (!Number.isSafeInteger(value.reported_issue_count) || value.reported_issue_count<0) throw malformed();}
  else if (value.reported_issue_count!==null) throw malformed();
  if (!value.counters || typeof value.counters!=='object' || Array.isArray(value.counters) || Object.keys(value.counters).length>16 ||
      Object.entries(value.counters).some(([key,count])=>!counterName.test(key) || !Number.isSafeInteger(count) || count<0) ||
      (!durable && Object.keys(value.counters).length)) throw malformed();
  // A manual disposition is a separate human act, never a business observation.
  if (value.disposition!==null) {
    const d=value.disposition;
    if (!d || typeof d!=='object' || Array.isArray(d) || Object.keys(d).sort().join(',')!=='applied,decided_at,decision' ||
        !dispositionDecisions.has(d.decision) || typeof d.applied!=='boolean' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(String(d.decided_at)) ||
        !Number.isFinite(Date.parse(d.decided_at)) || value.execution_status==='NOT_DISPATCHED') throw malformed();
  }
  return JSON.parse(JSON.stringify(value));
}
export function reconciliationConfirmable(status, value) {
  if (!status || !value || !completionTargets.has(status.target)) return false;
  if (value.job_id!==status.job_id || value.target!==status.target) return false;
  if (value.can_release!==false || value.can_retry!==false || value.reconciliation_required!==true) return false;
  // A recorded, applied human disposition is itself the review; the control may
  // legitimately stay HOLD until the whole scope is drained.
  if (value.disposition && value.disposition.applied===true) return value.generation_matches===true;
  return status.state==='COMPLETE' && value.job_state==='COMPLETE' && value.execution_status==='DURABLE_COMPLETE' &&
    value.generation_matches===true && value.controls_held===false;
}
export function summarizeReview(jobs, statuses, reports) {
  if (!Array.isArray(jobs) || !Array.isArray(statuses) || jobs.length !== statuses.length || !Array.isArray(reports))
    throw Error('核验记录不匹配，请重新核验');
  const guarded=jobs.map((job,index)=>({job,index})).filter(({job})=>completionTargets.has(job.target));
  if (reports.length !== guarded.length) throw Error('核验记录不匹配，请重新核验');
  const notes=new Map(guarded.map(({index},position)=>[index,reports[position]]));
  return {notes,
    confirmed:jobs.every((job,index)=>completionTargets.has(job.target)
      ? reconciliationConfirmable(statuses[index],notes.get(index))
      : statuses[index].state==='COMPLETE'),
    text:jobs.map((job,index)=>notes.has(index)?reconciliationMessage(notes.get(index),job.target):
      dispatchStatusMessage(statuses[index])).join('；')};
}
export function reconciliationMessage(value, target) {
  const label=targetLabels[target||value?.target]||'任务';
  const manual=value?.disposition;
  if (manual) {
    const when=String(manual.decided_at).replace('T',' ').replace(/Z$/,' UTC');
    let text=manual.decision==='CLOSED_VERIFIED'
      ? '已人工核实结案（'+when+'），业务结果非系统观测'
      : '已人工确认未生效结案（'+when+'）';
    if (manual.applied!==true) text='处置记录已存在但未生效（槽未关闭），需重新执行处置';
    if (value.generation_matches===false) text+='；代次已变化，不代表当前代次';
    return label+'：'+text;
  }
  const business={REPORTED_OK:'业务报告完成',REPORTED_PARTIAL:'业务部分完成，部分数据源未覆盖',REPORTED_FAILURE:'业务报告失败',
    UNCLASSIFIED:'业务结果未分类',NOT_OBSERVED:'无持久摘要'};
  let text;
  switch(value?.execution_status) {
    case 'NOT_DISPATCHED': text='尚未开始派发';break;
    case 'NOT_OBSERVED': text='已占用执行许可但无回执，结果不明';break;
    case 'IN_FLIGHT': text='调用执行中，尚无终态';break;
    case 'UNKNOWN': text='执行结果不明';break;
    case 'LEGACY_COMPLETE_NO_SUMMARY': text='旧版完成且无持久摘要，业务结果无法确认';break;
    case 'DURABLE_COMPLETE': text='调用与持久摘要已完成，'+business[value.business_status]+
      (value.reported_issue_count?'，报告'+value.reported_issue_count+'项问题':'');break;
    default: text='暂不可确认，可能仍在收尾或记录不一致';
  }
  if (value?.generation_matches===false) text+='；代次已变化，不代表当前代次';
  if (value?.controls_held===true) text+='；控制仍处暂停(HOLD)，需人工处置';
  return label+'：'+text;
}
export async function readDispatchStatuses(jobs, {fetchImpl=globalThis.fetch, storage=globalThis.localStorage, base=(import.meta.env||{}).VITE_ADMIN_BASE||''}={}) {
  validateDispatch({schema:1,state:'QUEUED',jobs});
  const results=[];
  for(const job of jobs) results.push(validateDispatchStatus(await readExact('/api/admin/dispatch/status',job,{fetchImpl,storage,base},'任务状态暂不可核验'),job));
  return results;
}
export async function readReconciliations(jobs, {fetchImpl=globalThis.fetch, storage=globalThis.localStorage, base=(import.meta.env||{}).VITE_ADMIN_BASE||''}={}) {
  validateDispatch({schema:1,state:'QUEUED',jobs});
  const results=[];
  for(const job of jobs) results.push(validateReconciliation(await readExact('/api/admin/dispatch/reconcile',job,{fetchImpl,storage,base},'任务核验暂不可用'),job));
  return results;
}
async function readExact(path, job, {fetchImpl,storage,base}, fallback) {
  const token=storage.getItem('admin_token');if(!token) throw Error('请先登录后核验任务状态');
  // The target comes from build configuration, never the stored operation URL.
  const controller=typeof AbortController!=='undefined'?new AbortController():null;
  const timeout=controller?setTimeout(()=>controller.abort(),20000):null;
  try {
    const response=await fetchImpl(base+path+'?job_id='+encodeURIComponent(job.job_id),
      {method:'GET',headers:{'X-Admin-Token':token},cache:'no-store',...(controller?{signal:controller.signal}:{})});
    const json=await response.json();if(!response.ok || json?.code!==0) throw Error(json?.message||fallback);
    return json.data;
  } finally {if(timeout)clearTimeout(timeout);}
}
export function dispatchStatusMessage(status) {
  const states={PREPARED:'尚未开始',CLAIMED:'执行结果未确认',COMPLETE:'调用已完成，业务结果仍需核对日志',HOLD:'结果不明，需要核验'};
  return targetLabels[status.target]+'：'+states[status.state];
}
