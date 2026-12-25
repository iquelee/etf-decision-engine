'use strict';

const { dailySha, replayRecordId } = require('./core-daily-input');

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const technicalFields = ['trend_stage_state', 'shock_state', 'slow_break_history'];
const fields = [
  'suggested_core', 'suggested_trade',
  'core_ratio_grade', 'pending_grade', 'pending_since', 'core_ratio_changed_at',
  'trade_ratio_grade', 'trade_pending_grade', 'trade_pending_since', 'trade_changed_at',
  ...technicalFields
];

function extractPositionState(position) {
  return Object.fromEntries(fields.map(field => [field, position[field] ?? null]));
}

async function readPublishedPositionState(store, pointer) {
  if (!pointer) return new Map();
  if (typeof pointer.run_id !== 'string' || !pointer.run_id || !Number.isSafeInteger(pointer.revision)) {
    throw new Error('ACTIVE_POSITION_STATE_POINTER_INVALID');
  }
  const active = await store.getManifest(pointer.run_id);
  if (active?.run_id !== pointer.run_id || active.status !== 'COMPLETE' || active.validation_passed !== true) {
    throw new Error('ACTIVE_POSITION_STATE_MANIFEST_INVALID');
  }
  // Some older releases have no run-scoped replay. Seed their strategy fields
  // from the existing position row for the first versioned publication.
  if (active.core_replay_ref == null && active.core_replay_sha256 == null) return new Map();
  if (active.core_replay_ref !== replayRecordId(pointer.run_id) || !/^[a-f0-9]{64}$/.test(active.core_replay_sha256)) {
    throw new Error('ACTIVE_POSITION_STATE_REPLAY_INVALID');
  }
  const replay = await store.getManifest(active.core_replay_ref);
  if (replay?.run_id !== active.core_replay_ref || replay.kind !== 'core_replay' ||
      replay.parent_run_id !== pointer.run_id || replay.core_replay_sha256 !== active.core_replay_sha256 ||
      typeof replay.core_replay_json !== 'string' || dailySha(replay.core_replay_json) !== active.core_replay_sha256) {
    throw new Error('ACTIVE_POSITION_STATE_REPLAY_INVALID');
  }
  const payload = JSON.parse(replay.core_replay_json);
  if (!hasOwn(payload, 'engine_position_state')) {
    // The old replay already captured next-run technical state on the active
    // decision's registered_position. Keep the ratio history from the account
    // row until the first versioned publication captures all strategy fields.
    const previous = new Map();
    for (const code of active.expected_codes || []) {
      const position = payload.decisions?.[code]?.registered_position;
      if (position) {
        const captured = technicalFields.filter(field => hasOwn(position, field));
        previous.set(code, Object.fromEntries(captured.map(field => [field, position[field]])));
      }
    }
    return previous;
  }
  const state = payload.engine_position_state;
  const codes = active.expected_codes;
  if (state?.version !== 1 || !Array.isArray(state.rows) || !Array.isArray(codes) ||
      state.rows.length !== codes.length || codes.length === 0) {
    throw new Error('ACTIVE_POSITION_STATE_INCOMPLETE');
  }
  const byCode = new Map();
  for (const entry of state.rows) {
    if (!entry || !codes.includes(entry.code) || byCode.has(entry.code) ||
        !entry.state || Object.keys(entry.state).length !== fields.length ||
        !fields.every(field => hasOwn(entry.state, field))) {
      throw new Error('ACTIVE_POSITION_STATE_INCOMPLETE');
    }
    byCode.set(entry.code, entry.state);
  }
  return byCode;
}

module.exports = { extractPositionState, readPublishedPositionState };
