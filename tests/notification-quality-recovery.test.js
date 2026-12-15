const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const test = require('node:test');
const root = path.resolve(__dirname, '..');

// The optional source directory lets the same behavioral assertions run against
// the saved, unmodified services as a negative control. It never calls a network.
function load(file) {
  const filename = path.join(root, file);
  const sourceRoot = process.env.VTDB_NOTIFICATION_SOURCE_ROOT || root;
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = Module._nodeModulePaths(path.dirname(filename));
  compiled._compile(fs.readFileSync(path.join(sourceRoot, file), 'utf8'), filename);
  return compiled.exports;
}
const { createNotificationCenterService } = load('server/services/notification-center-service.js');
const { createNotificationDispatchService } = load('server/services/notification-dispatch-service.js');
const date = '2026-12-11';
const httpError = (status, message) => Object.assign(new Error(message), { status });

function harness() {
  const states = new Map([['notification-dispatch-baseline-v1', { rule_key: 'notification-dispatch-baseline-v1' }]]);
  const pushed = [], failedEndpoints = new Set();
  const h = { time: new Date('2026-12-12T05:00:00.000Z'), states, pushed, failedEndpoints,
    snapshot: {
      trip: { payload: { items: [{ id: 'trip-one', severity: 'success', date, message: 'Synthetic trip' }] } },
      operations: { payload: { items: [{ id: 'ops-one', notificationKey: 'operations-integrity', severity: 'warning', date, message: 'Synthetic operation' }] } },
      dailySummary: { payload: { ok: true, available: false, date, qualityReason: 'XL_VanChuyen dòng 1824 thiếu số liệu.', offendingRow: 1824 } },
      syncStatuses: [], writeJobs: []
    }
  };
  const deliveryRepository = {
    async list(_config, keys) { return keys.filter(k => states.has(k)).map(k => states.get(k)); },
    async listByPrefix(_config, prefix) { return [...states.values()].filter(row => row.rule_key.startsWith(prefix)); },
    async upsert(_config, rows) { for (const row of rows) states.set(row.rule_key, row); }
  };
  h.center = createNotificationCenterService({ repository: { async find() { return h.snapshot; } }, deliveryRepository,
    workbookContextService: { resolve: () => ({ year: '2026' }) }, httpError, now: () => h.time });
  h.dispatch = createNotificationDispatchService({ centerService: h.center, deliveryRepository,
    preferenceRepository: { async listByUserIds() { return []; } },
    appUserRepository: { async list() { return [{ user_id: 'qa-admin', active: true, role: 'admin' }]; } },
    subscriptionRepository: { async listByUserIds() { return ['a', 'b'].map(id => ({ id, endpoint: `https://fcm.googleapis.com/${id}`, p256dh: 'fixture', auth_secret: 'fixture' })); }, async removeById() {} },
    webPush: { setVapidDetails() {}, async sendNotification(subscription, text) {
      if (failedEndpoints.has(subscription.endpoint)) throw Error('synthetic delivery outage');
      pushed.push({ endpoint: subscription.endpoint, payload: JSON.parse(text) });
    } }, httpError, now: () => h.time });
  h.config = { supabaseUrl: 'https://fixture.invalid', serviceRoleKey: 'fixture', vapidPublicKey: 'fixture', vapidPrivateKey: 'fixture', vapidSubject: 'mailto:qa@example.invalid' };
  h.recover = () => { h.snapshot.dailySummary.payload = { available: true, date, trips: 7, volume: 175, revenue: 21000000, vehicleCount: 2, projectCount: 1, fuelAvailable: false, salaryAvailable: false }; };
  return h;
}

test('unavailable producer payload stays unavailable without fabricated financial zeroes; quality warning is stable and resolves', async () => {
  const h = harness();
  const first = await h.center.list(h.config);
  assert.equal(first.dailySummary.available, false);
  for (const key of ['trips', 'volume', 'revenue', 'fundExpense', 'grossProfit']) assert.equal(key in first.dailySummary, false, key);
  assert.equal(first.dailySummary.offendingRow, 1824);
  assert.match(first.dailySummary.qualityReason, /1824/);
  const warning = first.items.find(item => item.type === 'data-quality');
  assert.ok(warning);
  assert.match(warning.message, /dòng 1824/);
  h.snapshot.dailySummary.synced_at = '2026-12-12T05:01:00.000Z';
  assert.equal((await h.center.list(h.config)).items.find(item => item.type === 'data-quality').id, warning.id);
  assert.equal(first.items.some(item => item.id === 'trip-one'), true);
  assert.equal(first.items.some(item => item.id === 'ops-one'), true);
  h.recover();
  const recovered = await h.center.list(h.config);
  assert.equal(recovered.dailySummary.revenue, 21000000);
  assert.equal(recovered.items.some(item => item.type === 'data-quality'), false);
});

test('quality gap cannot consume the digest ledger; independent alerts send once and valid recovery sends the actual digest once', async () => {
  const h = harness();
  const first = await h.dispatch.run(h.config);
  assert.equal(first.digest.skipped, true);
  assert.equal(h.states.has(`notification-digest:${date}`), false);
  const pushes = h.pushed.length;
  assert.equal(pushes, 6, 'trip, operations and quality warning each reach two synthetic devices');
  assert.equal(h.pushed.some(item => item.payload.body.includes('Doanh thu: 0')), false);
  assert.equal((await h.dispatch.run(h.config)).immediate.newItemCount, 0);
  assert.equal(h.pushed.length, pushes);
  h.recover();
  const recovered = await h.dispatch.run(h.config);
  assert.equal(recovered.digest.sent, 2);
  const digests = h.pushed.filter(item => item.payload.tag === `vtdb-digest-${date}`);
  assert.equal(digests.length, 2);
  assert.match(digests[0].payload.body, /Số chuyến: 7\nSố xe: 2\nDoanh thu: 21.000.000 đ/);
  assert.equal(digests[0].payload.preserveBadge, true);
  assert.equal((await h.dispatch.run(h.config)).digest.skipped, true);
  assert.equal(h.pushed.length, pushes + 2);
  assert.equal([...h.states.values()].filter(row => row.rule_key.startsWith('notification-event:') && row.last_result === 'resolved').length, 3, 'quality event and both device states resolve');
});

test('dispatcher independently rejects unavailable summaries even if they contain numeric zeroes', async () => {
  const h = harness();
  h.recover();
  h.snapshot.dailySummary.payload.available = false;
  h.center.list = async () => ({ items: [], dailySummary: h.snapshot.dailySummary.payload });
  const first = await h.dispatch.run(h.config);
  assert.equal(first.digest.skipped, true);
  assert.equal(h.states.has(`notification-digest:${date}`), false);
});

test('partial delivery retry after quality recovery skips the device already sent and recurrence rearms only after recovery', async () => {
  const h = harness();
  await h.dispatch.run(h.config);
  const warningId = (await h.center.list(h.config)).items.find(item => item.type === 'data-quality').id;
  h.recover();
  h.failedEndpoints.add('https://fcm.googleapis.com/b');
  assert.equal((await h.dispatch.run(h.config)).digest.failed, 1);
  h.failedEndpoints.clear();
  const retry = await h.dispatch.run(h.config);
  assert.equal(retry.digest.sent, 1);
  assert.equal(h.pushed.filter(item => item.payload.tag === `vtdb-digest-${date}`).length, 2);
  h.snapshot.dailySummary.payload = { available: false, date, offendingRow: 1825 };
  h.time = new Date('2026-12-12T05:02:00.000Z');
  const recurrence = await h.dispatch.run(h.config);
  assert.equal(recurrence.immediate.newItemCount, 1);
  assert.equal(h.states.get(`notification-event:${warningId}`).last_result, 'sent');
  assert.equal((await h.dispatch.run(h.config)).immediate.newItemCount, 0);
});

test('data-quality warning respects existing RBAC and a stale previous-date marker cannot raise a wrong-period warning', async () => {
  const h = harness(); const responses = [];
  // Public response deliberately omits the internal dailySummary for all roles.
  const service = createNotificationCenterService({ repository: { async find() { return h.snapshot; } },
    workbookContextService: { resolve: () => ({ year: '2026' }) }, httpError,
    send: (_res, _status, result) => responses.push(result), now: () => h.time });
  for (const role of ['admin', 'operator', 'shareholder']) await service.handle('getNotifications', { method: 'GET' }, {}, h.config, { role });
  assert.equal(responses[0].items.some(item => item.type === 'data-quality'), true);
  assert.equal(responses[1].items.some(item => item.type === 'data-quality'), false);
  assert.equal(responses[2].items.some(item => item.type === 'data-quality'), false);
  assert.equal(responses.every(result => !('dailySummary' in result)), true);
  h.snapshot.dailySummary.payload.date = '2026-12-10';
  assert.equal((await h.center.list(h.config)).items.some(item => item.type === 'data-quality'), false);
});

test('actual summary service releases a historical failed cursor while storage failures still retry without consuming that cursor', () => {
  for (const cacheOutage of [false, true]) {
    const headers = ['Ngày', 'Biển số', 'Dự án', 'Số chuyến', 'Khối lượng', 'Doanh thu'];
    const properties = { CURSOR: JSON.stringify({ index: 2, failureIndex: 2 }), FAILURES: '173' };
    const sandbox = { APP_CONFIG: { spreadsheetId: 'synthetic' }, SpreadsheetApp: { flush() {}, openById: () => ({ getSheetByName: () => ({ getLastRow: () => 3, getLastColumn: () => headers.length, getRange: row => row === 1 ? { getDisplayValues: () => [headers] } : { getValues: () => [['11/12/2026', 'QA-01', 'QA', 7, 175, 21000000], ['11/12/2026', '', 'QA', '', '', 0]] } }) }) } };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'DailyBusinessSummaryService.gs'), 'utf8') + '\n' + fs.readFileSync(path.join(root, 'NotificationPipelineService.gs'), 'utf8'), sandbox);
    let dispatched = 0, cached;
    const now = new Date('2026-12-12T05:00:00Z');
    const ctx = { year: '2026', nowDate: () => now, nowISOString: () => now.toISOString(), formatDate: d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d), upsertRows(_table, rows) { if (cacheOutage) throw Error('synthetic cache outage'); cached = rows[0].payload; }, writeSyncStatus() {} };
    const result = sandbox.NotificationPipelineService.run({ cursorKey: 'CURSOR', nextAtKey: 'NEXT', failureCountKey: 'FAILURES', nowMillis: 1000000, now: () => 1000000, nowISOString: now.toISOString(), deadlineMillis: 1100000, intervalMs: 300000, retryMs: 60000, failureThreshold: 3,
      getProperty: key => properties[key], setProperty: (key, value) => { properties[key] = value; }, deleteProperty: key => { delete properties[key]; },
      runStep(results, errors, name, fn) { try { results.push({ name, result: fn() }); } catch (e) { errors.push({ name, error: e.message }); } },
      syncDailyBusinessSummary: () => sandbox.DailyBusinessSummaryService.sync(ctx),
      dispatchNotifications: () => { dispatched++; return { ok: true }; }, writeStatus() {}, log() {} });
    if (cacheOutage) { assert.equal(result.ok, false); assert.equal(JSON.parse(properties.CURSOR).index, 2); assert.equal(dispatched, 0); }
    else { assert.equal(result.ok, true); assert.equal(properties.CURSOR, undefined); assert.equal(properties.FAILURES, undefined); assert.equal(dispatched, 1); assert.equal(cached.available, false); }
  }
});
