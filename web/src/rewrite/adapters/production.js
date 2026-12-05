export function adaptProduction(dashboard) {
  const authority = dashboard?.authority;
  if (authority?.available !== true || !authority.active_run_id || authority.latest_fallback_used !== false) return null;

  const identity = dashboard.version_identity;
  const finalityLabels = { COMPLETE: '已发布', PARTIAL: '部分完成', FAILED: '未完成' };
  return {
    runId: authority.active_run_id,
    tradeDate: authority.expected_trade_date,
    revision: authority.active_revision,
    finalityText: finalityLabels[authority.finality_status] || '待核实',
    release: identity?.release_version,
    strategy: identity?.strategy_revision ?? identity?.strategy_version,
    calendarHealth: dashboard.calendar_health || null
  };
}
