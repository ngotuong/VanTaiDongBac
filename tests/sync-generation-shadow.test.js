const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function harness(enabled = true) {
  const rows = [];
  const context = vm.createContext({ console });
  new vm.Script(read('SyncGenerationShadowService.gs'), { filename: 'SyncGenerationShadowService.gs#test' }).runInContext(context);
  const serviceContext = {
    isEnabled: () => enabled,
    repository: { enqueue: (row) => rows.push(row) },
    nowISOString: () => '2026-11-06T05:00:00.000Z',
    sha256: (value) => crypto.createHash('sha256').update(value).digest('hex')
  };
  return { service: context.SyncGenerationShadowService, serviceContext, rows };
}

function input() {
  return {
    generationId: 'signal-31-oct', legacyQueueGenerationId: 'signal-31-oct',
    workbookYear: '2026', module: 'transport', queueName: 'transport',
    sourceType: 'sheet:NL_Dau:EDIT', sheetNames: ['NL_Dau', 'NL_Dau'],
    gridIds: [731, 731], rowRanges: ['731:25:1', '731:25:1'], months: ['2026-10', '2026-10'], startRow: 25, numRows: 1,
    structural: false, fullRefresh: false,
    sourceCommittedAt: '2026-11-06T04:59:00.000Z', lastSignalAt: '2026-11-06T04:59:00.000Z',
    notBefore: '2026-11-06T04:59:15.000Z', sourceDataVersion: 'report-v42',
    semanticBuildStamp: 'candidate-d2', eventValue: 'must-never-be-persisted'
  };
}

test('generation shadow is disabled by default boundary and performs no persistence', () => {
  const h = harness(false);
  const result = h.service.record(input(), h.serviceContext);
  assert.equal(result.enabled, false);
  assert.equal(result.recorded, false);
  assert.deepEqual(h.rows, []);
});

test('generation shadow emits deterministic normalized metadata only', () => {
  const h = harness(true);
  const first = h.service.record(input(), h.serviceContext);
  const second = h.service.record({ ...input(), eventValue: 'different-sensitive-value' }, h.serviceContext);
  assert.equal(first.recorded, true);
  assert.equal(second.eventKey, first.eventKey);
  assert.equal(h.rows.length, 2);
  assert.deepEqual(h.rows[0].scope_sheet_names, ['NL_Dau']);
  assert.deepEqual(h.rows[0].scope_grid_ids, [731]);
  assert.deepEqual(h.rows[0].scope_row_ranges, ['731:25:1']);
  assert.deepEqual(h.rows[0].scope_months, ['2026-10']);
  assert.equal(h.rows[0].scope_start_row, 25);
  assert.equal(h.rows[0].source_data_version, 'report-v42');
  assert.equal(h.rows[0].legacy_queue_generation_id, 'signal-31-oct');
  assert.doesNotMatch(JSON.stringify(h.rows[0]), /must-never|different-sensitive/);
  assert.deepEqual(h.rows[1], h.rows[0]);
});

test('generation shadow rejects invalid routing metadata before repository write', () => {
  const h = harness(true);
  assert.throws(() => h.service.record({ ...input(), workbookYear: '26' }, h.serviceContext), /year/);
  assert.throws(() => h.service.record({ ...input(), module: 'system' }, h.serviceContext), /module/);
  assert.equal(h.rows.length, 0);
});

test('D5B admission records only narrow Transport row scopes supported by the worker', () => {
  const h = harness(true);
  assert.equal(h.service.record({ ...input(), module: 'fund' }, h.serviceContext).reason, 'unsupported_module');
  assert.equal(h.service.record({ ...input(), structural: true }, h.serviceContext).reason, 'unsupported_full_or_structural');
  assert.equal(h.service.record({ ...input(), sourceType: 'fund-sheet-downstream:NHAP_THUCHI:EDIT' }, h.serviceContext).reason, 'unsupported_source_type');
  assert.equal(h.service.record({ ...input(), sourceType: 'sheet:DM_DuAn:EDIT', sheetNames: ['DM_DuAn'] }, h.serviceContext).reason, 'unsupported_sheet_scope');
  assert.equal(h.service.record({ ...input(), rowRanges: [], gridIds: [] }, h.serviceContext).reason, 'unsupported_scope');
  const webapp = h.service.record({ ...input(), generationId: 'web-job-1', legacyQueueGenerationId: 'web-job-1',
    queueName: 'webapp-write', sourceType: 'webapp:submitRows:NL_VanChuyen', sheetNames: ['NL_VanChuyen'] }, h.serviceContext);
  assert.equal(webapp.recorded, true);
  assert.equal(h.rows.length, 1);
});

test('generation repository uses only the idempotent enqueue RPC', () => {
  const calls = [];
  const context = vm.createContext({ SupabaseHttpClient: { callRpc: (name, payload) => calls.push({ name, payload }) } });
  new vm.Script(read('SupabaseSyncGenerationRepository.gs'), { filename: 'SupabaseSyncGenerationRepository.gs#test' }).runInContext(context);
  const producer = harness(true);
  const row = producer.service.record(input(), producer.serviceContext).row;
  context.SupabaseSyncGenerationRepository.enqueue(row);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'enqueue_sync_generation');
  assert.equal(calls[0].payload.p_event_key, row.event_key);
  assert.equal(calls[0].payload.p_source_data_version, 'report-v42');
  assert.equal(calls[0].payload.p_scope_grid_ids[0], 731);
  assert.equal(calls[0].payload.p_scope_row_ranges[0], '731:25:1');
});

test('generation repository maps the D3 dispatch lifecycle to lease-owned RPCs', () => {
  const calls = [];
  const context = vm.createContext({ SupabaseHttpClient: { callRpc: (name, payload) => {
    calls.push({ name, payload });
    return [{ event_key: payload.p_event_key || 'sg', status: 'ok' }];
  } } });
  new vm.Script(read('SupabaseSyncGenerationRepository.gs'), { filename: 'SupabaseSyncGenerationRepository.gs#d3-test' }).runInContext(context);
  const repository = context.SupabaseSyncGenerationRepository;
  repository.requestDispatch('sg', 'candidate-d3');
  repository.claimOne('sg', 'worker', 120, 180);
  repository.completeShadow({
    eventKey: 'sg', leaseToken: 'lease', shadowResult: 'matched', shadowMatch: true,
    shadowMonth: '10/2026', shadowSourceHash: 'a'.repeat(64)
  });
  repository.retryShadow({ eventKey: 'sg', leaseToken: 'lease-2', errorClass: 'not_ready', nextAttemptAt: '2026-11-08T01:00:30.000Z' });
  assert.deepEqual(calls.map((call) => call.name), [
    'request_sync_generation_dispatch', 'claim_sync_generation',
    'complete_sync_generation_shadow', 'retry_sync_generation_shadow'
  ]);
  assert.equal(calls[2].payload.p_shadow_match, true);
  assert.equal(calls[2].payload.p_shadow_source_hash, 'a'.repeat(64));
  assert.equal(calls[3].payload.p_error_class, 'not_ready');
});

test('generation repository quarantines only through the forward-only RPC', () => {
  const calls = [];
  const context = vm.createContext({ SupabaseHttpClient: { callRpc: (name, payload) => { calls.push({ name, payload }); return []; } }, SupabaseBundleRepository: { readRows: () => [] } });
  new vm.Script(read('SupabaseSyncGenerationRepository.gs'), { filename: 'SupabaseSyncGenerationRepository.gs#quarantine-test' }).runInContext(context);
  context.SupabaseSyncGenerationRepository.quarantine(['sg-a', 'sg-b'], 'D5A orphan contract mismatch', 'd5a-fund-orphans');
  assert.equal(calls[0].name, 'quarantine_sync_generations');
  assert.deepEqual(Array.from(calls[0].payload.p_event_keys), ['sg-a', 'sg-b']);
  assert.equal(calls[0].payload.p_batch_key, 'd5a-fund-orphans');
});

test('Supabase service mirrors only an accepted legacy queue and never adds a publisher', () => {
  const source = read('SupabaseService.gs');
  const enqueueStart = source.indexOf('  function enqueueRefreshWithFallback_');
  const enqueueEnd = source.indexOf('\n  function getPendingTransportReportRefresh', enqueueStart);
  const enqueueBlock = source.slice(enqueueStart, enqueueEnd);
  assert.ok(enqueueStart >= 0 && enqueueEnd > enqueueStart);
  assert.ok(enqueueBlock.indexOf('ManualReportRefreshQueueService.enqueue') < enqueueBlock.indexOf('recordSyncGenerationShadow_'));
  assert.match(enqueueBlock, /recordSyncGenerationShadow_\(options \|\| \{\}, queued, queueName, onPublished\)/);
  const producerSource = read('SyncGenerationShadowService.gs').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(producerSource, /e\.value|dashboard_published_at|report_published_at|\.publish\s*\(/i);
});

test('Sheet trigger producer persists shadow metadata without running the foreground worker inline', () => {
  const source = read('SupabaseService.gs');
  const producerStart = source.indexOf('  function recordProducerGenerationShadow_');
  const producerEnd = source.indexOf('\n  function dispatchSyncGenerationShadow_', producerStart);
  const producerBlock = source.slice(producerStart, producerEnd);
  const queueStart = source.indexOf('  function recordSyncGenerationShadow_');
  const queueEnd = source.indexOf('\n  function recordProducerGenerationShadow_', queueStart);
  const queueBlock = source.slice(queueStart, queueEnd);
  assert.ok(producerStart >= 0 && producerEnd > producerStart);
  assert.doesNotMatch(producerBlock, /dispatchSyncGenerationShadow_\(/);
  assert.match(queueBlock, /dispatchSyncGenerationShadow_\(recorded\)/);
});

test('installable trigger dual-writes the same generation metadata without blocking its durable signal', () => {
  const context = vm.createContext({});
  new vm.Script(read('SheetChangeSignalService.gs'), { filename: 'SheetChangeSignalService.gs#producer-test' }).runInContext(context);
  const values = new Map(); const mirrored = [];
  values.set('SUPABASE_SHEET_TRIGGER_BINDINGS_V1', JSON.stringify({
    trigger: { handler: 'handleTransportSheetEdit', spreadsheetId: 'transport' }
  }));
  const serviceContext = {
    year: '2026', getProperty: (key) => values.get(key), setProperty: (key, value) => values.set(key, value),
    nowMillis: () => 1773035940000, createUuid: () => 'producer-generation-1',
    recordGeneration: (signal) => mirrored.push(JSON.parse(JSON.stringify(signal)))
  };
  const event = { triggerUid: 'trigger', range: {
    getGridId: () => 731, getRow: () => 25, getNumRows: () => 1,
    getSheet: () => { throw new Error('producer must not read a Sheet'); }
  } };
  const result = context.SheetChangeSignalService.record(event, 'transport', 'handleTransportSheetEdit', 'transport', serviceContext);
  assert.equal(result.generationId, 'producer-generation-1');
  assert.equal(mirrored.length, 1);
  assert.equal(mirrored[0].token, 'producer-generation-1');
  assert.deepEqual(JSON.parse(JSON.stringify(mirrored[0].scopes)), [{ gridId: 731, startRow: 25, numRows: 1 }]);
  serviceContext.recordGeneration = () => { throw new Error('shadow unavailable'); };
  serviceContext.createUuid = () => 'producer-generation-2';
  assert.equal(context.SheetChangeSignalService.record(event, 'transport', 'handleTransportSheetEdit', 'transport', serviceContext).queued, true);
  assert.match(values.get('SUPABASE_SHEET_SIGNAL_TRANSPORT_2026'), /producer-generation-2/);
});
