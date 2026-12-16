const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function period(){const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('next-shell/lib/platform/cashflow-period.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports});return exports;}
test('period parameters preserve partial months and use the exact calendar last day including leap February',()=>{
 const p=period();
 for(const [s,e] of [['2026-12-01','2026-12-11'],['2026-12-02','2026-12-31'],['2026-01-01','2026-12-31'],['2026-02-01','2026-02-29'],['2028-02-01','2028-02-28']])assert.deepEqual({...p.cashflowPeriodParams(s,e)},{startDate:s,endDate:e});
 for(const [s,e,m] of [['2026-11-01','2026-11-30','2026-11'],['2026-12-01','2026-12-31','2026-12'],['2026-02-01','2026-02-28','2026-02'],['2028-02-01','2028-02-29','2028-02']])assert.deepEqual({...p.cashflowPeriodParams(s,e)},{month:m});
});
test('SSR and client initial periods use the Vietnam calendar across UTC midnight/year boundaries',()=>{
 const p=period(),date=new Date('2026-12-31T17:05:00Z');assert.equal(p.cashflowToday(date),'2027-01-01');
 assert.deepEqual({...p.cashflowInitialRange('2027',date)},{start:'2027-01-01',end:'2027-01-01'});
 assert.deepEqual({...p.cashflowInitialRange('2026',date)},{start:'2026-01-01',end:'2026-12-31'});
});
test('actual SSR entrypoint forwards current cutoff and 50 rows to all three cache surfaces on initial load and force refresh',async()=>{
 const p=period(),source=fs.readFileSync('next-shell/lib/cashflow-server.ts','utf8'),ast=ts.createSourceFile('server.ts',source,ts.ScriptTarget.Latest,true);
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='loadCashflowInitial');assert.ok(fn);
 for(const force of [false,true])for(const year of ['2026','2025']){
  const calls=[],fixed=new Date('2026-12-11T09:00:00Z');
  const ctx={cashflowInitialRange:y=>p.cashflowInitialRange(y,fixed),cashflowPeriodParams:p.cashflowPeriodParams,TABLE_PAGE_SIZE:50,loadServerWorkbookContext:async()=>({year}),validYear:x=>x,assertFundSourceCoherence(){},loadCashflowSurface:async r=>{calls.push(r);return {transactions:Array.from({length:r.pageSize||20},(_,i)=>({rowIndex:i+1})),pageSize:r.pageSize};}};
  vm.createContext(ctx);vm.runInContext(ts.transpileModule(fn.getText(ast).replace('export ',''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,ctx);
  const result=await ctx.loadCashflowInitial(year,force);const expected=year==='2026'?{startDate:'2026-12-01',endDate:'2026-12-11'}:{startDate:'2025-01-01',endDate:'2025-12-31'};
  for(const r of calls.filter(r=>r.surface!=='options')){assert.equal(r.startDate,expected.startDate);assert.equal(r.endDate,expected.endDate);assert.equal(r.month,undefined);assert.equal(r.pageSize,50);assert.equal(r.forceRefresh,force);}
  assert.equal(result.transactions.transactions.length,50);assert.equal(calls.length,4);
 }
});
