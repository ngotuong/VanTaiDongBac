import assert from 'node:assert/strict';

// Runs only in the network-isolated PostgreSQL created by test-r8-sql.mjs.
export async function runPublicationChecks({ sql, spawn, name }) {
  const literal = value => `'${String(value).replaceAll("'", "''")}'`;
  let sequence = 0;
  const begin = (sheet, version) => sql(`set role service_role; select read_token from begin_report_publication(${literal(sheet)},${literal(version)});`).trim();
  const claim = () => {
    const id = `sg_ordering_test_${++sequence}`;
    const generation = `generation-order-${sequence}`;
    sql(`set role service_role; select enqueue_sync_generation('${id}','${generation}','2026','transport','transport','sheet:NL_TaiXe:EDIT',array['NL_TaiXe'],array[731]::bigint[],array['731:25:1'],array['2026-12'],25,1,false,false,now(),now(),now(),'','${generation}','ordering-test'); select request_sync_generation_dispatch('${id}','ordering-test'); select * from claim_sync_generation('${id}','ordering-worker',120,180);`);
    return { id, generation, lease: sql(`select lease_token from sync_generations where event_key='${id}';`).trim() };
  };
  const call = (item, sheet, version, token, label, month = '12/2026') => `set role service_role; select row_to_json(p) from publish_sync_generation_pair(
    '${item.id}','${item.lease}','2026',${literal(sheet)},${literal(month)},'${item.generation}',${literal(version)},'v13',clock_timestamp(),
    array['BC_TongQuan'],${literal(JSON.stringify({ report: label }))}::jsonb,repeat('a',64),
    array['BC_TongQuan'],${literal(JSON.stringify({ dashboard: label }))}::jsonb,repeat('b',64),'ordering-test','production',${token ? literal(token) : 'null'}::uuid) p;`;
  const publish = (...args) => JSON.parse(sql(call(...args)).trim());
  const bundles = sheet => JSON.parse(sql(`select coalesce(json_agg(b order by report_month),'[]') from report_bundles b where spreadsheet_id=${literal(sheet)};`).trim());
  const invalidations = sheet => Number(sql(`select count(*) from publication_invalidations where spreadsheet_id=${literal(sheet)};`).trim());
  const legacy = (sheet, month, version, token, payload) => `set role service_role; insert into report_bundles(spreadsheet_id,report_month,source_sheet_names,payload,cache_version,source_data_version,details_hash,synced_at,publication_read_token)
    values (${literal(sheet)},${literal(month)},array['BC_TongQuan'],${literal(JSON.stringify(payload))}::jsonb,'v13',${literal(version)},repeat('c',64),clock_timestamp(),${token ? literal(token) : 'null'}::uuid)
    on conflict(spreadsheet_id,report_month) do update set payload=excluded.payload,cache_version=excluded.cache_version,source_data_version=excluded.source_data_version,details_hash=excluded.details_hash,synced_at=excluded.synced_at,publication_read_token=excluded.publication_read_token;`;

  // Opaque versions are ordered by DB reservations; timestamps never decide.
  const old = claim(), newer = claim(), sheet = 'ordering-inverted-pair';
  const oldToken = begin(sheet, 'opaque-old'), newToken = begin(sheet, 'opaque-new');
  assert.equal(publish(newer, sheet, 'opaque-new', newToken, 'new').status, 'published');
  const superseded = publish(old, sheet, 'opaque-old', oldToken, 'old');
  assert.equal(superseded.status, 'superseded'); assert.equal(superseded.publication_id, null); assert.equal(superseded.published_at, null);
  assert.equal(sql(`select status||':'||error_class||':'||(lease_token is null)::text||':'||(report_published_at is null)::text from sync_generations where event_key='${old.id}';`).trim(), 'superseded:publication_superseded:true:true');
  assert.equal(publish(old, sheet, 'opaque-old', null, 'old').status, 'superseded');
  assert.equal(publish(newer, sheet, 'opaque-new', null, 'new').status, 'published', 'ambiguous committed retry needs no replacement read');
  assert.equal(invalidations(sheet), 1);
  assert.ok(bundles(sheet).every(row => row.generation_id === newer.generation && row.source_data_version === 'opaque-new' && row.publication_read_token === newToken));

  const ascendingSheet = 'ordering-ascending-pair', first = claim(), last = claim();
  const firstToken = begin(ascendingSheet, '1000'), lastToken = begin(ascendingSheet, '2000');
  assert.equal(publish(first, ascendingSheet, '1000', firstToken, 'first').status, 'published');
  assert.equal(publish(last, ascendingSheet, '2000', lastToken, 'last').status, 'published');
  assert.equal(invalidations(ascendingSheet), 2);
  assert.equal(publish(first, ascendingSheet, '1000', null, 'first').status, 'published');
  assert.ok(bundles(ascendingSheet).every(row => row.generation_id === last.generation));
  const higherTicketOldVersion = claim(), lowerVersionToken = begin(ascendingSheet, '1000');
  assert.equal(publish(higherTicketOldVersion, ascendingSheet, '1000', lowerVersionToken, 'stale-version').status, 'superseded');
  const missing = claim();
  assert.throws(() => publish(missing, 'ordering-no-reservation', '2000', null, 'missing'), /REPORT_PUBLICATION_READ_REQUIRED/);
  assert.equal(sql(`select status from sync_generations where event_key='${missing.id}';`).trim(), 'claimed');
  assert.throws(() => publish(missing, 'ordering-no-reservation', '2000', lastToken, 'foreign'), /REPORT_PUBLICATION_READ_REQUIRED/);
  assert.throws(() => publish(missing, ascendingSheet, '9999', lastToken, 'wrong-version'), /REPORT_PUBLICATION_READ_REQUIRED/);
  assert.throws(() => sql(`set role service_role; insert into report_bundles(spreadsheet_id,report_month,payload,publication_read_token) values (${literal(ascendingSheet)},'11/2026','{}',${literal(lastToken)}::uuid);`), /REPORT_PUBLICATION_READ_REQUIRED/, 'NULL source version must not bypass exact reservation binding');

  // A newer Dashboard from another month must abort the entire old pair.
  const crossSheet = 'ordering-cross-month', oldMonth = claim(), latestMonth = claim();
  const oldMonthToken = begin(crossSheet, '1000'), latestMonthToken = begin(crossSheet, '1000');
  publish(latestMonth, crossSheet, '1000', latestMonthToken, 'December');
  assert.equal(publish(oldMonth, crossSheet, '1000', oldMonthToken, 'November', '11/2026').status, 'superseded');
  assert.deepEqual(bundles(crossSheet).map(row => row.report_month).sort(), ['12/2026', '__dashboard_latest__']);
  assert.equal(invalidations(crossSheet), 1);

  // Match PostgREST subset upsert: omitted atomic metadata would otherwise stay.
  const legacyToken = begin(sheet, 'opaque-new');
  const legacyPayload = { report: 'fresh legacy' };
  sql(legacy(sheet, '12/2026', 'opaque-new', legacyToken, legacyPayload));
  const legacyRow = bundles(sheet).find(row => row.report_month === '12/2026');
  assert.deepEqual(legacyRow.payload, legacyPayload);
  assert.equal(legacyRow.generation_id, ''); assert.equal(legacyRow.publication_id, null); assert.equal(legacyRow.published_at, null);
  assert.equal(legacyRow.publication_read_token, legacyToken); assert.ok(legacyRow.publication_read_order > 0);
  assert.equal(invalidations(sheet), 1, 'legacy refresh must not impersonate a new atomic invalidation');
  sql(legacy(sheet, '12/2026', 'opaque-new', legacyToken, legacyPayload)); // ambiguous HTTP replay
  assert.throws(() => sql(legacy(sheet, '12/2026', 'opaque-new', legacyToken, { report: 'token reused' })), /REPORT_PUBLICATION_READ_REUSED/);
  assert.throws(() => sql(legacy(sheet, '12/2026', 'opaque-old', oldToken, { report: 'old' })), /REPORT_PUBLICATION_SUPERSEDED/);
  assert.throws(() => sql(legacy('ordering-old-runtime', '12/2026', '1000', null, { report: 'unreserved' })), /REPORT_PUBLICATION_READ_REQUIRED/);
  assert.throws(() => sql(`set role service_role; update report_bundles set payload='{"stale":true}' where spreadsheet_id=${literal(sheet)} and report_month='12/2026';`), /REPORT_PUBLICATION_READ_REUSED/);
  const legacyPair = claim();
  assert.equal(publish(legacyPair, sheet, 'opaque-new', newToken, 'cannot roll back legacy').status, 'superseded');
  const repair = claim(), repairToken = begin(sheet, 'opaque-new');
  assert.equal(publish(repair, sheet, 'opaque-new', repairToken, 'consistent pair').status, 'published');
  assert.ok(bundles(sheet).every(row => row.generation_id === repair.generation && row.publication_read_token === repairToken));

  // Real overlap: old RPC waits while newer publication holds its transaction.
  const concurrentSheet = 'ordering-concurrent-pair', slowOld = claim(), fastNew = claim();
  const slowToken = begin(concurrentSheet, '5000'), fastToken = begin(concurrentSheet, '5000');
  const writer = spawn('docker', ['exec', '-i', name, 'psql', '-X', '-qAt', '-h', '127.0.0.1', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1']);
  let output = '', errors = '';
  writer.stdout.on('data', chunk => { output += chunk; }); writer.stderr.on('data', chunk => { errors += chunk; });
  const done = new Promise((resolve, reject) => { writer.once('error', reject); writer.once('close', code => code === 0 ? resolve() : reject(new Error(errors))); });
  writer.stdin.end(`begin; ${call(fastNew, concurrentSheet, '5000', fastToken, 'new')} select pg_sleep(1); commit;`);
  for (let attempt = 0; attempt < 100 && !output.includes('published'); attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(output, /published/);
  assert.equal(publish(slowOld, concurrentSheet, '5000', slowToken, 'old').status, 'superseded');
  await done;
  assert.equal(invalidations(concurrentSheet), 1);
  assert.ok(bundles(concurrentSheet).every(row => row.generation_id === fastNew.generation));

  // Migration bootstrap preserves an existing numeric high-watermark.
  const bootstrapToken = begin('ordering-baseline-row', '1000');
  assert.throws(() => sql(legacy('ordering-baseline-row', '12/2026', '1000', bootstrapToken, { old: true })), /REPORT_PUBLICATION_SUPERSEDED/);
  const bootstrapFresh = begin('ordering-baseline-row', '2000');
  sql(legacy('ordering-baseline-row', '12/2026', '2000', bootstrapFresh, { repaired: true }));

  for (const role of ['anon', 'authenticated']) {
    for (const statement of ["select * from report_publication_reads", "select * from begin_report_publication('ordering-denied-sheet','1')", "select nextval('report_publication_reads_read_order_seq')"]) {
      assert.throws(() => sql(`set role ${role}; ${statement};`), /permission denied/);
    }
  }
  assert.throws(() => sql("set role service_role; insert into report_publication_reads(spreadsheet_id,source_data_version) values ('ordering-denied-sheet','1');"), /permission denied/);
  assert.throws(() => sql("set role service_role; select nextval('report_publication_reads_read_order_seq');"), /permission denied/);
  assert.throws(() => sql("set role service_role; select assert_report_publication_current('ordering-denied-sheet','12/2026','1',null);"), /permission denied/);
  console.log('Sync1 SQL PASS: inverted/ascending/same-version concurrent publications, legacy interleaving, whole-pair rejection, superseded retry, committed duplicate recovery, reservation binding/reuse, baseline watermark and RLS.');
}
