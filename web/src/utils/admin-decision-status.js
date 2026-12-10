export function adminDecisionStatus(recomputed, publication) {
  const result = recomputed?.result;
  if (recomputed?.outcome === 'FAILED') return '联动重算未执行';
  if (result?.blocked_reason) return '联动重算被发布门禁拦截';
  if (result?.ok === false) return '联动重算失败';
  const run = result?.v365;
  const status = run?.authoritative_publish_status;
  if (status === 'PROMOTION_FAILED') return '联动重算的发布失败';
  if (status === 'NOT_PROMOTED') return '联动重算尚未发布';
  const history = run?.run_history;
  if (result?.ok === true && status === 'PROMOTED' && history?.promoted === true
    && history.run_id && history.run_id === publication?.run_id && history.revision === publication?.revision) {
    return `联动重算已成为正式批次（${publication.trade_date}，修订 ${publication.revision}）`;
  }
  return '联动重算的正式发布待核对';
}
