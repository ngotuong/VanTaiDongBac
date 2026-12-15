const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
function harness(options={}){
 const props={ACTIVE_WORKBOOK_YEAR:'2026',SYNC_GENERATION_SHADOW_ENABLED:'true',SYNC_FOREGROUND_SHADOW_ENABLED:'true',REPORT_DATA_VERSION_V1_2026:'1000',SUPABASE_SHEET_TRIGGER_BINDINGS_V1:JSON.stringify({uid:{handler:'handleTransportSheetEdit',spreadsheetId:'qa-sheet'}}),...options.props};
 const trace=[],saved=[];const store={getProperty:k=>props[k]??null,setProperty(k,v){props[k]=String(v);trace.push('prop:'+k);}};
 const ctx=vm.createContext({Date,console:{log(){}},APP_CONFIG:{year:'2026',spreadsheetId:'qa-sheet'},RUNTIME_BUILD_STAMP:'p2-test',PropertiesService:{getScriptProperties:()=>store},
 SpreadsheetApp:{openById(){throw Error('Producer must not read Sheet');}},Utilities:{getUuid:()=>crypto.randomUUID(),sleep(){throw Error('Producer must not sleep');},DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_a,s)=>Array.from(crypto.createHash('sha256').update(String(s)).digest())},
 ReportService:{markReportSourceChanged(){props.REPORT_DATA_VERSION_V1_2026=String(Number(props.REPORT_DATA_VERSION_V1_2026)+1);trace.push('version');return props.REPORT_DATA_VERSION_V1_2026;}},
 SupabaseHttpClient:{callRpc(name,payload){trace.push(name);if(options.failRpc)throw Error('RPC unavailable');if(name==='enqueue_sync_generation_for_dispatch'){const row={...payload.p_generation,dispatch_requested:true,status:'pending'};saved.push(row);return [row];}saved.push(payload);return []; }},SyncGenerationForegroundDispatcher:{dispatchRecorded(){throw Error('Producer must not build/claim inline');}},normalizeCleanValue_:v=>String(v??'').trim()});
 for(const f of ['SheetChangeSignalService.gs','SyncGenerationShadowService.gs','SupabaseSyncGenerationRepository.gs','SupabaseService.gs'])new vm.Script(fs.readFileSync(path.join(root,f),'utf8'),{filename:f}).runInContext(ctx);
 const event={triggerUid:'uid',range:{getGridId:()=>731,getRow:()=>3,getNumRows:()=>1,getSheet(){throw Error('No Sheet RPC in producer');}}};
 return{ctx,props,trace,saved,event,store};
}
test('actual installable producer persists its primary signal then requests dispatch through one atomic metadata RPC',()=>{
 const h=harness();const result=h.ctx.SupabaseService.handleTransportSheetEdit(h.event);assert.equal(result.queued,true);assert.deepEqual(h.trace.filter(s=>!s.startsWith('prop:')&&s!=='version'),['enqueue_sync_generation_for_dispatch']);assert.ok(h.trace.indexOf('prop:SUPABASE_SHEET_SIGNAL_TRANSPORT_2026')<h.trace.indexOf('enqueue_sync_generation_for_dispatch'));assert.equal(h.saved[0].scope_row_ranges[0],'731:3:1');assert.equal(h.saved[0].queue_name,'signal');assert.equal(h.saved[0].dispatch_requested,true);
});
test('dispatch disabled retains legacy metadata-only shadow and never calls the new RPC',()=>{const h=harness({props:{SYNC_FOREGROUND_SHADOW_ENABLED:'false',SYNC_FOREGROUND_PUBLISH_ENABLED:'false'}});h.ctx.SupabaseService.handleTransportSheetEdit(h.event);assert.deepEqual(h.trace.filter(s=>!s.startsWith('prop:')&&s!=='version'),['enqueue_sync_generation']);});
test('generation disabled performs only the durable primary signal write',()=>{const h=harness({props:{SYNC_GENERATION_SHADOW_ENABLED:'false'}});h.ctx.SupabaseService.handleTransportSheetEdit(h.event);assert.equal(h.saved.length,0);assert.ok(h.props.SUPABASE_SHEET_SIGNAL_TRANSPORT_2026);});
test('atomic RPC failure does not erase or falsely consume the primary signal',()=>{const h=harness({failRpc:true});assert.equal(h.ctx.SupabaseService.handleTransportSheetEdit(h.event).queued,true);assert.ok(h.props.SUPABASE_SHEET_SIGNAL_TRANSPORT_2026);assert.equal(h.props.SUPABASE_SHEET_SIGNAL_TRANSPORT_2026_CONSUMED,undefined);assert.deepEqual(h.trace.filter(s=>!s.startsWith('prop:')&&s!=='version'),['enqueue_sync_generation_for_dispatch']);});
test('invalid UID stops before any signal, version or RPC write',()=>{const h=harness();assert.throws(()=>h.ctx.SupabaseService.handleTransportSheetEdit({...h.event,triggerUid:'wrong'}),/binding/);assert.equal(h.trace.length,0);});
test('actual trigger advances the shared source version before making foreground work claimable',()=>{
 const r=require('./helpers/report-real-runtime.cjs')(root);r.props.SYNC_GENERATION_SHADOW_ENABLED='true';r.props.SYNC_FOREGROUND_SHADOW_ENABLED='true';r.props.SUPABASE_SHEET_TRIGGER_BINDINGS_V1=JSON.stringify({uid:{handler:'handleTransportSheetEdit',spreadsheetId:r.props.ACTIVE_SPREADSHEET_ID}});
 const prior=r.ctx.SupabaseHttpClient.callRpc;r.ctx.SupabaseHttpClient.callRpc=(name,payload)=>{if(name==='enqueue_sync_generation_for_dispatch'){assert.notEqual(r.props[r.versionKey],'1000','source edit must invalidate concurrent builders before enqueue');assert.equal(payload.p_generation.source_data_version,r.props[r.versionKey]);return[{...payload.p_generation,status:'pending',dispatch_requested:true}];}return prior(name,payload);};
 r.ctx.SupabaseService.handleTransportSheetEdit({triggerUid:'uid',range:{getGridId:()=>123,getRow:()=>3,getNumRows:()=>1}});assert.notEqual(r.props[r.versionKey],'1000');
});
test('source versions remain monotonic when the clock is behind the stored version',()=>{
 const r=require('./helpers/report-real-runtime.cjs')(root);const future=Date.now()+3600000;r.props[r.versionKey]=String(future);
 assert.equal(r.ctx.ReportService.markReportSourceChanged(),String(future+1));
 assert.equal(r.ctx.SheetService.markReportSourceChanged(),String(future+2));assert.equal(r.trace.filter(t=>t.kind==='sourceOpen').length,0);
});
test('busy source metadata lock retains primary intent without admitting unversioned work',()=>{
 const r=require('./helpers/report-real-runtime.cjs')(root);Object.assign(r.props,{SYNC_GENERATION_SHADOW_ENABLED:'true',SYNC_FOREGROUND_SHADOW_ENABLED:'true',SUPABASE_SHEET_TRIGGER_BINDINGS_V1:JSON.stringify({uid:{handler:'handleTransportSheetEdit',spreadsheetId:r.props.ACTIVE_SPREADSHEET_ID}})});
 let calls=0;r.ctx.SupabaseHttpClient.callRpc=()=>{calls++;throw Error('Unexpected RPC');};r.ctx.LockService.getUserLock=()=>({tryLock:()=>false});
 const result=r.ctx.SupabaseService.handleTransportSheetEdit({triggerUid:'uid',range:{getGridId:()=>123,getRow:()=>3,getNumRows:()=>1}});
 assert.equal(result.queued,true);assert.ok(r.props.SUPABASE_SHEET_SIGNAL_TRANSPORT_2026);assert.equal(r.props[r.versionKey],'1000');assert.equal(calls,0);
});
