const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const exportsForTest={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('next-shell/lib/platform/cashflow-read-status.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:exportsForTest});
const {createCashflowReadStatus:create,cashflowReadIdentity:id}=exportsForTest;
const input={year:'2026',startDate:'2026-01-01',endDate:'2026-12-11',search:'',page:1};
test('retry retains same-query failure until a valid success, and late failure cannot resurrect it',()=>{const s=create(),a=s.begin('overview',id('overview',input));s.fail(a,'missing cache');const b=s.begin('overview',id('overview',input));assert.equal(s.list().length,1);s.succeed(b);s.fail(a,'late failure');assert.equal(s.list().length,0);});
test('old success cannot erase a newer failure of the same query',()=>{const s=create(),a=s.begin('transactions',id('transactions',input)),b=s.begin('transactions',id('transactions',input));s.fail(b,'new failure');s.succeed(a);assert.equal(s.list()[0].message,'new failure');});
test('success of a different surface does not clear range/catalog or command errors',()=>{const s=create();for(const scope of ['range','catalog'])s.fail(s.begin(scope,id(scope,input)),scope+' error');const t=s.begin('loans',id('loans',input));s.succeed(t);assert.equal(s.list().length,2);const commandError={message:'source requires reconciliation'};s.succeed(t);assert.equal(commandError.message,'source requires reconciliation');});
test('new date query replaces the old failure without changing other surfaces',()=>{const s=create();s.fail(s.begin('range',id('range',input)),'old date');s.fail(s.begin('catalog',id('catalog',input)),'catalog');s.begin('range',id('range',{...input,startDate:'2026-05-01'}));assert.equal(s.list().length,1);assert.equal(s.list()[0].scope,'catalog');});
test('request identity includes year, period, search, page, partner and catalog group as appropriate',()=>{for(const [scope,patch]of [['overview',{year:'2027'}],['range',{startDate:'2026-05-01'}],['transactions',{search:'new'}],['transactions',{page:2}],['debts',{partner:'new'}],['catalog',{group:'partners'}]])assert.notEqual(id(scope,input).key,id(scope,{...input,...patch}).key);assert.equal(id('catalog',input).key,id('catalog',{...input,startDate:'2027-01-01'}).key);});


test('complete range success resolves older covered errors and fences older reads, but preserves newer failures',()=>{
 const s=create(),overview=id('overview',input),tx=id('transactions',input);
 s.fail(s.begin('overview',overview),'old overview failure');const oldTx=s.begin('transactions',tx);
 const range=s.begin('range',id('range',input));s.fail(range,'range failed');
 const newer=s.begin('loans',id('loans',input));s.fail(newer,'newer loan failure');
 s.succeed(range,[{scope:'overview',identity:overview},{scope:'transactions',identity:tx},{scope:'loans',identity:id('loans',input)}]);
 assert.equal(s.current(oldTx),false);assert.equal(s.list().length,1);assert.equal(s.list()[0].message,'newer loan failure');
});

test('covered success does not erase an error for another search or period',()=>{
 const s=create(),other=id('transactions',{...input,search:'another search'});s.fail(s.begin('transactions',other),'other query failed');
 const range=s.begin('range',id('range',input));s.succeed(range,[{scope:'transactions',identity:id('transactions',input)}]);
 assert.equal(s.list()[0].message,'other query failed');
});

test('Fund4.1: overlapping edits fence late responses until both jobs finish, while catalog remains readable', () => {
  const s = create();
  const begin = scope => s.begin(scope, id(scope, input));
  const first = begin('transactions');
  s.trackWrite('a', 'pending');
  s.trackWrite('b', 'processing');
  assert.equal(s.current(first), false);
  assert.equal(s.current(begin('catalog')), true);
  s.trackWrite('a', 'synced');
  const during = begin('range');
  assert.equal(s.current(during), false);
  s.trackWrite('b', 'failed');
  assert.equal(s.current(during), false);
  assert.equal(s.current(begin('transactions')), true);
});

test('returning to a financial tab hides old numbers until a fresh response, ignoring earlier replies',()=>{
  for (const scope of ['overview','loans','transactions','debts']) {
    const s=create(), key=id(scope,input);
    s.seed(scope,key);
    const stale=s.begin(scope,key);
    s.reenter(scope);
    s.succeed(stale);
    assert.equal(s.view(scope,key),'idle');
    const latest=s.begin(scope,key);
    assert.equal(s.view(scope,key),'loading');
    s.fail(latest,'timeout');
    assert.equal(s.view(scope,key),'error');
    s.succeed(s.begin(scope,key));
    assert.equal(s.view(scope,key),'ready');
    s.trackWrite('job','processing');
    s.reenter(scope);
    assert.equal(s.view(scope,key),'ready');
  }
});
