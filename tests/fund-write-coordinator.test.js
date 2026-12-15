const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {randomUUID} = require('node:crypto');
const read = path => fs.readFileSync(path, 'utf8');

function mutex() {
  let held = false;
  return {
    tryLock() { if (held) return false; held = true; return true; },
    releaseLock() { assert(held); held = false; },
    held() { return held; }
  };
}
function client(shared, flush = () => {}) {
  const local = mutex();
  const lib = vm.createContext({LockService: {getScriptLock: () => shared}, Utilities: {getUuid: randomUUID}});
  vm.runInContext(read('scripts/fund-write-gate/Code.js'), lib);
  const ctx = vm.createContext({
    Date, Session: { getScriptTimeZone: () => 'Asia/Saigon' },
    Utilities: { formatDate: (_, zone) => zone.startsWith('Asia/') ? '+0700' : '-0800' },
    FundWriteGate: lib, SpreadsheetApp: {flush},
    PropertiesService: {getScriptProperties: () => ({getProperty: () => 'true'})},
    LockService: {getScriptLock: () => local, getDocumentLock: () => local}
  });
  vm.runInContext(read('FundWriteCoordinator.gs'), ctx);
  const service = read('FundService.gs');
  vm.runInContext(service.slice(service.indexOf('  function fundWriterLock_'),service.indexOf('  function addFundLoan(')),ctx);
  vm.runInContext(read('scripts/fund-bound-qa/onEdit.js'),ctx);
  return {lock: () => ctx.fundWriterLock_({getSpreadsheetTimeZone: () => 'Asia/Ho_Chi_Minh'}), local, ctx, lib};
}

for (const first of ['sheet', 'web']) {
  test('race at the final write: ' + first + ' wins, timeout then retry preserves both rows', () => {
    const shared = mutex(), a = client(shared), b = client(shared);
    const rows = [];
    const winner = a.lock();
    winner.waitLock(100);
    try {
      const pos = rows.length;
      const other = b.lock();
      assert.throws(() => other.waitLock(100), /Chưa ghi/);
      assert(!b.local.held());
      rows[pos] = first === 'sheet' ? 170 : 90;
    } finally { winner.releaseLock(); }
    const retry = b.lock();
    retry.waitLock(100);
    try { rows.push(first === 'sheet' ? 90 : 170); } finally { retry.releaseLock(); }
    assert.deepEqual(rows.sort((x,y) => x-y), [90,170]);
    assert(!shared.held());
  });
}

test('real checkbox handler refuses a concurrent web owner before reading or writing rows', () => {
  const shared = mutex(), web = client(shared), sheet = client(shared);
  const lock = web.lock(), messages = [], reset = [];
  lock.waitLock(100);
  try {
    sheet.ctx.handleLoanPayment_({toast: text => messages.push(text)}, {
      getRange(r,c) { assert.equal(r,9); assert.equal(c,14); return {setValue: value => reset.push(value)}; }
    }, {}, {getRow: () => 9});
    assert.deepEqual(reset,[false]);
    assert.match(messages[0],/đang được xử lý/);
    assert(shared.held());
  } finally { lock.releaseLock(); }
});

test('flush under shared lock, release both locks even on failure', () => {
  const shared = mutex(), a = client(shared, () => {
    assert(shared.held() && a.local.held());
    throw Error('flush lost');
  });
  const lock = a.lock();
  lock.waitLock(100);
  assert.throws(() => a.lib.release('foreign'), /OWNER/);
  assert(shared.held());
  assert.throws(() => lock.releaseLock(), /flush lost/);
  assert(!shared.held() && !a.local.held());
});

test('missing required library or failed acquisition never admits the write', () => {
  const a = client(mutex());
  delete a.ctx.FundWriteGate;
  assert.throws(() => a.lock(), /Dừng ghi/);
  a.ctx.FundWriteGate = {acquire() { throw Error('offline'); }, release() {}};
  assert.throws(() => a.lock().waitLock(500), /offline/);
  assert(!a.local.held());
});

test('web writes and payment form entry points participate before target selection', () => {
  const web = read('FundService.gs');
  for (const name of ['addFundLoan','addFundLoanPayment','addFundTransactions','prepareFundTransactionVouchers',
    'addFundDebtPayment','updateFundTransaction','deleteFundTransaction']) {
    const body = web.split('  function ' + name + '(')[1].split('\n  function ')[0];
    assert.match(body,/fundWriterLock_\(ss\)[\s\S]*waitLock[\s\S]*finally[\s\S]*releaseLock/);
  }
  for (const [path,name] of [['onEdit','handleLoanPayment_'],['onEdit','handleReceivablePayment_'],['loanAllocation','confirmLoanAllocation_']]) {
    const body = read('scripts/fund-bound-qa/' + path + '.js').split('function ' + name + '(')[1].split('\nfunction ')[0];
    assert.match(body,/coordinatedFundLock_[\s\S]*tryLock[\s\S]*getNext[\s\S]*finally[\s\S]*releaseLock/);
  }
});

test('reject mismatched business timezone before either client writes', () => {
  const shared = mutex(), a = client(shared);
  assert.throws(() => a.ctx.fundWriterLock_({getSpreadsheetTimeZone: () => 'America/Los_Angeles'}), /Múi giờ/);
  a.ctx.Session.getScriptTimeZone = () => 'America/New_York';
  assert.throws(() => a.lock(), /Múi giờ/);
  assert(!shared.held() && !a.local.held());
});
