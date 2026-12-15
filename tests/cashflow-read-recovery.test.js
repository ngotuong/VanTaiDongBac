const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync('next-shell/components/cashflow/CashflowModule.tsx','utf8');
const ast=ts.createSourceFile('CashflowModule.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(predicate){let found;function visit(n){if(predicate(n))found=n;ts.forEachChild(n,visit);}visit(ast);assert.ok(found);return found;}
const variable=name=>find(n=>ts.isVariableDeclaration(n)&&n.name.getText(ast)===name).initializer;
const visible=find(n=>ts.isCallExpression(n)&&n.expression.getText(ast)==='useVisibleRevalidation').arguments[0];
const statusExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('next-shell/lib/platform/cashflow-read-status.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:statusExports});
const periodExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('next-shell/lib/platform/cashflow-period.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:periodExports});
function harness(){
  const writes=[],command={error:true,message:'write requires reconciliation'};
  const input={year:'2026',startDate:'2026-01-01',endDate:'2026-12-11',search:'',page:1,partner:'',group:'incomeCategories'};
  const status=statusExports.createCashflowReadStatus();
  const env={...periodExports,...input,query:'',txPage:1,debtPartner:'',period:'custom',tab:'transactions',PAGE_SIZE:50,
    busy:false,drawer:null,deletingTransaction:null,deletingCatalogRow:null,
    readInput:input,readStatus:status,readFailure:null,visibleQueryRef:{current:{...input,tab:'transactions'}},
    cashflowReadIdentity:statusExports.cashflowReadIdentity,readSurface:async()=>{throw Error('cache unavailable');},
    transactions:{},debtTransactions:{},setReadFailures:value=>{env.failures=value;},failures:[],
    setTransactions:value=>writes.push(['transactions',value]),setOverview:value=>writes.push(['overview',value]),setLoans:value=>writes.push(['loans',value]),setDebtTransactions:value=>writes.push(['debts',value]),setCatalog:value=>writes.push(['catalog',value]),setPageMetaPayload(){},setTxPage(){},setLoanPage(){},setLoanSummaryPage(){},
    setBusy(){},showToast(){},setMessage:value=>{command.message=value;},setError:value=>{command.error=value;},report:(value,error=false)=>{command.message=value;command.error=error;},
    sharedRangeRequestRef:{current:0},transactionPageRequestRef:{current:0},loadTransactionPageRef:{current:null},foregroundReadsRef:{current:new Set()},setReadPending:value=>{env.pending=value;},pending:0,appliedRangeRef:{current:''},loadSharedRangeRef:{current:null},
    today:()=> '2026-12-11'
  };
  const ctx=vm.createContext(env);
  for(const name of ['beginRead','currentRead','finishRead','startReadLoading','finishReadLoading','refresh','loadSharedRange','loadTransactionPage','changeTransactionPage','switchTab'])vm.runInContext(ts.transpileModule(`var ${name} = ${variable(name).getText(ast)};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,ctx);
  vm.runInContext(ts.transpileModule('var revalidate = '+visible.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,ctx);
  env.loadSharedRangeRef.current=ctx.loadSharedRange;
  env.loadTransactionPageRef.current=ctx.loadTransactionPage;
  return {env,ctx,status,writes,command};
}
test('actual refresh failure recovers in actual background callback without erasing command failure',async()=>{const h=harness();await h.ctx.refresh();assert.equal(h.env.failures[0].scope,'transactions');h.env.readFailure=h.env.failures[0];h.env.readSurface=async()=>({transactions:[],marker:'recovered'});await h.ctx.revalidate();assert.equal(h.env.failures.length,0);assert.equal(h.writes.at(-1)[1].marker,'recovered');assert.deepEqual(h.command,{error:true,message:'write requires reconciliation'});});
test('shared range failure retries the complete range quietly and preserves unrelated catalog error',async()=>{const h=harness();h.status.fail(h.status.begin('catalog',statusExports.cashflowReadIdentity('catalog',h.env.readInput)),'catalog unavailable');await h.ctx.loadSharedRange({start:h.env.startDate,end:h.env.endDate});h.env.readFailure=h.env.failures.find(e=>e.scope==='range');assert.ok(h.env.readFailure);let request;h.env.readSurface=async(...args)=>{request=args;return {overview:{marker:'o'},transactions:{marker:'t',page:1},loans:{marker:'l'}};};await h.ctx.revalidate();assert.equal(request[1],'range');assert.equal(request[4],true,'recovery bypasses cached client responses');assert.deepEqual(Array.from(h.env.failures,e=>e.scope),['catalog']);assert.equal(h.writes.length,3);assert.deepEqual(h.command,{error:true,message:'write requires reconciliation'});});
test('late old-period response cannot apply data or remove a new-period error',async()=>{const h=harness();let resolve;h.env.readSurface=()=>new Promise(r=>{resolve=r;});const old=h.ctx.refresh();h.env.visibleQueryRef.current={...h.env.visibleQueryRef.current,startDate:'2026-05-01'};resolve({marker:'old'});await old;assert.equal(h.writes.length,0);});
test('late revalidation after search/page changes cannot replace current filtered results',async()=>{const h=harness();let resolve;h.env.readSurface=()=>new Promise(r=>{resolve=r;});const old=h.ctx.revalidate();h.env.visibleQueryRef.current={...h.env.visibleQueryRef.current,search:'new',page:2};resolve({marker:'old'});await old;assert.equal(h.writes.length,0);});


test('completion of an older foreground read does not clear loading for a newer overlapping read',async()=>{
 const h=harness(),resolvers=[];h.env.readSurface=()=>new Promise(r=>resolvers.push(r));
 const first=h.ctx.refresh();const second=h.ctx.refresh();assert.equal(h.env.pending,2);
 resolvers[0]({marker:'older'});await first;assert.equal(h.env.pending,1);assert.equal(h.writes.length,0);
 resolvers[1]({marker:'current'});await second;assert.equal(h.env.pending,0);assert.equal(h.writes[0][1].marker,'current');assert.equal(h.command.error,true);
});

test('actual page-change handler accepts page2 after the visible page intent commits',async()=>{
 const h=harness();h.env.setTxPage=value=>{h.env.txPage=value;h.env.visibleQueryRef.current={...h.env.visibleQueryRef.current,page:value};};
 let resolve;h.env.readSurface=()=>new Promise(done=>{resolve=done;});
 let loading;h.env.loadTransactionPageRef.current=(...args)=>{loading=h.ctx.loadTransactionPage(...args);return loading;};
 h.ctx.changeTransactionPage(2);assert.equal(h.env.txPage,2);
 resolve({transactions:[],page:2,marker:'page2'});await loading;
 assert.equal(h.writes.at(-1)[1].marker,'page2');assert.equal(h.env.pending,0);
});

test('cache-version change on a later page commits page1 intent before fenced reload',async()=>{
 const h=harness();h.env.txPage=2;h.env.visibleQueryRef.current.page=2;h.env.transactions={cacheVersion:'old'};
 h.env.setTxPage=value=>{h.env.txPage=value;h.env.visibleQueryRef.current={...h.env.visibleQueryRef.current,page:value};};
 const requests=[];h.env.readSurface=async(_year,_scope,params)=>{requests.push(params.page);return {transactions:[],cacheVersion:'new',page:Number(params.page),marker:'new-page-'+params.page};};
 await h.ctx.loadTransactionPage('transactions',2,'','');await Promise.resolve();await Promise.resolve();
 assert.deepEqual(requests,['2','1']);assert.equal(h.env.txPage,1);assert.equal(h.writes.at(-1)[1].marker,'new-page-1');assert.equal(h.env.pending,0);
});


test('month-to-date refresh, page and background requests all keep the visible cutoff despite a stale selectedMonth', async()=>{
 const h=harness(),requests=[];
 Object.assign(h.env,{period:'thisMonth',startDate:'2026-12-01',endDate:'2026-12-11',transactions:{selectedMonth:'2026-11'},readInput:{...h.env.readInput,startDate:'2026-12-01'}});
 h.env.visibleQueryRef.current={...h.env.visibleQueryRef.current,startDate:'2026-12-01'};
 h.env.readSurface=async(_year,surface,params)=>{requests.push({surface,...params});return {transactions:[],page:1};};
 await h.ctx.refresh();await h.ctx.loadTransactionPage('transactions',1,'','');await h.ctx.revalidate();
 for(const r of requests){assert.equal(r.startDate,'2026-12-01');assert.equal(r.endDate,'2026-12-11');assert.equal(r.month,undefined);assert.equal(r.pageSize,'50');}
 assert.equal(requests.length,3);
});

test('shared range preset uses date bounds until month-end, preserves a complete-month fast path, and is consistent across tabs', async()=>{
 const h=harness(),requests=[];
 h.env.readSurface=async(_year,_surface,params)=>{requests.push({...params});return {overview:{},transactions:{page:1},loans:{}};};
 await h.ctx.loadSharedRange({start:'2026-12-01',end:'2026-12-11'});
 assert.equal(requests[0].startDate,'2026-12-01');assert.equal(requests[0].endDate,'2026-12-11');assert.equal(requests[0].month,undefined);
 await h.ctx.loadSharedRange({start:'2026-11-01',end:'2026-11-30'});
 assert.equal(requests[1].month,'2026-11');assert.equal(requests[1].startDate,undefined);
 for(const view of ['overview','loans']){h.env.startDate='2026-12-01';h.env.endDate='2026-12-11';await h.ctx.refresh(view);}
 for(const r of requests.slice(2)){assert.equal(r.startDate,'2026-12-01');assert.equal(r.endDate,'2026-12-11');assert.equal(r.month,undefined);}
});

test('automatic debt refresh preserves page, partner and search, then follows a clamped last page', async () => {
  const h = harness();
  const pages = [];
  h.env.setTxPage = page => pages.push(page);
  h.env.visibleQueryRef.current = { ...h.env.visibleQueryRef.current, tab: 'debts', partner: 'QA', search: 'test', page: 3 };
  let page = 3;
  h.env.readSurface = async (year, view, params, force, bypass) => {
    assert.equal(year, '2026');
    assert.equal(view, 'transactions');
    assert.equal(params.partner, 'QA');
    assert.equal(params.search, 'test');
    assert.equal(params.page, '3');
    assert.equal(params.transactionMode, 'debt');
    assert.equal(force, false);
    assert.equal(bypass, true);
    return { page };
  };
  assert.equal(await h.ctx.revalidate(), true);
  assert.deepEqual(pages, []);
  page = 2;
  assert.equal(await h.ctx.revalidate(), true);
  assert.deepEqual(pages, [2]);
  h.env.drawer = 'loan';
  assert.equal(await h.ctx.revalidate(), undefined);
  assert.equal(h.writes.length, 2);
});

test('reselecting the active financial tab keeps the loaded page, changing tabs starts at page one', () => {
  for (const tab of ['transactions', 'debts']) {
    const { env, ctx } = harness();
    env.tab = tab;
    env.txPage = 2;
    env.setTxPage = page => { env.txPage = page; };
    env.setTab = next => { env.tab = next; };
    ctx.switchTab(tab);
    assert.equal(env.txPage, 2);
    ctx.switchTab(tab === 'transactions' ? 'debts' : 'transactions');
    assert.notEqual(env.tab, tab);
    assert.equal(env.txPage, 1);
  }
});
