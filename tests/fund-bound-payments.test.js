const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function fixture() {
  const data = {};
  const context = vm.createContext({
    Date,
    SpreadsheetApp: { flush() {} },
    PropertiesService: { getDocumentProperties: () => ({
      getProperty: k => data[k], setProperties: o => Object.assign(data, o)
    }) },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      getUuid: crypto.randomUUID, DigestAlgorithm: {}, Charset: {},
      computeDigest: (_, s) => crypto.createHash('sha256').update(s).digest(),
      base64EncodeWebSafe: b => b.toString('base64url')
    }
  });
  for (const name of ['onEdit', 'loanAllocation']) {
    vm.runInContext(fs.readFileSync('scripts/fund-bound-qa/' + name + '.js', 'utf8'), context);
  }
  return context;
}

test('bound payments reject replay across an intervening payment and accept a new draft', () => {
  const c = fixture();
  c.beginPayment_('debt:19', ['A', 120], 2)();
  c.beginPayment_('debt:20', ['B', 100], 3)();
  assert.throws(() => c.beginPayment_('debt:22', ['A', 120], 4), /Không ghi trùng/);
  c.markPaymentDraft_({ range: {
    getNumRows: () => 1, getNumColumns: () => 1, getSheet: () => ({ getName: () => 'BC_THUCHI' }),
    getColumn: () => 17, getRow: () => 19, getValue: () => new Date()
  } });
  c.beginPayment_('debt:19', ['A', 120], 4)();
  assert.throws(() => c.beginPayment_('debt:19', ['A', 120], 5), /Không ghi trùng/);
});

for (const mode of ['partial', 'competing', 'formula', 'timeout']) {
  test('loan payment preserves uncertain data and blocks retry after ' + mode, () => {
    const c = fixture();
    const row = ['V', new Date(), 'Trả nợ', '', 'QA', 100, '', '', '', '', 'QA', false];
    let values = Array(12).fill(''), attempts = 0;
    const sheet = { getRange: () => ({
      getFormula: () => '=ARRAYFORMULA(A2:A)', getNotes: () => [['']],
      createDeveloperMetadataFinder() { return { withKey(){return this;}, onIntersectingLocations(){return this;}, find(){return [];} }; },
      getValues: () => [values],
      getFormulas: () => [values.map((_, i) => mode === 'formula' && attempts && i === 5 ? '=100' : '')],
      setValues(matrix) {
        attempts++;
        values = matrix[0].slice();
        if (mode === 'timeout') throw Error('timeout');
        if (mode === 'partial') values[1] = '';
        if (mode === 'competing') values[4] = 'Another user';
      }
    }) };
    assert.throws(() => c.writeLoanPayments_(sheet, 5, [row], 'loan:9'), /đối chiếu/);
    assert.equal(values[4], mode === 'competing' ? 'Another user' : 'QA');
    assert.throws(() => c.beginPayment_('loan:9', [row], 6), /đối chiếu/);
    assert.equal(attempts, 1);
  });
}

test('draft receipt survives short-window expiry and refuses changed payload on retry', () => {
  const c = fixture();
  const store = c.PropertiesService.getDocumentProperties();
  const draft = JSON.stringify({'loan:9': {id: crypto.randomUUID(), at: Date.now()}});
  store.setProperties({F53_DRAFT:draft});
  c.beginPayment_('loan:9', [['A',170]], 5)();
  store.setProperties({F53_DRAFT:draft,F53_PAYMENTS:'[]'});
  assert.throws(() => c.beginPayment_('loan:9', [['A',170]], 6), /Không ghi trùng/);
  assert.throws(() => c.beginPayment_('loan:9', [['A',120]], 6), /đổi nội dung/);
});

test('pending inventory identifies the original range without exposing payload', () => {
  const c = fixture();
  c.beginPayment_('allocation', [['Private',90],['Other',170]], 502);
  const [record] = c.pendingFundPayments_();
  assert.equal(record.row,502);
  assert.equal(record.count,2);
  assert.equal(record.form,'allocation');
  assert(!JSON.stringify(record).includes('Private'));
});

for (const slot of ['loan:9','allocation','debt:19']) {
  test('interrupted '+slot+' confirms the exact original rows only, without a second append',()=>{
    const c=fixture(),book='synthetic-book-recovery',data={};
    const gate=vm.createContext({
      Utilities:c.Utilities,
      LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
      PropertiesService:{getScriptProperties:()=>({getProperty:k=>data[k],setProperty:(k,v)=>{data[k]=v;}})}
    });
    vm.runInContext(fs.readFileSync('scripts/fund-write-gate/Code.js','utf8'),gate);
    vm.runInContext(fs.readFileSync('FundWriteCoordinator.gs','utf8'),c);
    c.FundWriteGate=gate;
    c.Session={getScriptTimeZone:()=>'Asia/Saigon'};
    c.Utilities.formatDate=(date,zone,fmt)=>fmt==='Z'?'+0700':'2026-12';
    const props=c.PropertiesService.getDocumentProperties();
    props.setProperties({FUND_PAYMENT_BINDING_V1:JSON.stringify({book,year:'2026'})});
    const rows=[['QA',new Date('2026-12-12T05:00:00Z'),'Trả nợ','','Partner',170,'','','','','',false]];
    if(slot==='allocation')rows.push([...rows[0]]);
    let formula=false;
    const ss={getId:()=>book,getSpreadsheetTimeZone:()=>'Asia/Bangkok',
      getSheetByName:name=>{
        assert.equal(name,slot==='debt:19'?'NHAP_THUCHI':'NHAP_VAY');
        return {getRange:(row,col,count,width)=>{
          assert.deepEqual([row,col,count,width],[2,1,rows.length,12]);
          return {getValues:()=>rows.map(r=>r.slice()),getFormulas:()=>rows.map(()=>Array(12).fill(formula?'=170':''))};
        }};
      }};
    const form={getParent:()=>ss,getSheetId:()=>7};
    const payload=slot==='debt:19'?rows[0]:rows;
    const token=gate.acquire(1000);
    c.beginPayment_(slot,payload,2,form);
    gate.release(token);
    const id=c.pendingFundPayments_()[0].id;
    assert(!JSON.stringify(data).includes('Partner'));
    rows[0][5]=171;
    assert.throws(()=>c.reconcilePaymentSignal_(ss,id),/chưa khớp/);
    rows[0][5]=170;formula=true;
    assert.throws(()=>c.reconcilePaymentSignal_(ss,id),/đối chiếu/);
    formula=false;
    assert.equal(c.reconcilePaymentSignal_(ss,id),true);
    assert.equal(c.pendingFundPayments_().length,0);
    assert.equal(Object.values(gate.paymentState(book).latest)[0].id,id);
    assert.throws(()=>c.reconcilePaymentSignal_(ss,id),/Không có/);
    assert.throws(()=>c.beginPayment_(slot,payload,5,form),/Không ghi trùng/);
  });
}

test('wrong bound workbook or year is rejected before reserving a payment',()=>{
  const c=fixture();
  c.Utilities.formatDate=()=> '2026-12';
  for (const [book,year] of [['other','2026'],['qa','2027']]) {
    c.PropertiesService.getDocumentProperties().setProperties({FUND_PAYMENT_BINDING_V1:JSON.stringify({book,year})});
    assert.throws(()=>c.beginPayment_('loan:9',[['QA',new Date()]],2,{getParent:()=>({getId:()=>'qa'})}),/Sai tệp/);
    assert.equal(c.pendingFundPayments_().length,0);
  }
});
