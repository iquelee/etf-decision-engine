'use strict';
// New exact application; never edits/resets the original stopped application.
const assert = require('assert'), crypto = require('crypto');
const originalSha = '2e354d8b1f07eaf942c80cf272562899ffefc669c46b8dddd4c4423e94517b73';
const zipSha = '6ae6099096a6d35760b31a88c6044dbf8d0a820a45200340f79dde4bbc43f5cb';
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function make({originalText, stopped, stoppedSha256, controllerSource, bridgeSha256, reapplicationSha256, ttyReport, freshPreflightSha256}) {
  assert(crypto.createHash('sha256').update(originalText).digest('hex') === originalSha);
  const original = JSON.parse(originalText);
  assert(original.artifact.zip_sha256 === zipSha && original.approval_granted === false);
  assert(stopped.status === 'STOPPED_BEFORE_FIRST_CLOUD_MUTATION' && stopped.application_sha256 === originalSha);
  assert(stopped.cos_put_submissions === 0 && stopped.functions_created === 0 && stopped.timers_created === 0 && stopped.cloud_mutations === 0);
  assert(stopped.old_state_resumable === false && stopped.upload_url_lookups === 1);
  assert(/^[a-f0-9]{40}$/.test(controllerSource));
  assert.notStrictEqual(controllerSource, original.source_commit, 'new controller requires a separate source-bound application');
  assert([stoppedSha256, bridgeSha256, reapplicationSha256, freshPreflightSha256].every(hex));
  assert(ttyReport.completed === true && ttyReport.sentinel_echoed === false && ttyReport.transport === 'ACTUAL_EXEC_COMMAND_TTY');
  assert.strictEqual(ttyReport.bridge_sha256, bridgeSha256);
  return {...original, status: 'SEALED_REAPPLICATION_NOT_AUTHORIZED',
    execution_controller_source: controllerSource,
    execution_bridge: {path: 'probes/v3-core-budget/tool-bridge.js', sha256: bridgeSha256,
      require_tty_before_intent: true, windows_input_terminator: 'CR_OR_LF', capabilities: 'RAM_ONLY_NO_ECHO',
      public_request_transport: 'EXCLUSIVE_OUTBOX_FILE', reapplication_contract_sha256: reapplicationSha256},
    supersedes_for_execution_only: {application_sha256: originalSha, stopped_receipt_sha256: stoppedSha256,
      original_ledger_resumable: false, original_cloud_mutations: 0, old_upload_url: 'DISCARDED_UNUSED_NOT_REUSED'},
    new_permission: 'one fresh upload-URL lookup and the ORIGINAL never-submitted eight mutations, on a NEW ledger; original stopped ledger preserved',
    tty_qualification: ttyReport, fresh_preflight_sha256: freshPreflightSha256,
    approval_granted: false, cloud_mutations: 0, cloud_invocations: 0, production_recovery_authorized: false};
}
module.exports = {make, originalSha, zipSha};
