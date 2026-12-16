import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';

// Real local PostgREST + PostgreSQL. No live URL, keys, Sheets or shared HEAD.
const root=path.resolve(import.meta.dirname,'..');
const option=name=>process.argv.slice(2).find(a=>a.startsWith('--'+name+'='))?.split('=').slice(1).join('=');
const out=path.resolve(root,option('record-dir')||'artifacts/report-publication-http');
assert.ok(path.relative(root,out).startsWith('artifacts'+path.sep),'Records must stay in artifacts');
const fallbackDirectory=option('fallback-dir');
const runtimeDirectory=option('source-dir')?path.resolve(root,option('source-dir')):root;
if(runtimeDirectory!==root)assert.ok(path.relative(root,runtimeDirectory).startsWith('artifacts'+path.sep),'Explicit runtime source must stay in artifacts');
const runtimeFiles=['NormalizationUtils.gs','SupabaseHttpClient.gs','SupabaseBundleRepository.gs','SupabaseReportCacheRepository.gs','SupabaseSyncGenerationRepository.gs','ReportSyncService.gs','SyncGenerationForegroundWorker.gs','SyncGenerationForegroundDispatcher.gs'];
const sourceHashes=directory=>Object.fromEntries(runtimeFiles.map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(directory,file))).digest('hex')]));
const candidateHashes=sourceHashes(runtimeDirectory);
fs.mkdirSync(out,{recursive:true});
const prefix=`vtdb-pub-http-${process.pid}`,db=`${prefix}-db`,api=`${prefix}-api`,network=`${prefix}-net`;
const pgImage='postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24';
const restImage='public.ecr.aws/supabase/postgrest@sha256:2f8e7b656f09db697a8875177694b417b35cb76c21370de07fc54e711e902326';
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...options});
const sql=input=>docker(['exec','-i',db,'psql','-X','-qAt','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1'],{input});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const secret=crypto.randomBytes(40).toString('hex');
const jwt=role=>{const a=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'),b=Buffer.from(JSON.stringify({role,exp:Math.floor(Date.now()/1000)+1800})).toString('base64url');return `${a}.${b}.${crypto.createHmac('sha256',secret).update(`${a}.${b}`).digest('base64url')}`;};
const tokens=Object.fromEntries(['anon','authenticated','service_role'].map(r=>[r,jwt(r)]));
let base;const trace=[],checks=[];
function request(route,{method='GET',body,role='service_role',headers={},concurrent=false}={}){
 const payload=body===undefined?'':typeof body==='string'?body:JSON.stringify(body);
 const target=new URL(base+route);
 const extra=Object.entries(headers).filter(([k])=>!['authorization','content-type','host','connection','content-length'].includes(k.toLowerCase())).map(([k,v])=>`${k}: ${v}\r\n`).join('');
 const wire=`${method} ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${api}:3000\r\nAuthorization: Bearer ${tokens[role]}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${extra}\r\n${payload}`;
 // Real TCP/HTTP inside the internal network; no published host ports.
 const finish=response=>{
 const divider=response.indexOf('\r\n\r\n');assert.ok(divider>=0,'HTTP response header missing');
 const head=response.subarray(0,divider).toString();const status=Number(head.match(/^HTTP\/1\.[01] (\d+)/)?.[1]);let bytes=response.subarray(divider+4);
 if(/transfer-encoding:\s*chunked/i.test(head)){
   const chunks=[];let offset=0;
   while(offset<bytes.length){const end=bytes.indexOf('\r\n',offset);assert.ok(end>=0);const size=parseInt(bytes.subarray(offset,end).toString().split(';')[0],16);if(!size)break;chunks.push(bytes.subarray(end+2,end+2+size));offset=end+2+size+2;}
   bytes=Buffer.concat(chunks);
 }
 const text=bytes.toString();
 trace.push({method,route:route.split('?')[0],role,status});return {status,text,json:()=>JSON.parse(text||'null')};
 };
 if(concurrent)return new Promise((resolve,reject)=>{
   const child=spawn('docker',['exec','-i',db,'nc','-w','15',api,'3000']);const chunks=[];let errors='';
   child.stdout.on('data',d=>chunks.push(d));child.stderr.on('data',d=>errors+=d);child.once('error',reject);
   child.once('close',code=>{if(code!==0)return reject(Error(errors));try{resolve(finish(Buffer.concat(chunks)));}catch(e){reject(e);}});child.stdin.end(wire);
 });
 return finish(execFileSync('docker',['exec','-i',db,'nc','-w','15',api,'3000'],{input:Buffer.from(wire),maxBuffer:2*1024*1024}));
}
function runtime(sourceDir=runtimeDirectory){
 const props={SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:tokens.service_role};
 const ctx=vm.createContext({console:{log(){}},Date,encodeURIComponent,PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k],setProperty:(k,v)=>{props[k]=v;},deleteProperty:k=>{delete props[k];}})},
  Utilities:{sleep(){throw Error('Unexpected HTTP retry/sleep');},DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_a,s)=>Array.from(crypto.createHash('sha256').update(String(s)).digest())},
  UrlFetchApp:{fetch(url,options){assert.ok(url.startsWith(base+'/rest/v1/'));const r=request(url.slice(base.length).replace('/rest/v1/','/'),{method:options.method.toUpperCase(),body:options.payload,headers:options.headers});if(ctx.loseNextPublicationReply&&url.endsWith('/rpc/publish_sync_generation_pair')&&r.status===200){ctx.loseNextPublicationReply=false;throw Error('Injected lost reply after commit');}return {getResponseCode:()=>r.status,getContentText:()=>r.text};}}
 });
 for(const f of runtimeFiles)new vm.Script(fs.readFileSync(path.join(sourceDir,f),'utf8'),{filename:f}).runInContext(ctx);
 return ctx;
}
const literal=v=>`'${String(v).replaceAll("'","''")}'`;
const pause=(paused,reason='Isolated integration maintenance')=>sql(`select * from set_report_publication_paused(${paused},(select epoch from report_publication_control),${literal(reason)});`);
const bundles=sheet=>JSON.parse(sql(`select coalesce(json_agg(b order by report_month),'[]') from report_bundles b where spreadsheet_id=${literal(sheet)};`).trim());
const countInvalidations=sheet=>Number(sql(`select count(*) from publication_invalidations where spreadsheet_id=${literal(sheet)};`).trim());
let sequence=0;
function claim(ctx){const id=`sg_http_generation_${++sequence}`,now=new Date().toISOString();ctx.SupabaseSyncGenerationRepository.enqueue({event_key:id,generation_id:`http-generation-${sequence}`,workbook_year:'2026',module:'transport',queue_name:'transport',source_type:'sheet:NL_Dau:EDIT',scope_sheet_names:['NL_Dau'],scope_grid_ids:[731],scope_row_ranges:['731:25:1'],scope_months:['2026-12'],scope_start_row:25,scope_num_rows:1,last_signal_at:now,not_before:now,semantic_build_stamp:'isolated-http'});ctx.SupabaseSyncGenerationRepository.requestDispatch(id,'isolated-http');return ctx.SupabaseSyncGenerationRepository.claimOne(id,'isolated-http-worker',120,180);}
function pairInput(row,sheet,token,version='1000',label='fresh') {return {eventKey:row.event_key,leaseToken:row.lease_token,workbookYear:'2026',spreadsheetId:sheet,reportMonth:'12/2026',generationId:row.generation_id,sourceDataVersion:version,cacheVersion:'v13',publishedAt:new Date().toISOString(),reportRow:{source_sheet_names:['BC_TongQuan'],payload:{report:label},details_hash:'a'.repeat(64)},dashboardRow:{source_sheet_names:['BC_TongQuan'],payload:{dashboard:label},details_hash:'b'.repeat(64)},semanticBuildStamp:'isolated-http',audience:'production',readToken:token};}
function legacy(ctx,sheet,version,token,label){return ctx.SupabaseReportCacheRepository.upsertBundle({spreadsheetId:sheet,reportMonth:'12/2026',bundle:{overview:{details:[[label,1]]}},cacheVersion:'v13',dataVersion:version,readToken:token,syncedAt:new Date().toISOString()});}
try {
 docker(['network','create','--internal',network]);
 docker(['run','-d','--rm','--name',db,'--network',network,'--env','POSTGRES_PASSWORD=isolated-http-only',pgImage]);
 for(let i=0;i<100;i++){try{sql('select 1');break;}catch(e){if(i===99)throw e;await wait(100);}}
 sql(`create role anon;create role authenticated;create role service_role bypassrls;create role authenticator login noinherit password 'isolated-http-only';grant anon,authenticated,service_role to authenticator;
 create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,service_role;
 alter default privileges for role postgres in schema public grant all on tables to anon,authenticated,service_role;
 alter default privileges for role postgres in schema public grant all on sequences to anon,authenticated,service_role;`);
 const files=fs.readdirSync(path.join(root,'supabase/migrations')).filter(f=>/^0(0[1-9]|1\d|2[0-7])_.*\.sql$/.test(f)).sort();for(const f of files)sql(fs.readFileSync(path.join(root,'supabase/migrations',f),'utf8'));
 docker(['run','-d','--rm','--name',api,'--network',network,'--env',`PGRST_DB_URI=postgres://authenticator:isolated-http-only@${db}:5432/postgres`,'--env','PGRST_DB_SCHEMAS=public','--env','PGRST_DB_ANON_ROLE=anon','--env',`PGRST_JWT_SECRET=${secret}`,'--env','PGRST_DB_POOL=5',restImage]);
 base=`http://${api}:3000`;
 for(let i=0;i<100;i++){try{if(request('/').status===200)break;}catch{}if(i===99)throw Error('PostgREST startup failed');await wait(100);}
 assert.equal(request('/rpc/begin_report_publication',{method:'POST',body:{p_spreadsheet_id:'http-schema-test',p_source_data_version:'1000'}}).status,404);
 sql('begin;'+fs.readFileSync(path.join(root,'supabase/migrations/028_report_publication_ordering.sql'),'utf8')+fs.readFileSync(path.join(root,'supabase/migrations/029_report_publication_maintenance.sql'),'utf8')+'commit;');
 for(let i=0;i<100;i++){if(request('/report_publication_control').status===200)break;if(i===99)throw Error('Schema reload failed');await wait(100);}
 const ctx=runtime(),repo=ctx.SupabaseReportCacheRepository,gen=ctx.SupabaseSyncGenerationRepository;
 assert.throws(()=>repo.beginRead('http-bootstrap-sheet','1000'),e=>e.publicationDeferred&&e.refreshDeferred);
 assert.equal(sql('select count(*) from report_publication_reads;').trim(),'0');
 for(const role of ['anon','authenticated'])for(const table of ['report_bundles','sync_generations','publication_invalidations','report_publication_control','report_publication_reads'])assert.ok((role==='anon'?[401,403]:[403]).includes(request('/'+table,{role}).status));
 for(const role of ['anon','authenticated','service_role'])assert.ok((role==='anon'?[401,403,404]:[403,404]).includes(request('/rpc/set_report_publication_paused',{method:'POST',role,body:{p_paused:false,p_expected_epoch:1,p_reason:'Unauthorized HTTP activation'}}).status));
 assert.equal(request('/report_publication_control?singleton=eq.true',{method:'PATCH',body:{paused:false}}).status,403);
 checks.push('17arg→18arg RPC schema reload over HTTP; bootstrap closed; browser tables and owner-control RPC denied');
 pause(false);
 const sheet='http-legacy-ordering';const t1=repo.beginRead(sheet,'1000'),t2=repo.beginRead(sheet,'2000');legacy(ctx,sheet,'2000',t2,'new');assert.throws(()=>legacy(ctx,sheet,'1000',t1,'old'),/REPORT_PUBLICATION_SUPERSEDED/);assert.equal(bundles(sheet)[0].source_data_version,'2000');
 checks.push('Actual Apps Script HTTP client/repository: exact reservation+subset upsert, numeric watermark and stale409 rejection');
 const pairSheet='http-atomic-pair',old=claim(ctx),fresh=claim(ctx),oldToken=repo.beginRead(pairSheet,'3000'),freshToken=repo.beginRead(pairSheet,'3000');
 const input=pairInput(fresh,pairSheet,freshToken,'3000');ctx.loseNextPublicationReply=true;const callsBeforeLoss=trace.length;
 assert.throws(()=>gen.publishPair(input),/Injected lost reply after commit/);assert.equal(trace.length,callsBeforeLoss+1,'Ambiguous RPC must not be replayed by transport');
 // Server committed, but caller saw an injected error; retry reads first ACK.
 const ack=gen.publishPair(input);assert.equal(gen.publishPair(input).publication_id,ack.publication_id);assert.equal(countInvalidations(pairSheet),1);
 assert.equal(gen.publishPair(pairInput(old,pairSheet,oldToken,'3000','old')).status,'superseded');assert.ok(bundles(pairSheet).every(r=>r.generation_id===fresh.generation_id));
 const legacyToken=repo.beginRead(pairSheet,'3000');legacy(ctx,pairSheet,'3000',legacyToken,'legacy replacement');const replaced=bundles(pairSheet).find(r=>r.report_month==='12/2026');assert.equal(replaced.publication_id,null);assert.equal(replaced.generation_id,'');assert.equal(countInvalidations(pairSheet),1);
 checks.push('Atomic pair, same-version old completion, lost-response replay and legacy identity clearing over real PostgREST');
 // Two simultaneously active HTTP publications, deterministically overlapped.
 const concurrentSheet='http-concurrent-pair',slow=claim(ctx),fast=claim(ctx),slowRead=repo.beginRead(concurrentSheet,'6000'),fastRead=repo.beginRead(concurrentSheet,'6000');
 sql(`create function isolated_http_barrier() returns trigger language plpgsql as $$begin if new.spreadsheet_id='${concurrentSheet}' then perform pg_advisory_xact_lock(778899);end if;return new;end;$$;create trigger isolated_http_barrier after insert on report_bundles for each row execute function isolated_http_barrier();`);
 const gate=spawn('docker',['exec','-i',db,'psql','-X','-qAt','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1']);let gateReady='';gate.stdout.on('data',d=>gateReady+=d);const gateDone=new Promise((resolve,reject)=>{gate.once('error',reject);gate.once('close',code=>code===0?resolve():reject(Error('HTTP race gate failed')));});gate.stdin.write("begin;select pg_advisory_xact_lock(778899);select 'gate-ready';\n");
 for(let i=0;i<100&&!gateReady.includes('gate-ready');i++)await wait(20);assert.match(gateReady,/gate-ready/);
 const rpcBody=input=>({p_event_key:input.eventKey,p_lease_token:input.leaseToken,p_workbook_year:input.workbookYear,p_spreadsheet_id:input.spreadsheetId,p_report_month:input.reportMonth,p_generation_id:input.generationId,p_source_data_version:input.sourceDataVersion,p_cache_version:input.cacheVersion,p_published_at:input.publishedAt,p_report_source_sheet_names:input.reportRow.source_sheet_names,p_report_payload:input.reportRow.payload,p_report_details_hash:input.reportRow.details_hash,p_dashboard_source_sheet_names:input.dashboardRow.source_sheet_names,p_dashboard_payload:input.dashboardRow.payload,p_dashboard_details_hash:input.dashboardRow.details_hash,p_semantic_build_stamp:input.semanticBuildStamp,p_audience:input.audience,p_read_token:input.readToken});
 const lockedHttp=()=>Number(sql("select count(*) from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and usename='authenticator';").trim());
 const newerHttp=request('/rpc/publish_sync_generation_pair',{method:'POST',body:rpcBody(pairInput(fast,concurrentSheet,fastRead,'6000')),concurrent:true});
 for(let i=0;i<100&&lockedHttp()<1;i++)await wait(20);assert.ok(lockedHttp()>=1);
 const olderHttp=request('/rpc/publish_sync_generation_pair',{method:'POST',body:rpcBody(pairInput(slow,concurrentSheet,slowRead,'6000','stale')),concurrent:true});
 for(let i=0;i<100&&lockedHttp()<2;i++)await wait(20);assert.ok(lockedHttp()>=2,'Both HTTP transactions must overlap before release');
 gate.stdin.end('commit;\n');await gateDone;const [newResponse,oldResponse]=await Promise.all([newerHttp,olderHttp]);
 assert.equal(newResponse.status,200);assert.equal(newResponse.json()[0].status,'published');assert.equal(oldResponse.status,200);assert.equal(oldResponse.json()[0].status,'superseded');assert.equal(countInvalidations(concurrentSheet),1);assert.ok(bundles(concurrentSheet).every(r=>r.generation_id===fast.generation_id));
 sql('drop trigger isolated_http_barrier on report_bundles;drop function isolated_http_barrier();');
 checks.push('Two concurrent HTTP RPCs observed blocked simultaneously; newer commits, older superseded; one invalidation and consistent pair');
 const epochSheet='http-epoch-fence',epochToken=repo.beginRead(epochSheet,'1000'),epochRow=claim(ctx);pause(true);const before=trace.length;
 assert.throws(()=>repo.beginRead(epochSheet,'1000'),e=>e.publicationDeferred);assert.equal(trace.length,before+1,'Maintenance must not trigger transport retries');
 assert.throws(()=>legacy(ctx,epochSheet,'1000',epochToken,'blocked'),e=>e.publicationDeferred);assert.throws(()=>gen.publishPair(pairInput(epochRow,epochSheet,epochToken)),e=>e.publicationDeferred);assert.equal(bundles(epochSheet).length,0);assert.equal(countInvalidations(epochSheet),0);
 assert.equal(gen.findByEventKey(epochRow.event_key).status,'claimed');pause(false);assert.throws(()=>legacy(ctx,epochSheet,'1000',epochToken,'old builder'),/REPORT_PUBLICATION_EPOCH_CHANGED/);
 assert.throws(()=>gen.publishPair(pairInput(epochRow,epochSheet,epochToken)),/REPORT_PUBLICATION_EPOCH_CHANGED/);assert.equal(gen.findByEventKey(epochRow.event_key).status,'claimed');
 const renewed=repo.beginRead(epochSheet,'1000');assert.equal(gen.publishPair(pairInput(epochRow,epochSheet,renewed)).status,'published');
 checks.push('Pause fences legacy/API-side upserts and atomic RPC; resume rejects old builder epoch; generation stays retryable, no false superseded/ACK');
 // Real overlap: admitted transaction holds SHARE; pause cannot return early.
 const drainSheet='http-drain-sheet',drainToken=repo.beginRead(drainSheet,'1000');
 const writer=spawn('docker',['exec','-i',db,'psql','-X','-qAt','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1']);let ready='';writer.stdout.on('data',d=>ready+=d);const done=new Promise((resolve,reject)=>{writer.once('error',reject);writer.once('close',code=>code===0?resolve():reject(Error('Drain fixture failed')));});
 writer.stdin.write(`begin;set local role service_role;insert into report_bundles(spreadsheet_id,report_month,payload,cache_version,source_data_version,publication_read_token) values ('${drainSheet}','12/2026','{}','v13','1000','${drainToken}');select 'publication-admitted';\n`);
 for(let i=0;i<100&&!ready.includes('publication-admitted');i++)await wait(20);assert.match(ready,/publication-admitted/);
 assert.throws(()=>sql("set lock_timeout='200ms';select * from set_report_publication_paused(true,(select epoch from report_publication_control),'Isolated drain timeout check');"),/lock timeout/);
 assert.equal(sql('select paused from report_publication_control;').trim(),'f');writer.stdin.end('commit;\n');await done;pause(true);assert.equal(bundles(drainSheet).length,1);pause(false);
 checks.push('Pause waits for an admitted transaction; bounded lock failure leaves state unchanged; after commit, pause completes and fences old epochs');
 // The worker itself runs against a synthetic Sheet boundary and real HTTP.
 const workerSheet='http-worker-synthetic',workerRow=claim(ctx);let payloadReads=0;
 const workerContext={openWorkbook:()=>({spreadsheetId:workerSheet,spreadsheet:{getSheets:()=>[{getSheetId:()=>731,getName:()=> 'NL_Dau',getMaxRows:()=>100,getLastColumn:()=>3,getRange:()=>({getValues:()=>[[new Date('2026-12-01'),'12/2026','synthetic']],getDisplayValues:()=>[['01/12/2026','12/2026','synthetic']]})}]}}),getReportDataVersion:()=> '1000',getReportCacheVersion:()=> 'v13',beginPublicationRead:(s,v)=>repo.beginRead(s,v),getDashboard:()=>{payloadReads++;return {};},getReportBundle:()=>{payloadReads++;return {overview:{details:[]}};},isPublishEnabled:()=>true,getPublicationAudience:()=> 'production',buildReportBundleRow:repo.buildBundleRow,publishPair:gen.publishPair,stableStringify:JSON.stringify,sha256Hex:s=>crypto.createHash('sha256').update(s).digest('hex'),formatMonth:()=> '2026-12',nowISOString:()=>new Date().toISOString()};
 pause(true);assert.throws(()=>ctx.SyncGenerationForegroundWorker.run(workerRow,workerContext),e=>e.publicationDeferred);assert.equal(payloadReads,0);pause(false);assert.equal(ctx.SyncGenerationForegroundWorker.run(workerRow,workerContext).action,'published');
 checks.push('Actual foreground worker/repositories/client in VM + real HTTP: pause before payload build, fresh resume publishes synthetic pair');
 const deferredRow=claim(ctx);pause(true);const readsBefore=payloadReads;
 const deferred=ctx.SyncGenerationForegroundDispatcher.reconcile({isEnabled:()=>true,workerId:()=> 'http-dispatcher',nowMillis:()=>Date.now()-31000,workerContext,
  repository:{...gen,claimBatch:()=>[deferredRow]},worker:ctx.SyncGenerationForegroundWorker});
 assert.equal(deferred.results[0].status,'retryable');assert.equal(payloadReads,readsBefore);
 assert.equal(sql(`select status||':'||error_class||':'||(lease_token is null)::text from sync_generations where event_key=${literal(deferredRow.event_key)};`).trim(),'retryable:publication_maintenance:true');
 pause(false);const reclaimed=gen.claimOne(deferredRow.event_key,'http-dispatcher-resumed',120,180);assert.ok(reclaimed);assert.equal(ctx.SyncGenerationForegroundWorker.run(reclaimed,workerContext).action,'published');
 checks.push('Dispatcher records nonterminal publication_maintenance retry over HTTP, releases own lease and reclaims/publishes after resume');
 if(fallbackDirectory){
 const fallback=path.resolve(root,fallbackDirectory);
 // Old fallback gets the new transport classification; legacy adapter remains.
 const fallbackCtx=runtime(fallback),fallbackSheet='http-legacy-fallback',fallbackToken=fallbackCtx.SupabaseReportCacheRepository.beginRead(fallbackSheet,'1000');legacy(fallbackCtx,fallbackSheet,'1000',fallbackToken,'fallback');assert.equal(bundles(fallbackSheet).length,1);
 let fallbackReads=0;const fallbackSync={spreadsheetId:fallbackSheet,getReportDataVersion:()=> '1000',getReportCacheVersion:()=> 'v13',beginPublicationRead:v=>fallbackCtx.SupabaseReportCacheRepository.beginRead(fallbackSheet,v),getDashboard:()=>{fallbackReads++;return {overview:{details:[]}};},nowISOString:()=>new Date().toISOString(),buildReportBundleRow:fallbackCtx.SupabaseReportCacheRepository.buildBundleRow,upsertRows:fallbackCtx.SupabaseBundleRepository.upsertRows,writeSyncStatus(){}};
 pause(true);assert.throws(()=>fallbackCtx.ReportSyncService.syncDashboard(fallbackSync),e=>e.publicationDeferred);assert.equal(fallbackReads,0);pause(false);assert.equal(fallbackCtx.ReportSyncService.syncDashboard(fallbackSync).ok,true);assert.equal(fallbackReads,1);
 checks.push('Prepared compatible fallback performs a real reservation/upsert through HTTP after029');
 }
 const result={at:new Date().toISOString(),status:'PASS',checks,requests:trace.length,postgresImage:pgImage,postgrestImage:restImage,network:'Docker internal; no published ports; HTTP via TCP inside network; synthetic local JWTs; no outbound/production credentials',sheetBoundary:'Synthetic VM fixture; not hosted Apps Script or a real Google Sheet',runtimeSourceDirectory:path.relative(root,runtimeDirectory)||'.',runtimeSourceSha256:candidateHashes,fallbackSourceSha256:fallbackDirectory?sourceHashes(path.resolve(root,fallbackDirectory)):null,fallbackVerified:!!fallbackDirectory,hostedImmutableFallback:'NOT_CREATED',liveWrites:false};fs.writeFileSync(path.join(out,'http-results.json'),JSON.stringify(result,null,2)+'\n');fs.writeFileSync(path.join(out,'http-trace.json'),JSON.stringify(trace,null,2)+'\n');console.log(JSON.stringify(result,null,2));
} catch(error){fs.writeFileSync(path.join(out,'http-failure-trace.json'),JSON.stringify(trace,null,2)+'\n');try{fs.writeFileSync(path.join(out,'postgrest-failure.log'),docker(['logs',api]));}catch{}throw error;}
finally {for(const c of [api,db])try{docker(['rm','--force',c]);}catch{}try{docker(['network','rm',network]);}catch{}}
