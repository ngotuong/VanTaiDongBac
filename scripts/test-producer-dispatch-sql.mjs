import assert from 'node:assert/strict';
import crypto from 'node:crypto';
export async function runProducerDispatchChecks({sql,spawn,name}) {
 const lit=x=>`'${String(x).replaceAll("'","''")}'`;
 let n=0;const base='2026-12-08T00:00:00.000Z';
 const row=(x={})=>{const id='producer-sql-'+(++n);return{event_key:'sg_'+crypto.createHash('sha256').update(id).digest('hex'),generation_id:id,workbook_year:'2026',module:'transport',queue_name:'signal',source_type:'sheet-trigger:EDIT',scope_sheet_names:['NL_Dau'],scope_grid_ids:[9901],scope_row_ranges:['9901:3:1'],scope_months:['2026-12'],scope_start_row:3,scope_num_rows:1,structural:false,full_refresh:false,source_committed_at:base,last_signal_at:base,not_before:base,source_data_version:'1000',legacy_queue_generation_id:id,semantic_build_stamp:'p2-sql',...x};};
 const command=(r,role='service_role')=>`set role ${role}; select row_to_json(r) from enqueue_sync_generation_for_dispatch(${lit(JSON.stringify(r))}::jsonb) r;`;
 const send=r=>JSON.parse(sql(command(r)).trim());const snap=r=>sql(`select row_to_json(r) from sync_generations r where event_key=${lit(r.event_key)};`).trim();
 const count=()=>sql('select count(*) from report_bundles;select count(*) from publication_invalidations;').trim();const original=count();
 for(const role of ['anon','authenticated'])assert.throws(()=>sql(command(row(),role)),/permission denied/);
 assert.equal(sql("select has_table_privilege('service_role','public.sync_generations','UPDATE');").trim(),'f');
 const first=row();let result=send(first);assert.equal(result.dispatch_requested,true);assert.equal(result.status,'pending');const pristine=snap(first);send(first);assert.equal(snap(first),pristine,'duplicate must retain complete metadata');
 // The legacy/webapp dispatcher must not sweep the newly claimable Sheet lane.
 const legacy=row({queue_name:'webapp-write',source_type:'webapp:submitRows:NL_Dau',scope_row_ranges:['9901:850:1'],scope_start_row:850,scope_months:['2026-11'],last_signal_at:'2026-12-08T00:00:01Z'});
 sql(`set role service_role;select enqueue_sync_generation(${lit(legacy.event_key)},${lit(legacy.generation_id)},'2026','transport','webapp-write','webapp:submitRows:NL_Dau',array['NL_Dau'],array[9901]::bigint[],array['9901:850:1'],array['2026-11'],850,1,false,false,now(),${lit(legacy.last_signal_at)}::timestamptz,now(),'1000',${lit(legacy.generation_id)},'p2-sql');select request_sync_generation_dispatch(${lit(legacy.event_key)},'p2-sql');`);
 assert.equal(snap(first),pristine,'legacy dispatch must preserve another queue/source/month/row exactly');
 const legacyOwned=sql(`set role service_role;select row_to_json(r) from claim_sync_generation(${lit(legacy.event_key)},'p2-webapp-owner',120,180) r;`).trim();assert.ok(legacyOwned);
 const legacyOwnedBefore=snap(legacy);sql(`set role service_role;select request_sync_generation_dispatch(${lit(legacy.event_key)},'do-not-change-owned-build');`);assert.equal(snap(legacy),legacyOwnedBefore,'legacy duplicate preserves an owned lease');
 // Exact-scope burst coalescing, but no cross-row/year/month erasure.
 const disjoint=row({scope_row_ranges:['9901:850:1'],scope_start_row:850});send(disjoint);
 const otherYear=row({workbook_year:'2027'});send(otherYear);
 const otherMonth=row({scope_months:['2026-11']});send(otherMonth);
 const latest=row({last_signal_at:'2026-12-08T00:00:01Z'});send(latest);
 assert.equal(JSON.parse(snap(first)).status,'superseded');for(const r of [disjoint,otherYear,otherMonth])assert.equal(JSON.parse(snap(r)).status,'pending');
 const late=row();assert.equal(send(late).status,'superseded');assert.equal(JSON.parse(snap(latest)).status,'pending');
 assert.throws(()=>send({...latest,scope_row_ranges:['9901:4:1'],scope_start_row:4}),/key collision/);assert.equal(JSON.parse(snap(latest)).status,'pending');
 // Existing undispatched rows are not swept as a side effect.
 const untouched=row({scope_row_ranges:['9901:900:1'],scope_start_row:900});sql(`select enqueue_sync_generation(${lit(untouched.event_key)},${lit(untouched.generation_id)},'2026','transport','signal','sheet-trigger:EDIT',array['NL_Dau'],array[9901]::bigint[],array['9901:900:1'],array['2026-12'],900,1,false,false,now(),now(),now(),'','old','baseline');`);const untouchedBefore=snap(untouched);send(row({last_signal_at:'2026-12-08T00:00:02Z'}));assert.equal(snap(untouched),untouchedBefore);
 const owned=row({scope_row_ranges:['9901:20:1'],scope_start_row:20});send(owned);sql(`select * from claim_sync_generation(${lit(owned.event_key)},'p2-owner',120,180);`);const ownedBefore=snap(owned);send(owned);assert.equal(snap(owned),ownedBefore,'duplicate must retain owner lease');
 for(const status of ['published','failed','shadowed','superseded','quarantined']){const terminal=row({scope_row_ranges:['9901:21:1'],scope_start_row:21});send(terminal);sql(`update sync_generations set status=${lit(status)},quarantined_at=case when ${lit(status)}='quarantined' then now() else null end where event_key=${lit(terminal.event_key)};`);const before=snap(terminal);send(terminal);assert.equal(snap(terminal),before,'no terminal revival '+status);}
 for(const patch of [{module:'fund'},{structural:true},{source_type:'sheet-trigger:OTHER'},{scope_row_ranges:['9901:3:101']},{scope_sheet_names:['DM_Xe']},{scope_grid_ids:[]},{payload:{amount:999}},{lease_token:'forged'}])assert.throws(()=>send(row(patch)),/Unsupported|Invalid|scope too large/);
 // Abort after the new INSERT, while superseding the older row: both effects roll back.
 const rollbackOld=row({scope_row_ranges:['9901:30:1'],scope_start_row:30});send(rollbackOld);const before=snap(rollbackOld);
 sql(`create function p2_abort_supersede() returns trigger language plpgsql as $$begin if old.event_key=${lit(rollbackOld.event_key)} then raise exception 'P2 injected metadata fault';end if;return new;end;$$;create trigger p2_abort before update on sync_generations for each row execute function p2_abort_supersede();`);
 const aborted=row({scope_row_ranges:['9901:30:1'],scope_start_row:30,last_signal_at:'2026-12-08T00:00:02Z'});assert.throws(()=>send(aborted),/injected metadata fault/);assert.equal(snap(aborted),'');assert.equal(snap(rollbackOld),before);sql('drop trigger p2_abort on sync_generations;drop function p2_abort_supersede();');
 // Two real connections overlap equal-time enqueue; scope lock prevents deadlock/duplicate.
 const concurrent=row({scope_row_ranges:['9901:40:1'],scope_start_row:40});
 const child=spawn('docker',['exec','-i',name,'psql','-X','-qAt','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1']);let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',c=>c===0?resolve():reject(Error(err)));});child.stdin.end('begin;'+command(concurrent)+'select pg_sleep(0.6);commit;');for(let i=0;i<100&&!out.includes(concurrent.event_key);i++)await new Promise(r=>setTimeout(r,15));assert.match(out,new RegExp(concurrent.event_key));assert.equal(send(concurrent).event_key,concurrent.event_key);await done;const same=snap(concurrent);send(concurrent);assert.equal(snap(concurrent),same);
 // Old request RPC and030 share one scope lock before row locks.
 const mixedOld=row({scope_row_ranges:['9901:41:1'],scope_start_row:41});send(mixedOld);
 const mixedChild=spawn('docker',['exec','-i',name,'psql','-X','-qAt','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1']);let mixedOut='',mixedErr='';mixedChild.stdout.on('data',b=>mixedOut+=b);mixedChild.stderr.on('data',b=>mixedErr+=b);const mixedDone=new Promise((resolve,reject)=>{mixedChild.on('error',reject);mixedChild.on('close',c=>c===0?resolve():reject(Error(mixedErr)));});
 mixedChild.stdin.end(`begin;set role service_role;select row_to_json(r) from request_sync_generation_dispatch(${lit(mixedOld.event_key)},'p2-sql') r;select pg_sleep(0.6);commit;`);
 for(let i=0;i<100&&!mixedOut.includes(mixedOld.event_key);i++)await new Promise(r=>setTimeout(r,15));assert.match(mixedOut,new RegExp(mixedOld.event_key));
 const mixedNew=row({scope_row_ranges:['9901:41:1'],scope_start_row:41});assert.equal(send(mixedNew).status,'pending');await mixedDone;assert.equal(JSON.parse(snap(mixedOld)).status,'superseded');assert.equal(JSON.parse(snap(mixedNew)).dispatch_requested,true);
 assert.equal(count(),original,'metadata ingress must not publish or notify');
 console.log('P2 producer SQL PASS: atomic dispatch intent, exact-scope burst, late event, no unrelated/history sweep, collision, active lease/terminal preservation, RBAC/admission, injected rollback and real overlapping duplicate + legacy/producer connections.');
}
