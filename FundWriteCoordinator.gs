// The payment forms and dated web writes use Vietnamese business days.
// Accept equivalent aliases, including Asia/Saigon and Asia/Ho_Chi_Minh.
function assertFundWriteZone_(spreadsheet) {
  var instant = new Date();
  var zones = [spreadsheet.getSpreadsheetTimeZone(), Session.getScriptTimeZone()];
  if (!zones.every(function (zone) {
    return zone && Utilities.formatDate(instant, zone, 'Z') === '+0700';
  })) throw Error('Múi giờ của bảng hoặc mã xử lý không khớp giờ Việt Nam. Chưa ghi giao dịch.');
}

// Included verbatim in both participating projects. Acquire the existing local
// lock first. The library never calls back into either client.
function coordinatedFundLock_(local, gate) {
  if (!gate || typeof gate.acquire !== 'function' || typeof gate.release !== 'function') {
    throw Error('Thiếu thư viện điều phối ghi Quỹ. Dừng ghi.');
  }
  var token = '';
  function enter(timeout) {
    if (token) throw Error('FUND_GATE_REENTRY');
    var deadline = Date.now() + timeout;
    if (!local.tryLock(timeout)) return false;
    try {
      var remaining = deadline - Date.now();
      if (remaining > 0) token = gate.acquire(remaining);
      return !!token;
    } finally {
      if (!token) local.releaseLock();
    }
  }
  return {
    tryLock: enter,
    waitLock: function (timeout) {
      if (!enter(timeout)) throw Error('Quỹ đang ghi giao dịch khác. Chưa ghi, vui lòng thử lại.');
    },
    releaseLock: function () {
      if (!token) throw Error('FUND_GATE_OWNER');
      var owner = token;
      token = '';
      try {
        // Commit pending Sheet writes while the other project is still excluded.
        SpreadsheetApp.flush();
      } finally {
        try { gate.release(owner); } finally { local.releaseLock(); }
      }
    }
  };
}
