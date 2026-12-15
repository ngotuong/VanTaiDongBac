function onEdit(e) {
  markPaymentDraft_(e);
  if (handleDashboardEdit_(e)) return;
  if (handleLoanAllocationEdit_(e)) return;
  if (handleReceivablePaymentEdit_(e)) return;
  if (handleLoanPaymentEdit_(e)) return;

  var app =SpreadsheetApp;
  var ui = app.getUi();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var thuchi = ss.getSheetByName("NHAP_THUCHI");
  var caidat = ss.getSheetByName("CAIDAT");
  var tongquan = ss.getSheetByName("BC_THUCHI");
  var tqvay = ss.getSheetByName("BC_VAY");
  var vay = ss.getSheetByName("NHAP_VAY");
  var inphieu = ss.getSheetByName("INPHIEU");
  // Always use the cell that raised the edit event. getActiveCell() can point
  // somewhere else if the user moves immediately after ticking a checkbox.
  var activeCell = e && e.range ? e.range : ss.getActiveCell();
  fillMissingTransactionIds_(e);
  
  if(activeCell.getA1Notation() == "K2"  && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI' || activeCell.getA1Notation() == "M2"  && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
    tongquan.getRangeList(["C3:E3", "G3:J3"]).setValue(false);
  } 
  
  //===================================================================THU CHI - CÔNG NỢ =================================================================================
  //CHỈ NHẬP THU HOẶC CHI
  if(activeCell.getColumn() == 3 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
    var r = activeCell.getRow();
    thuchi.getRange(r,4).clearDataValidations().clearContent();
    thuchi.getRange(r,4).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Chỉ nhập THU hoặc CHI')
      .requireValueInRange(tongquan.getRange('O1:O2'), false)
      .build());
  }else if(activeCell.getColumn() == 3 && activeCell.getRow() >= 2 && activeCell.getValue() == "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
     var r = activeCell.getRow();
    thuchi.getRange(r,4).clearDataValidations().clearContent();
    thuchi.getRange(r,4).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Chỉ chọn trong danh sách')
      .requireValueInRange(caidat.getRange('H3:H38'), true)
      .build());
  }
  
  
    if(activeCell.getColumn() == 4 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
    var r = activeCell.getRow();
    thuchi.getRange(r,3).clearDataValidations().clearContent();
    thuchi.getRange(r,3).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Chỉ nhập THU hoặc CHI')
      .requireValueInRange(tongquan.getRange('O1:O2'), false)
      .build());
  }else if(activeCell.getColumn() == 4 && activeCell.getRow() >= 2 && activeCell.getValue() == "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
     var r = activeCell.getRow();
    thuchi.getRange(r,3).clearDataValidations().clearContent();
    thuchi.getRange(r,3).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Chỉ chọn trong danh sách')
      .requireValueInRange(caidat.getRange('E3:E13'), true)
      .build());
  }
  
  
  
  
  //XÓA MÃ CHỨNG TỪ KHI XÓA NGÀY Ở DÒNG CHƯA NHẬP SỐ TIỀN
  if(activeCell.getColumn() == 2 && activeCell.getRow() >= 2 && activeCell.getValue() == "" && thuchi.getRange(activeCell.getRow(), 6).getValue() == "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
  var r = activeCell.getRow();
  thuchi.getRange(r, 1).clearContent();
  // N is workbook-owned.
  }
  
  //KIỂM TRA ĐẦY ĐỦ THÔNG TIN
  if(activeCell.getColumn() == 6 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
  
    if(thuchi.getRange(activeCell.getRow(), 2).getValue() == ""){
    showEditWarning_(ss, "Nhập ngày trước (Nhập lần lượt)");
    thuchi.getRange(activeCell.getRow(), 6).clearContent();
    
    }
  }
  
  if(activeCell.getColumn() == 6 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){  
    if(thuchi.getRange(activeCell.getRow(), 3).getValue() == "" && thuchi.getRange(activeCell.getRow(), 4).getValue() == ""){
    showEditWarning_(ss, "Chưa nhập mục Thu/ mục Chi");
    thuchi.getRange(activeCell.getRow(), 6).clearContent();
    }
  }
   
  //KIỂM TRA CÓ CÔNG NỢ
  if(activeCell.getColumn() == 17 && activeCell.getRow() >= 19 && activeCell.getValue() > 0 && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
    if(tongquan.getRange(activeCell.getRow(), 15).getValue() == ""){
    showEditWarning_(ss, "Không có công nợ của mã này");
    activeCell.clearContent();
    }
  }
  
  //KIỂM TRA ĐỐI TÁC VÀ TẠO CÔNG THỨC TÍNH CÔNG NỢ
  if(activeCell.getColumn() == 10 && activeCell.getRow() >= 2 && activeCell.getValue() == "Có" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
    
    if(thuchi.getRange(activeCell.getRow(), 8).getValue() == ""){
    showEditWarning_(ss, "Chưa nhập tên Đối tác/ Khách hàng");
    thuchi.getRange(activeCell.getRow(), 10).clearContent();
    } else {
      var r = activeCell.getRow();
      var cell = "A"+r
      
      var allProtections = thuchi.getProtections(SpreadsheetApp.ProtectionType.RANGE);
      var matchingProtections = allProtections.filter(function(existingProtection) {
      return existingProtection.getRange().getA1Notation().slice(0,2) == 'J1';
      });
      var protection = matchingProtections[0];
      // The warning-only protection may have been intentionally removed.
      if (protection) protection.setRange(thuchi.getRange('J1:J'+r));
      
     
      
      thuchi.getRange(r, 13).setFormula('=IF(SUMIFS(F:F;A:A;'+cell+';J:J;"Có")-SUMIFS(F:F;A:A;'+cell+';J:J;"="&"")<=0;0;SUMIFS(F:F;A:A;'+cell+';J:J;"Có")-SUMIFS(F:F;A:A;'+cell+';J:J;"="&""))');
    }
  
  }else if(activeCell.getColumn() == 10 && activeCell.getRow() >= 4 && activeCell.getValue() == "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_THUCHI'){
      thuchi.getRange(activeCell.getRow(),13).clearContent();
  }
  
  //TẠO FORM CẬP NHẬT CÔNG NỢ
  if(activeCell.getColumn() == 17 && activeCell.getRow() >= 19 && activeCell.getValue() > 0 && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
    
       
      tongquan.getRange(activeCell.getRow(), 17, 1, 6).setBackground('#ffff00');
      //tongquan.getRange(activeCell.getRow(), 19, 1, 5).setBorder(true, true, true, true, true, true, '#999999', SpreadsheetApp.BorderStyle.SOLID);
      tongquan.getRange(activeCell.getRow(),18).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Tích vào hộp kiểm')
      .requireCheckbox()
      .build());
      tongquan.getRange(activeCell.getRow(),21).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Chỉ chọn trong danh sách')
      .requireValueInRange(caidat.getRange('O3:O'), true)
      .build());
      tongquan.getRange(activeCell.getRow(),22).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Tích vào hộp kiểm')
      .requireCheckbox()
      .build());

  } else if(activeCell.getColumn() == 17 && activeCell.getRow() >= 19 && activeCell.getValue() =="" && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
      tongquan.getRange(activeCell.getRow(), 17, 1, 5).setBackground(null);
      tongquan.getRange(activeCell.getRow(), 22).setBackground('#d9ead3');
      //tongquan.getRange(activeCell.getRow(), 19, 1, 5).setBorder(false, null, false, null, null, null);
      tongquan.getRange(activeCell.getRow(),18, 1, 5).clearDataValidations().clearContent();
  }
  
  // NẾU TẤT TOÁN
  if(activeCell.getColumn() == 18 && activeCell.getRow() >= 19 && activeCell.getValue()== true && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
  tongquan.getRange(activeCell.getRow(),19).clearContent().setBackground(null);
    
  }else if(activeCell.getColumn() == 18 && activeCell.getRow() >= 19 && activeCell.getValue()== false && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
  tongquan.getRange(activeCell.getRow(),19).setBackground('#ffff00');
  }
  
  
  
  // Thanh toán công nợ được xử lý sớm bằng handleReceivablePaymentEdit_(e)
  // để luôn dùng đúng ô phát sinh sự kiện và có lock/chống ghi trùng.

  //=================================================================== KHOẢN VAY =================================================================================
  
  //XÓA MÃ VAY KHI XÓA NGÀY Ở DÒNG CHƯA NHẬP SỐ TIỀN
  if(activeCell.getColumn() == 2 && activeCell.getRow() >= 2 && activeCell.getValue() == "" && vay.getRange(activeCell.getRow(), 6).getValue() == "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_VAY'){
  var r = activeCell.getRow();
  // N is workbook-owned.
  vay.getRange(r, 1).clearContent();
  }
  
  
  //KIỂM TRA MÃ VAY
  if(activeCell.getColumn() == 9 && activeCell.getRow() >= 6 && activeCell.getValue() > 0 && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
    if(getVayLoanId_(tqvay, activeCell.getRow()) == ""){
    showEditWarning_(ss, "Không có mã vay");
    tqvay.getRange(activeCell.getRow(), 9).clearContent();
    }
  }
  //KIỂM TRA ĐẦY ĐỦ THÔNG TIN
  if(activeCell.getColumn() == 6 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_VAY'){
  
    if(vay.getRange(activeCell.getRow(), 2).getValue() == ""){
    showEditWarning_(ss, "Nhập ngày trước (Nhập lần lượt)");
    vay.getRange(activeCell.getRow(), 6).clearContent();
    
    }
  }
  
  if(activeCell.getColumn() == 6 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_VAY'){
  
    if(vay.getRange(activeCell.getRow(), 3).getValue() == ""){
    showEditWarning_(ss, "Chưa nhập [ Loại ]");
    vay.getRange(activeCell.getRow(), 6).clearContent();
    
    }
  }
  
  if(activeCell.getColumn() == 6 && activeCell.getRow() >= 2 && activeCell.getValue() != "" && SpreadsheetApp.getActiveSheet().getName() == 'NHAP_VAY'){
  
    if(vay.getRange(activeCell.getRow(), 5).getValue() == ""){
    showEditWarning_(ss, "Chưa nhập [ Đối tác ]");
    vay.getRange(activeCell.getRow(), 6).clearContent();
    
    }
  }
  

//TẠO FORM CẬP NHẬT KHOẢN VAY
  if(activeCell.getColumn() == 9 && activeCell.getRow() >= 6 && activeCell.getValue() > 0 && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
    
       
      tqvay.getRange(activeCell.getRow(), 9, 1, 7).setBackground('#ffff00');
      //tongquan.getRange(activeCell.getRow(), 19, 1, 5).setBorder(true, true, true, true, true, true, '#999999', SpreadsheetApp.BorderStyle.SOLID);
      tqvay.getRange(activeCell.getRow(),10).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Chỉ chọn trong danh sách')
      .requireValueInList(['Trả lãi', 'Trả nợ'], true)
      .build());
      tqvay.getRange(activeCell.getRow(),11).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Tích vào hộp kiểm')
      .requireCheckbox()
      .build());
      tqvay.getRange(activeCell.getRow(),14).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Tích vào hộp kiểm')
      .requireCheckbox()
      .build());
      tqvay.getRange(activeCell.getRow(),15).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Tích nếu giao dịch không làm biến động Quỹ')
      .requireCheckbox()
      .build())
      .setValue(false);

  } else if(activeCell.getColumn() == 9 && activeCell.getRow() >= 6 && activeCell.getValue() =="" && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
      tqvay.getRange(activeCell.getRow(), 9, 1, 7).setBackground(null);
      tqvay.getRange(activeCell.getRow(), 14).setBackground('#d9ead3');
      //tongquan.getRange(activeCell.getRow(), 19, 1, 5).setBorder(false, null, false, null, null, null);
      tqvay.getRange(activeCell.getRow(),10, 1, 6).clearDataValidations().clearContent();
  }
  
  // TRẢ LÃI hoặc TRẢ NỢ (FORM)
  if(activeCell.getColumn() == 10 && activeCell.getRow() >= 6 && activeCell.getValue()== "Trả lãi" && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
  tqvay.getRange(activeCell.getRow(),11).clearDataValidations().clearContent().setBackground(null);
    
  }else if(activeCell.getColumn() == 10 && activeCell.getRow() >= 6 && activeCell.getValue() != "Trả lãi" && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
  tqvay.getRange(activeCell.getRow(),12).setBackground('#ffff00');
  tqvay.getRange(activeCell.getRow(),11).setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .setHelpText('Tích vào hộp kiểm')
      .requireCheckbox()
      .build())
      .setBackground('#ffff00');
  }
  
  if(activeCell.getColumn() == 11 && activeCell.getRow() >= 6 && activeCell.getValue()== true && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
  tqvay.getRange(activeCell.getRow(),12).clearContent().setBackground(null);
    
  }else if(activeCell.getColumn() == 11 && activeCell.getRow() >= 6 && activeCell.getValue()== false && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
  tqvay.getRange(activeCell.getRow(),12).setBackground('#ffff00');
  }



//THANH TOÁN NỢ / LÃI
  if(activeCell.getColumn() == 14 && activeCell.getRow() >= 6 && activeCell.getValue()== true && SpreadsheetApp.getActiveSheet().getName() == 'BC_VAY'){
    handleLoanPayment_(ss, tqvay, vay, activeCell);
    return;
   }


  
  //IN PHIẾU THU CHI
  
  
  if(activeCell.getColumn() == 2 && activeCell.getRow() >= 19 && activeCell.getValue()== true && SpreadsheetApp.getActiveSheet().getName() == 'BC_THUCHI'){
   var r = activeCell.getRow();
   activeCell.clearContent();
    
   var ngay = tongquan.getRange(r, 4).getDisplayValue();
   var ten = tongquan.getRange(r, 11).getValue();
   var noidung = tongquan.getRange(r, 12).getValue();
   var sotien = tongquan.getRange(r, 9).getValue();
   var nv = tongquan.getRange(r, 10).getValue();
   var ma = tongquan.getRange(r, 3).getValue();
    
    if(tongquan.getRange(r, 3).getValue() == ""){
    showEditWarning_(ss, 'Không có phiếu in')
    } else {
    var spreadsheet = SpreadsheetApp.getActive();
    spreadsheet.setActiveSheet(spreadsheet.getSheetByName('INPHIEU'), true);
    if(tongquan.getRange(r, 5).getValue() != ""){
    inphieu.getRange('E5').setValue('PHIẾU THU');
    inphieu.getRange('B10').setValue('Họ và tên người nộp tiền:');
    inphieu.getRange('B12').setValue('Lý do nộp:');
    } else if(tongquan.getRange(r, 7).getValue() != ""){
    inphieu.getRange('E5').setValue('PHIẾU CHI');
    inphieu.getRange('B10').setValue('Họ và tên người nhận tiền:');
    inphieu.getRange('B12').setValue('Lý do chi:');
    }
   
   inphieu.getRange('G6').setValue(ngay);
   inphieu.getRange('G7').setValue(ma);
   inphieu.getRange('E10').setValue(ten);
   inphieu.getRange('C12').setValue(noidung);
   inphieu.getRange('C13').setValue(sotien);
    
    }
  }
  
  
  
  
  
  
  
  
  
  
  
  
}

// All journal calls run inside the same document lock as the confirmation.
function markPaymentDraft_(e) {
  if (!e || !e.range || e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return;
  var range = e.range, name = range.getSheet().getName(), row = range.getRow(), col = range.getColumn();
  var key = name === 'BC_THUCHI' && row >= 19 && col === 17 ? 'debt:' + row :
    name === 'BC_VAY' && row >= 6 && col === 9 ? 'loan:' + row :
    name === 'PHANBO_VAY' && (range.getA1Notation() === 'L3' || range.getA1Notation() === 'B2') ? 'allocation' : '';
  if (!key || !range.getValue()) return;
  var lock = LockService.getDocumentLock() || LockService.getScriptLock();
  if (!lock.tryLock(3000)) return;
  try {
    var p = PropertiesService.getDocumentProperties();
    var drafts = JSON.parse(p.getProperty('F53_DRAFT') || '{}');
    Object.keys(drafts).forEach(function (k) {
      if (Date.now() - drafts[k].at > 86400000) delete drafts[k];
    });
    if (Object.keys(drafts).length < 64 || drafts[key]) {
      drafts[key] = { id: Utilities.getUuid(), at: Date.now() };
      p.setProperties({ F53_DRAFT: JSON.stringify(drafts) });
    }
  } finally { lock.releaseLock(); }
}

// Read-only inventory. An incomplete entry never authorizes a second append.
function pendingFundPayments_() {
  var store = PropertiesService.getDocumentProperties();
  return JSON.parse(store.getProperty('F53_PAYMENTS') || '[]')
    .filter(function (entry) { return !entry.done; })
    .map(function (entry) {
      return { id: entry.id, form: entry.slot || '', row: entry.row, count: entry.count || 1, at: entry.at };
    });
}

function paymentDigest_(slot, payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, JSON.stringify([slot.split(':')[0], payload]),
    Utilities.Charset.UTF_8));
}

function beginPayment_(slot, payload, row, form) {
  var p = PropertiesService.getDocumentProperties(), now = Date.now();
  var drafts = JSON.parse(p.getProperty('F53_DRAFT') || '{}');
  var draft = drafts[slot];
  var digest = paymentDigest_(slot, payload);
  // Retain receipts for a day even when the short duplicate window expires.
  // A lost response must not turn a retry of the same draft into a new write.
  var id = draft ? draft.id : Utilities.getUuid();
  var receiptKey = 'F531_RECEIPTS_' + id.charAt(0);
  var receipts = JSON.parse(p.getProperty(receiptKey) || '{}');
  Object.keys(receipts).forEach(function (key) {
    if (now - receipts[key].at > 86400000) delete receipts[key];
  });
  var receipt = receipts[id];
  if (receipt) {
    if (receipt.hash !== digest) throw Error('Cần đối chiếu dòng ' + receipt.row + '. Mã yêu cầu đã đổi nội dung.');
    throw Error('Giao dịch này đã được ghi trước đó. Không ghi trùng.');
  }
  var ledger = JSON.parse(p.getProperty('F53_PAYMENTS') || '[]').filter(function (r) {
    return !r.done || now - r.at < 600000;
  });
  var prior = ledger.find(function (r) {
    return (draft && r.id === draft.id) || (r.hash === digest && (!draft || !r.done));
  });
  if (prior) {
    if (!prior.done || prior.hash !== digest) throw Error('Cần đối chiếu dòng ' + prior.row + ' trước khi nhập lại.');
    throw Error('Giao dịch này đã được ghi trước đó. Không ghi trùng.');
  }
  var record = { id: id, slot: slot, count: slot.indexOf('debt:') === 0 ? 1 : payload.length,
    at: now, hash: digest, row: row, done: false };
  receipts[id] = { at: now, hash: digest, row: row };
  var receiptText = JSON.stringify(receipts);
  if (receiptText.length > 8000) throw Error('Nhật ký xác nhận đầy. Dừng trước khi ghi.');
  ledger.push(record);
  var encoded = JSON.stringify(ledger);
  if (encoded.length > 8000) throw Error('Nhật ký thanh toán đầy. Cần kiểm tra trước khi ghi.');
  var binding = p.getProperty('FUND_PAYMENT_BINDING_V1');
  if (binding) {
    var config = JSON.parse(binding);
    var book = form.getParent().getId();
    var debt = slot.indexOf('debt:') === 0;
    var date = (debt ? payload : payload[0])[1];
    var month = Utilities.formatDate(date, 'Asia/Ho_Chi_Minh', 'yyyy-MM');
    if (config.book !== book || config.year !== month.slice(0, 4)) throw Error('Sai tệp hoặc năm Quỹ. Dừng ghi.');
    var cell = form.getSheetId() + ':' + (slot === 'allocation' ? '4:6' : slot.split(':')[1] + (debt ? ':22' : ':14'));
  }
  p.setProperties({ F53_PAYMENTS: encoded });
  if (binding && FundWriteGate.preparePayment(book, id, month, cell) !== true) {
    // A different payment already owns the pending slot. No write attempted.
    ledger.pop();
    p.setProperties({ F53_PAYMENTS: JSON.stringify(ledger) });
    throw Error('Cần đối chiếu giao dịch Quỹ chưa xác nhận.');
  }
  return function () {
    // Called only after flush and row verification. A lost reply leaves the
    // local ledger pending, so a retry never writes the payment again.
    if (binding) FundWriteGate.confirmPayment(id);
    // Record first. A failure in the second update leaves a visible pending entry.
    var update = {};
    update[receiptKey] = receiptText;
    p.setProperties(update);
    record.done = true;
    delete drafts[slot];
    p.setProperties({ F53_PAYMENTS: JSON.stringify(ledger), F53_DRAFT: JSON.stringify(drafts) });
  };
}

// Private reconciliation, never appended to the web action registry. Recheck
// every financial cell under both locks. A mismatch needs manual review.
function reconcilePaymentSignal_(ss, id) {
  var lock = coordinatedFundLock_(LockService.getDocumentLock() || LockService.getScriptLock(), FundWriteGate);
  lock.waitLock(5000);
  try {
    assertFundWriteZone_(ss);
    var store = PropertiesService.getDocumentProperties();
    var binding = JSON.parse(store.getProperty('FUND_PAYMENT_BINDING_V1') || '{}');
    var book = ss.getId();
    if (binding.book !== book) throw Error('Sai tệp Quỹ.');
    var state = FundWriteGate.paymentState(book);
    var ledger = JSON.parse(store.getProperty('F53_PAYMENTS') || '[]');
    var record = ledger.find(function (r) { return r.id === id && !r.done; });
    if (!record || !state.pending || state.year !== binding.year) throw Error('Không có yêu cầu khớp.');
    var debt = record.slot.indexOf('debt:') === 0;
    var sheet = ss.getSheetByName(debt ? 'NHAP_THUCHI' : 'NHAP_VAY');
    var rows = sheet.getRange(record.row, 1, record.count, 12).getValues();
    if (debt) rows[0][10] = '';
    var payload = debt ? rows[0] : rows;
    if (paymentDigest_(record.slot, payload) !== record.hash ||
        Utilities.formatDate(rows[0][1], 'Asia/Ho_Chi_Minh', 'yyyy-MM') !== state.pending.month) {
      throw Error('Dữ liệu chưa khớp. Cần đối chiếu.');
    }
    verifyPayment_(sheet, record.row, rows, debt);
    var key = 'F531_RECEIPTS_' + id.charAt(0);
    var receipts = JSON.parse(store.getProperty(key) || '{}');
    receipts[id] = { at: Date.now(), hash: record.hash, row: record.row };
    var encoded = JSON.stringify(receipts);
    if (encoded.length > 8000) throw Error('Nhật ký xác nhận đầy.');
    if (FundWriteGate.preparePayment(book, id, state.pending.month, state.pending.cell) !== true) {
      throw Error('Mã yêu cầu không khớp.');
    }
    FundWriteGate.confirmPayment(id);
    var update = {};
    update[key] = encoded;
    store.setProperties(update);
    record.done = true;
    record.at = Date.now();
    store.setProperties({ F53_PAYMENTS: JSON.stringify(ledger) });
    return true;
  } finally { lock.releaseLock(); }
}

function checkPaymentTarget_(sheet, row, count, debt) {
  if (!/^\s*=\s*ARRAYFORMULA\s*\(/i.test(sheet.getRange('N2').getFormula())) throw Error('Kiểm tra công thức N2.');
  var range = sheet.getRange(row, 1, count, 12);
  var formulas = range.getFormulas(), notes = range.getNotes();
  var markers = range.createDeveloperMetadataFinder().withKey('FUND_WRITE_INTENT_V2')
    .onIntersectingLocations().find();
  if (markers.length) throw Error('Dòng đang có yêu cầu ghi web. Cần đối chiếu.');
  range.getValues().forEach(function (values, i) {
    if (notes[i][0] || values.some(function (v, j) {
      if (debt && j === 10) return false;
      return formulas[i][j] || (v !== '' && v !== null && !(j === 11 && v === false));
    })) throw Error('Dòng ' + (row + i) + ' có dữ liệu hoặc đang được giữ chỗ. Cần đối chiếu.');
  });
}

function verifyPayment_(sheet, start, expected, debt) {
  SpreadsheetApp.flush();
  var range = sheet.getRange(start, 1, expected.length, 12), formulas = range.getFormulas();
  range.getValues().forEach(function (row, i) {
    if (row.some(function (value, j) {
      if (debt && j === 10) return false;
      var want = expected[i][j];
      if (formulas[i][j]) return true;
      if (j === 1) return !isSameReceivableDate_(value, want);
      return j === 0 ? String(value) !== String(want) : value !== want;
    })) throw Error('Cần đối chiếu dòng ' + (start + i) + ' sau khi ghi.');
  });
}

function writeLoanPayments_(sheet, start, rows, slot, form) {
  checkPaymentTarget_(sheet, start, rows.length, false);
  var finish = beginPayment_(slot, rows, start, form);
  try {
    checkPaymentTarget_(sheet, start, rows.length, false);
    sheet.getRange(start, 1, rows.length, 12).setValues(rows.map(function (row) {
      return row.map(function (v) { return typeof v === 'string' && /^\s*=/.test(v) ? "'" + v : v; });
    }));
    verifyPayment_(sheet, start, rows, false);
    finish();
  } catch (error) {
    throw Error('Cần đối chiếu từ dòng ' + start + ' trước khi nhập lại. ' + error.message);
  }
}

function showEditWarning_(ss, message) {
  ss.toast(message, 'Cảnh báo', 5);
}

/** Uses the actual edit event for the BC_VAY confirmation checkbox. */
function handleLoanPaymentEdit_(e) {
  if (!e || !e.range) return false;
  if (e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return false;

  var range = e.range;
  if (range.getSheet().getName() !== 'BC_VAY' ||
      range.getColumn() !== 14 || range.getRow() < 6) {
    return false;
  }

  if (range.getValue() === true) {
    var ss = e.source || SpreadsheetApp.getActiveSpreadsheet();
    handleLoanPayment_(ss, range.getSheet(), ss.getSheetByName('NHAP_VAY'), range);
  }
  return true;
}

/**
 * Reliably handles the BC_THUCHI confirmation checkbox from the actual edit
 * event. This runs before the legacy onEdit branches, so a fast focus change
 * cannot make the confirmation disappear.
 */
function handleReceivablePaymentEdit_(e) {
  if (!e || !e.range) return false;
  if (e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return false;

  var range = e.range;
  if (range.getSheet().getName() !== 'BC_THUCHI' ||
      range.getColumn() !== 22 || range.getRow() < 19) {
    return false;
  }

  if (range.getValue() === true) {
    handleReceivablePayment_(e.source, range.getSheet(), range.getRow());
  }
  return true;
}

function handleReceivablePayment_(ss, reportSheet, row) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  var inputSheet = ss.getSheetByName('NHAP_THUCHI');
  var lock = coordinatedFundLock_(LockService.getDocumentLock() || LockService.getScriptLock(),
    typeof FundWriteGate === 'undefined' ? null : FundWriteGate);
  var targetRow = 0;
  var paymentCommitted = false;
  var startedPaymentWrite = false;

  if (!inputSheet) {
    reportSheet.getRange(row, 22).setValue(false);
    showEditWarning_(ss, 'Không tìm thấy Sheet NHAP_THUCHI.');
    return;
  }

  if (!lock.tryLock(10000)) {
    reportSheet.getRange(row, 22).setValue(false);
    showEditWarning_(ss, 'Một giao dịch khác đang được xử lý. Vui lòng thử lại sau ít giây.');
    return;
  }

  try {
    assertFundWriteZone_(ss);
    // Q:V = Ngày, Tất toán, Số tiền, ô trống, Nhân viên, Xác nhận.
    var form = reportSheet.getRange(row, 17, 1, 6).getValues()[0];
    var paymentDate = form[0];
    var settleAll = form[1] === true;
    var enteredAmount = Number(form[2]);
    var employee = String(form[4] || '');
    var confirmed = form[5] === true;
    if (!confirmed) return;

    // C:O contains the authoritative debt row displayed on BC_THUCHI.
    var debt = reportSheet.getRange(row, 3, 1, 13).getValues()[0];
    var voucherId = debt[0];
    var incomeCategory = debt[2];
    var expenseCategory = debt[4];
    var partner = debt[8];
    var remainingDebt = Number(debt[12]);
    var amount = settleAll ? remainingDebt : enteredAmount;
    var hasIncomeCategory = incomeCategory !== '' && incomeCategory !== null;
    var hasExpenseCategory = expenseCategory !== '' && expenseCategory !== null;

    if (!isValidReceivablePaymentDate_(paymentDate)) {
      throw new Error('Ngày thanh toán không hợp lệ.');
    }
    if (voucherId === '' || partner === '') {
      throw new Error('Dòng công nợ thiếu Số phiếu hoặc Đối tác.');
    }
    if (hasIncomeCategory === hasExpenseCategory) {
      throw new Error('Dòng công nợ phải có đúng một MỤC THU hoặc MỤC CHI.');
    }
    if (!employee) {
      throw new Error('Chưa chọn Nhân viên.');
    }
    if (!Number.isFinite(remainingDebt) || !(remainingDebt > 0)) {
      throw new Error('Mã này không còn công nợ.');
    }
    if (!Number.isFinite(amount) || !(amount > 0)) {
      throw new Error('Vui lòng nhập Số tiền hoặc chọn Tất toán.');
    }
    if (amount > remainingDebt + 0.5) {
      throw new Error('Số tiền thanh toán vượt công nợ còn lại.');
    }

    targetRow = getNextReceivableInputRow_(inputSheet);
    ensureReceivableInputCapacity_(inputSheet, targetRow);

    checkPaymentTarget_(inputSheet, targetRow, 1, true);
    var areas = [inputSheet.getRange(targetRow, 1, 1, 10), inputSheet.getRange(targetRow, 12)];
    [SpreadsheetApp.CopyPasteType.PASTE_FORMAT, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION].forEach(function (mode) {
      inputSheet.getRange(2, 1, 1, 10).copyTo(areas[0], mode, false);
      inputSheet.getRange(2, 12).copyTo(areas[1], mode, false);
    });

    // The exemplar row is an expense row, so its strict C:D validations block
    // income-side debts such as "Nộp quỹ". Write the transaction without those
    // two validators, then restore the correct income/expense pair below.
    inputSheet.getRange(targetRow, 3, 1, 2).clearDataValidations();

    // Số phiếu, ngày và đối tác đã có ở các cột riêng; không lặp lại trong
    // nội dung để bảng dễ đọc hơn.
    var note = settleAll ? 'Tất toán công nợ' : 'Trả công nợ một phần';
    var expectedPayment = [
      voucherId, paymentDate, incomeCategory, expenseCategory, '', amount,
      employee, partner, note, ''
    ];
    var expectedRow = expectedPayment.concat(['', false]);
    var finishPayment = beginPayment_('debt:' + row, expectedRow, targetRow, reportSheet);
    checkPaymentTarget_(inputSheet, targetRow, 1, true);
    startedPaymentWrite = true;
    areas[0].setValues([expectedPayment.map(function (v) {
      return typeof v === 'string' && /^\s*=/.test(v) ? "'" + v : v;
    })]);
    areas[1].setValue(false);
    SpreadsheetApp.flush();

    setReceivablePaymentCategoryValidations_(
      ss,
      inputSheet,
      targetRow,
      hasIncomeCategory
    );

    // A debt payment must reuse the original voucher ID so BC_THUCHI can
    // offset it against the matching receivable. The normal input rule keeps
    // voucher IDs unique, so give only this generated payment row a rule that
    // permits the duplicate when its note identifies a settlement/payment.
    setReceivablePaymentVoucherValidation_(inputSheet, targetRow);

    verifyPayment_(inputSheet, targetRow, [expectedRow], true);
    finishPayment();
    paymentCommitted = true;

    resetReceivablePaymentForm_(reportSheet, row);
    ss.toast('Đã ghi thanh toán công nợ ' + formatReceivableAmount_(amount) + '.', 'Thành công', 7);
  } catch (error) {
    if (startedPaymentWrite) {
      reportSheet.getRange(row, 22).setValue(false);
      ss.toast(paymentCommitted ? 'Đã ghi. Cần kiểm tra biểu mẫu.' : 'Cần đối chiếu dòng ' + targetRow + ' trước khi nhập lại.', 'Kiểm tra thanh toán', 10);
      return;
    }
    // Keep all form inputs for correction; only release the action checkbox.
    reportSheet.getRange(row, 22).setValue(false);
    ss.toast('Không thể thanh toán công nợ: ' + error.message, 'Lỗi', 8);
  } finally {
    lock.releaseLock();
  }
}

function getNextReceivableInputRow_(sheet) {
  var maxRows = sheet.getMaxRows();
  var nextRow = 2;
  var dates = sheet.getRange(2, 2, maxRows - 1, 1).getValues();

  for (var index = dates.length - 1; index >= 0; index--) {
    if (dates[index][0] !== '' && dates[index][0] !== null) {
      nextRow = index + 3;
      break;
    }
  }

  return nextRow;
}

function ensureReceivableInputCapacity_(sheet, targetRow) {
  var maxRows = sheet.getMaxRows();
  if (targetRow > maxRows) {
    sheet.insertRowsAfter(maxRows, Math.max(100, targetRow - maxRows));
  }
}

function setReceivablePaymentVoucherValidation_(sheet, row) {
  var rowText = String(row);
  var formula = '=OR(A' + rowText + '="";AND(' +
    'REGEXMATCH(TO_TEXT(A' + rowText + ');"^[0-9]{12}$");' +
    'OR(COUNTIF($A$2:$A;A' + rowText + ')=1;' +
    'REGEXMATCH(TO_TEXT(I' + rowText + ');"^(Tất toán|TT 1 phần|Trả công nợ một phần)"))))';

  var validation = SpreadsheetApp.newDataValidation()
    .requireFormulaSatisfied(formula)
    .setAllowInvalid(false)
    .setHelpText('Số phiếu phải đủ 12 chữ số. Mã gốc được phép lặp cho dòng thanh toán công nợ.')
    .build();

  sheet.getRange(row, 1).setDataValidation(validation);
}

function setReceivablePaymentCategoryValidations_(ss, sheet, row, isIncome) {
  var settingsSheet = ss.getSheetByName('CAIDAT');
  var reportSheet = ss.getSheetByName('BC_THUCHI');
  if (!settingsSheet || !reportSheet) {
    throw new Error('Không tìm thấy Sheet CAIDAT hoặc BC_THUCHI.');
  }

  var blockedSideValidation = SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Chỉ nhập THU hoặc CHI')
    .requireValueInRange(reportSheet.getRange('O1:O2'), false)
    .build();
  var incomeValidation = SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Chỉ chọn trong danh sách')
    .requireValueInRange(settingsSheet.getRange('E3:E13'), true)
    .build();
  var expenseValidation = SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Chỉ chọn trong danh sách')
    .requireValueInRange(settingsSheet.getRange('H3:H38'), true)
    .build();

  sheet.getRange(row, 3, 1, 2).setDataValidations([
    isIncome
      ? [incomeValidation, blockedSideValidation]
      : [blockedSideValidation, expenseValidation]
  ]);
}

function resetReceivablePaymentForm_(sheet, row) {
  sheet.getRange(row, 17, 1, 5).setBackground(null);
  sheet.getRange(row, 22).setBackground('#d9ead3');
  sheet.getRange(row, 18, 1, 5).clearDataValidations().clearContent();
  sheet.getRange(row, 17).clearContent();
}

function isValidReceivablePaymentDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
}

function isSameReceivableDate_(left, right) {
  return isValidReceivablePaymentDate_(left) &&
    isValidReceivablePaymentDate_(right) &&
    left.getTime() === right.getTime();
}

function formatReceivableAmount_(amount) {
  return String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Writes one repayment/interest transaction from the BC_VAY payment form.
 *
 * Column O on BC_VAY is the form-only "Không qua Quỹ" checkbox. Its boolean
 * value is persisted in NHAP_VAY column L; blank legacy values remain false by
 * convention and are not rewritten.
 */
function handleLoanPayment_(ss, tqvay, vay, activeCell) {
  var row = activeCell.getRow();
  var lock = coordinatedFundLock_(LockService.getDocumentLock() || LockService.getScriptLock(),
    typeof FundWriteGate === 'undefined' ? null : FundWriteGate);

  if (!lock.tryLock(5000)) {
    tqvay.getRange(row, 14).setValue(false);
    showEditWarning_(ss, 'Giao dịch đang được xử lý. Vui lòng thử lại sau ít giây.');
    return;
  }

  try {
    assertFundWriteZone_(ss);
    // Re-read the complete form only after acquiring the lock. This prevents a
    // rapid second click from creating another row with stale input values.
    var form = tqvay.getRange(row, 9, 1, 7).getValues()[0];
    var loai = form[1];
    var tatToan = form[2] === true;
    var soTienNhap = form[3];
    var xacNhan = form[5] === true;
    var khongQuaQuy = form[6] === true;

    if (!xacNhan) return;

    if (loai === '' || (!tatToan && !(Number(soTienNhap) > 0))) {
      showEditWarning_(ss, 'Vui lòng nhập đầy đủ: Loại & Tất toán hoặc Số tiền');
      tqvay.getRange(row, 14).setValue(false);
      return;
    }

    var isTraLai = loai === 'Trả lãi';
    var isTraNo = loai === 'Trả nợ';
    if (!isTraLai && !isTraNo) {
      showEditWarning_(ss, 'Loại thanh toán không hợp lệ');
      tqvay.getRange(row, 14).setValue(false);
      return;
    }


    var maVay = getVayLoanId_(tqvay, row);
    var maVayDisplay = getVayLoanIdDisplay_(tqvay, row);
    var doiTac = tqvay.getRange(row, 3).getValue();
    var noidung;
    var amountSourceColumn;

    if (isTraLai) {
      noidung = 'Trả lãi [' + doiTac + '] mã vay [' + maVayDisplay + ']';
      amountSourceColumn = 12;
    } else if (tatToan) {
      noidung = 'Tất toán khoản vay [' + doiTac + '] mã vay [' + maVayDisplay + ']';
      amountSourceColumn = 4;
    } else {
      noidung = 'Trả 1 phần khoản vay [' + doiTac + '] mã vay [' + maVayDisplay + ']';
      amountSourceColumn = 12;
    }

    var amount = Number(tqvay.getRange(row, amountSourceColumn).getValue());
    var balance = Number(tqvay.getRange(row, 4).getValue());
    if (!isValidReceivablePaymentDate_(form[0]) || !String(maVay || '').trim() ||
        !String(doiTac || '').trim() || !Number.isFinite(amount) || amount <= 0 ||
        (isTraNo && (!Number.isFinite(balance) || balance <= 0 || amount > balance))) {
      throw Error('Kiểm tra ngày, mã vay, đối tác, số tiền và dư nợ.');
    }
    var lr = getNextLoanInputRow_(vay);
    checkPaymentTarget_(vay, lr, 1, false);
    vay.getRange(lr, 3).clearDataValidations();
    writeLoanPayments_(vay, lr, [[maVay, form[0], loai, '', doiTac, amount,
      '', '', '', '', noidung, khongQuaQuy]], 'loan:' + row, tqvay);
    var saved = true;
    resetLoanPaymentForm_(tqvay, row);
    ss.toast('Đã nhập vào hệ thống', 'Thông báo');
  } catch (error) {
    // Preserve the user's form inputs so the transaction can be retried safely.
    tqvay.getRange(row, 14).setValue(false);
    ss.toast(saved ? 'Đã ghi. Cần kiểm tra biểu mẫu.' : error.message, 'Kiểm tra thanh toán', 8);
  } finally {
    lock.releaseLock();
  }
}

function resetLoanPaymentForm_(sheet, row) {
  sheet.getRange(row, 9, 1, 7).setBackground(null);
  sheet.getRange(row, 14).setBackground('#d9ead3');
  sheet.getRange(row, 10, 1, 5).clearDataValidations().clearContent();
  sheet.getRange(row, 9).clearContent();

  // Keep the new checkbox visible and explicitly reset for the next payment.
  sheet.getRange(row, 15).setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Tích nếu giao dịch không làm biến động Quỹ')
    .requireCheckbox()
    .build())
    .setValue(false)
    .setBackground(null);
}

/**
 * Finds the next real data row in NHAP_VAY.
 *
 * Do not use sheet.getLastRow() here: the ARRAYFORMULA in column N can make
 * Google Sheets report the last physical grid row even when columns A:K are
 * still empty. That previously made loan payments target a row outside the
 * sheet and fail with "range coordinates are outside the sheet dimensions".
 */
function getNextLoanInputRow_(sheet) {
  var maxRows = sheet.getMaxRows();
  var nextRow = 2;

  if (maxRows >= 2) {
    var dateValues = sheet.getRange(2, 2, maxRows - 1, 1).getValues();
    for (var index = dateValues.length - 1; index >= 0; index--) {
      var value = dateValues[index][0];
      if (value !== '' && value !== null) {
        nextRow = index + 3;
        break;
      }
    }
  }

  if (nextRow > maxRows) {
    sheet.insertRowsAfter(maxRows, Math.max(100, nextRow - maxRows));
  }

  return nextRow;
}

function fillMissingTransactionIds_(e) {
  if (!e || !e.range) return;

  var sheet = e.range.getSheet();
  var sheetName = sheet.getName();
  var config = getTransactionIdConfig_(sheetName);
  if (!config) return;
  if (sheetName === 'NHAP_VAY') repairLoanFilterFormula_();

  var range = e.range;
  var firstRow = range.getRow();
  var lastRow = firstRow + range.getNumRows() - 1;
  if (lastRow < 2) return;

  firstRow = Math.max(firstRow, 2);
  var numRows = lastRow - firstRow + 1;
  var values = sheet.getRange(firstRow, 1, numRows, 14).getValues();
  var rowsNeedingIds = [];

  values.forEach(function(row, index) {
    var id = row[0];
    var dateValue = row[1];

    if (id === '' && dateValue !== '') {
      rowsNeedingIds.push({
        rowNumber: firstRow + index,
        dateValue: dateValue
      });
    }
  });

  if (rowsNeedingIds.length === 0) return;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    rowsNeedingIds.forEach(function(item) {
      var id = nextTransactionId_(config.prefix, item.dateValue);
      sheet.getRange(item.rowNumber, 1).setValue(id);
      if (config.filterFormula) {
        sheet.getRange(item.rowNumber, 14).setFormula(config.filterFormula(item.rowNumber));
      }
    });
  } finally {
    lock.releaseLock();
  }
}

function getTransactionIdConfig_(sheetName) {
  if (sheetName === 'NHAP_THUCHI') {
    return {
      prefix: 'TC',
      filterFormula: function(row) {
        return '=IF(BC_THUCHI!$C$15="";"";A' + row + ')&IF(BC_THUCHI!$J$15="";"";G' + row + ')&IF(BC_THUCHI!$K$15="";"";H' + row + ')';
      }
    };
  }

  if (sheetName === 'NHAP_VAY') {
    return {
      prefix: 'V',
      // NHAP_VAY!N2 contains an ARRAYFORMULA for the whole helper column.
      // Writing a formula into each edited row blocks that array and causes #REF!.
      filterFormula: null
    };
  }

  return null;
}

function nextTransactionId_(prefix, dateValue) {
  var tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  var date = normalizeTransactionDate_(dateValue);
  var ymd = Utilities.formatDate(date, tz, 'yyMMdd');
  var propertyKey = 'TRANSACTION_ID_SEQ_' + prefix + '_' + ymd;
  var properties = PropertiesService.getScriptProperties();
  var currentValue = properties.getProperty(propertyKey);
  var currentNumber = Math.max(
    Number(currentValue || '0'),
    getMaxExistingTransactionSeq_(prefix, ymd)
  );
  var nextNumber = currentNumber + 1;

  properties.setProperty(propertyKey, String(nextNumber));

  // Keep IDs numeric because both report sheets use QUERY over columns that
  // historically contain numeric IDs. Mixing text IDs into those columns makes
  // QUERY return a blank for the minority (text) type.
  // yyMMdd + 6-digit sequence preserves the legacy 12-digit column width.
  return Number(ymd + padTransactionSeq_(nextNumber, 6));
}

function getMaxExistingTransactionSeq_(prefix, ymd) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetNames = prefix === 'TC' ? ['NHAP_THUCHI'] : ['NHAP_VAY'];
  var numericPattern = new RegExp('^' + ymd + '(\\d{6})$');
  var textPattern = new RegExp('^' + prefix + ymd + '-(\\d+)$');
  var maxSeq = 0;

  sheetNames.forEach(function(sheetName) {
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) return;

    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return;

    var values = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
    values.forEach(function(row) {
      var match = numericPattern.exec(row[0]) || textPattern.exec(row[0]);
      if (!match) return;

      maxSeq = Math.max(maxSeq, Number(match[1]));
    });
  });

  return maxSeq;
}

function normalizeTransactionDate_(dateValue) {
  if (Object.prototype.toString.call(dateValue) === '[object Date]' && !isNaN(dateValue.getTime())) {
    return dateValue;
  }

  var parsed = new Date(dateValue);
  if (!isNaN(parsed.getTime())) return parsed;

  return new Date();
}

function padTransactionSeq_(number, length) {
  var text = String(number);
  var targetLength = length || 4;
  while (text.length < targetLength) text = '0' + text;

  return text;
}

/**
 * One-time repair for text IDs created by the previous generator and for the
 * blocked NHAP_VAY filter ARRAYFORMULA. Safe to run more than once.
 */
function repairGeneratedTransactionIds() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var configs = [
    { sheetName: 'NHAP_THUCHI', prefix: 'TC' },
    { sheetName: 'NHAP_VAY', prefix: 'V' }
  ];
  var repaired = 0;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    configs.forEach(function(config) {
      var sheet = ss.getSheetByName(config.sheetName);
      if (!sheet) return;

      var lastRow = sheet.getLastRow();
      if (lastRow < 2) return;

      var values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
      values.forEach(function(row, index) {
        var id = String(row[0] || '');
        if (!new RegExp('^' + config.prefix + '\\d{6}-\\d+$').test(id)) return;

        sheet.getRange(index + 2, 1).setValue(nextTransactionId_(config.prefix, row[1]));
        repaired++;
      });
    });

    repairLoanFilterFormula_();
  } finally {
    lock.releaseLock();
  }

  ss.toast('Đã sửa ' + repaired + ' mã và khôi phục bộ lọc khoản vay.', 'Bảo trì', 6);
}

function repairLoanFilterFormula_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('NHAP_VAY');
  if (!sheet) return;

  var lastRow = Math.max(sheet.getLastRow(), 2);
  if (lastRow >= 3) sheet.getRange(3, 14, lastRow - 2, 1).clearContent();
  sheet.getRange('N2').setFormula(
    '=ARRAYFORMULA(IF(A2:A="";"";IF(BC_VAY!$P$9="";"";A2:A)&IF(BC_VAY!$R$9="";"";C2:C)&IF(BC_VAY!$S$9="";"";E2:E)))'
  );
}

function getVayLoanId_(sheet, row) {
  var helperValue = sheet.getRange(row, 1).getValue();
  if (helperValue !== '') return helperValue;

  return sheet.getRange(row, 2).getValue();
}

function getVayLoanIdDisplay_(sheet, row) {
  var helperCell = sheet.getRange(row, 1);
  if (helperCell.getValue() !== '') return helperCell.getDisplayValue();

  return sheet.getRange(row, 2).getDisplayValue();
}



