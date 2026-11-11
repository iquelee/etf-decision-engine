import {ref, shallowRef, onMounted, onUnmounted} from 'vue';
import {adminOperations, reviewDestination} from '../utils/admin-operations.js';
import {readDispatchStatuses, readReconciliations, dispatchStatusMessage, summarizeReview,
  completionTargets} from '../utils/core-dispatch.js';
export function useAdminOperationNotice() {
  const state = shallowRef(adminOperations.state()), reviewed = ref(false), feedback = ref(''), queueVerified = ref(false);let unsubscribe, reviewGeneration=0;
  const update = () => {
    const next = adminOperations.state();if (next.record?.id !== state.value.record?.id || (next.record?.state === 'QUEUED' &&
      (state.value.record?.state !== 'QUEUED' || next.record.review_requested !== state.value.record?.review_requested ||
        JSON.stringify(next.record.dispatch)!==JSON.stringify(state.value.record?.dispatch)))) {reviewed.value = false;queueVerified.value = false;}
    state.value = next;
  };
  onMounted(() => {unsubscribe = adminOperations.subscribe(update);update();});
  onUnmounted(() => unsubscribe?.());
  async function review() {
    const generation=++reviewGeneration;
    try {
      if(state.value.record.state==='QUEUED') {
        reviewed.value=false;queueVerified.value=false;
        const id=state.value.record.id, receipt=JSON.stringify(state.value.record.dispatch), jobs=state.value.record.dispatch.jobs;
        const statuses=await readDispatchStatuses(jobs);
        // Only completion-enabled targets carry durable evidence; the rest keep
        // the call-level confirmation and are never asked for a reconciliation.
        const guarded=jobs.map((job,index)=>({job,index})).filter(({job})=>completionTargets.has(job.target));
        let reports=[];
        try {if(guarded.length) reports=await readReconciliations(guarded.map(({job})=>job));}
        catch(error) {
          if(generation!==reviewGeneration) return;
          feedback.value=statuses.map(dispatchStatusMessage).join('；')+'；'+error.message+'（任务核验未完成，请保持待核对）';
          return;
        }
        if(generation!==reviewGeneration) return;
        if(state.value.record?.id!==id || JSON.stringify(state.value.record.dispatch)!==receipt) throw Error('操作记录已变化，请重新核验');
        const outcome=summarizeReview(jobs,statuses,reports);
        feedback.value=outcome.text;
        if(statuses.every(s=>s.state==='COMPLETE') && outcome.confirmed) {await adminOperations.requestReview(id);
          if(generation!==reviewGeneration) return;
          if(state.value.record?.id!==id || JSON.stringify(state.value.record.dispatch)!==receipt) throw Error('操作记录已变化，请重新核验');queueVerified.value=true;}
        return;
      }
      const target = reviewDestination(state.value.record.endpoint, window.location.href);
      await adminOperations.requestReview(state.value.record.id);
      if (target === window.location.href) window.location.reload();else window.location.assign(target);
    }
    catch (error) {if(generation===reviewGeneration) feedback.value = error.message;}
  }
  async function acknowledge() {
    try {if(state.value.record.state==='QUEUED' && !queueVerified.value) throw Error('任务尚未确认调用完成，请保持待核对');
      await adminOperations.acknowledge(state.value.record.id, reviewed.value);feedback.value = '';}
    catch (error) {feedback.value = error.message;}
  }
  return {state, reviewed, feedback, queueVerified, review, acknowledge};
}
