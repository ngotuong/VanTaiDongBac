// Separate Apps Script library. This scope must be identical in both projects.
// The handle and owner are private to one invocation, the script lock is shared.
var held_ = null;
function acquire(timeout) {
  if (held_) throw Error('FUND_GATE_REENTRY');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(Math.min(30000, Math.max(1, Number(timeout) || 1)))) return '';
  held_ = { lock: lock, token: Utilities.getUuid() };
  return held_.token;
}

function release(token) {
  if (!held_ || !token || token !== held_.token) throw Error('FUND_GATE_OWNER');
  held_.lock.releaseLock();
  held_ = null;
}

// One bounded snapshot per workbook, written only under the common lock.
// Never store cell values. A full reload covers earlier writes in the same
// month and domain. Readers have independent cursors and cannot delete signals.
function paymentKey_(book) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(book)) throw Error('FUND_GATE_BOOK');
  return 'PAYMENTS_V1_' + book;
}

function paymentState(book) {
  var raw = PropertiesService.getScriptProperties().getProperty(paymentKey_(book));
  return raw ? JSON.parse(raw) : { latest: {} };
}

function proof_(id) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, id, Utilities.Charset.UTF_8));
}

function preparePayment(book, id, month, cell) {
  if (!held_ || held_.payment) throw Error('FUND_GATE_OWNER');
  if (!/^[a-f0-9-]{36}$/i.test(id) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) ||
      !/^\d+:[1-9]\d*:(6|14|22)$/.test(cell)) throw Error('FUND_GATE_PAYMENT');
  var state = paymentState(book);
  // The original UUID stays in the bound ledger until confirmation.
  // Only that request can resume an interrupted metadata publication.
  var proof = proof_(id);
  if (state.pending && (state.pending.proof !== proof || state.pending.month !== month ||
      state.pending.cell !== cell)) return false;
  if (state.year && state.year !== month.slice(0, 4)) throw Error('FUND_GATE_YEAR');
  state.year = month.slice(0, 4);
  state.pending = { proof: proof, month: month, cell: cell };
  var key = paymentKey_(book);
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(state));
  held_.payment = { id: id, key: key, state: state };
  return true;
}

function confirmPayment(id) {
  var payment = held_ && held_.payment;
  if (!payment || payment.id !== id) throw Error('FUND_GATE_OWNER');
  var state = payment.state, event = state.pending;
  delete event.proof;
  event.id = id;
  event.at = Date.now();
  state.latest[event.month + (/:22$/.test(event.cell) ? ':debt' : ':loan')] = event;
  delete state.pending;
  PropertiesService.getScriptProperties().setProperty(payment.key, JSON.stringify(state));
  held_.payment = null;
}
