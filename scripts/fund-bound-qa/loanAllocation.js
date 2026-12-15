var LOAN_ALLOCATION_SHEET = 'PHANBO_VAY';
var LOAN_ALLOCATION_CONFIRM_CELL = 'F4';
var LOAN_ALLOCATION_RESET_CELL = 'F3';
var LOAN_ALLOCATION_FIRST_ROW = 8;
var LOAN_ALLOCATION_LAST_ROW = 200;

function openLoanAllocationSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(LOAN_ALLOCATION_SHEET);
  if (!sheet) return;

  ss.setActiveSheet(sheet, true);
  sheet.getRange('B2').activate();
}

/**
 * Idempotent setup for the loan search panel and PHANBO_VAY user interface.
 * It deliberately reuses existing blank/helper areas and does not insert any
 * spreadsheet columns.
 */
function setupLoanUserExperience() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  setupLoanSearchPanel_(ss);
  setupLoanAllocationSheet_(ss);
  ss.toast('Đã thiết lập tìm kiếm khoản vay và giao diện phân bổ.', 'Giao diện', 6);
}

function setupLoanSearchPanel_(ss) {
  var sheet = ss.getSheetByName('BC_VAY');
  var settings = ss.getSheetByName('CAIDAT');
  if (!sheet || !settings) throw new Error('Thiếu Sheet BC_VAY hoặc CAIDAT.');

  breakMergedRanges_(sheet, 'B4:E5');
  sheet.getRange('B4:E5').clearContent().clearDataValidations();
  sheet.getRange('C4:E4').merge();
  sheet.getRange('B4').setValue('Tìm nhanh');
  sheet.getRange('B5').setValue('Đối tác');
  sheet.getRange('D5').setValue('Xóa tìm');
  sheet.getRange('E5').insertCheckboxes().setValue(false);
  sheet.getRange('C4').setNote('Nhập mã vay, tên đối tác hoặc một phần nội dung.');
  sheet.getRange('C5').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Chọn đối tác; để trống để xem tất cả')
    .requireValueInRange(settings.getRange('K3:K'), true)
    .build());
  sheet.getRange('G2').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Chọn thứ tự hiển thị')
    .requireValueInList(['Mới vay', 'Lớn nhất', 'Hạn trả gốc', 'Lãi đến hạn'], true)
    .build());

  // X is an existing blank helper column immediately before Y:AM.
  sheet.getRange('X7:X980').clearContent();
  sheet.getRange('X7').setFormula(
    '=ARRAYFORMULA(IF(Z7:Z980="";"";IFNA(VLOOKUP(Z7:Z980;NHAP_VAY!A:K;11;FALSE);"")))'
  );
  sheet.getRange('A6').setFormula(
    '=IFNA(LET(q;TRIM(TO_TEXT($C$4));p;$C$5;d;FILTER(Y7:AM980;AE7:AE980>0;IF(q="";ROW(Z7:Z980)>0;ISNUMBER(SEARCH(q;TO_TEXT(Z7:Z980)&" "&TO_TEXT(AA7:AA980)&" "&TO_TEXT(X7:X980))));IF(p="";ROW(AA7:AA980)>0;AA7:AA980=p));s;IF(G2="Mới vay";SORT(d;1;FALSE);IF(G2="Hạn trả gốc";SORT(d;12;FALSE);IF(G2="Lớn nhất";SORT(d;7;FALSE);SORT(d;14;FALSE))));INDEX(s;;2));"")'
  );

  var teal = '#104C64';
  var mist = '#C6C6D0';
  var ink = '#0D1D25';
  sheet.getRangeList(['B4:B5', 'D5']).setBackground(teal).setFontColor('#FFFFFF')
    .setFontWeight('bold').setHorizontalAlignment('center').setVerticalAlignment('middle');
  sheet.getRangeList(['C4:E4', 'C5']).setBackground('#FFFFFF').setFontColor(ink)
    .setHorizontalAlignment('center').setVerticalAlignment('middle');
  sheet.getRange('C4').setHorizontalAlignment('left');
  sheet.getRange('E5').setBackground(mist).setHorizontalAlignment('center');
  sheet.getRange('B4:E5').setFontFamily('Mulish').setFontSize(10)
    .setBorder(true, true, true, true, true, true, '#C6C6D0', SpreadsheetApp.BorderStyle.SOLID);
  sheet.setRowHeights(4, 2, 28);
}

function setupLoanAllocationSheet_(ss) {
  var sheet = ss.getSheetByName(LOAN_ALLOCATION_SHEET);
  var settings = ss.getSheetByName('CAIDAT');
  if (!sheet || !settings) throw new Error('Thiếu Sheet PHANBO_VAY hoặc CAIDAT.');

  breakMergedRanges_(sheet, 'A1:J6');
  sheet.getRange('A1:J7').clearContent().clearDataValidations();
  sheet.getRange('A8:I200').clearContent();

  sheet.getRange('A1').setValue('PHÂN BỔ TRẢ NỢ / CẤN TRỪ');
  sheet.getRange('A1:J1').merge();

  sheet.getRange('A2').setValue('Ngày ghi nhận');
  sheet.getRange('B2').setFormula('=TODAY()');
  sheet.getRange('C2').setValue('Tổng tiền phân bổ');
  sheet.getRange('D2').setFormula(
    '=IF($L$2="Theo CHOT_CONGNO";CHOT_CONGNO!$B$17;$L$3)'
  );
  sheet.getRange('E2').setValue('Cách thanh toán');
  sheet.getRange('F2').setValue('Cấn trừ đối soát');
  sheet.getRange('H2').setValue('Tổng đã phân bổ');
  sheet.getRange('H2:I2').merge();
  sheet.getRange('J2').setFormula('=SUM(F8:F200)');

  sheet.getRange('A3').setValue('Đối tác');
  sheet.getRange('B3').setFormula(
    '=IF($L$2="Theo CHOT_CONGNO";CHOT_CONGNO!$E$3;$L$4)'
  );
  sheet.getRange('C3').setValue('Cách phân bổ');
  sheet.getRange('D3').setValue('Cũ nhất trước');
  sheet.getRange('E3').setValue('XÓA PHƯƠNG ÁN');
  sheet.getRange('F3').insertCheckboxes().setValue(false);
  sheet.getRange('H3').setValue('Chưa phân bổ');
  sheet.getRange('H3:I3').merge();
  sheet.getRange('J3').setFormula('=MAX(0;D2-J2)');

  sheet.getRange('A4').setValue('Trạng thái');
  sheet.getRange('B4').setFormula(
    '=IF(D2="";"Nhập tổng tiền để lập phương án";IF(J3>0;"Không đủ dư nợ để phân bổ hết "&TEXT(J3;"#,##0");IF(J2=D2;"Sẵn sàng xác nhận";"Đang tính toán...")))'
  );
  sheet.getRange('B4:C4').merge();
  sheet.getRange('D4').setValue('XÁC NHẬN PHÂN BỔ');
  sheet.getRange('D4:E4').merge();
  sheet.getRange('F4').insertCheckboxes().setValue(false);
  sheet.getRange('H4').setValue('Số mã sẽ trả');
  sheet.getRange('H4:I4').merge();
  sheet.getRange('J4').setFormula('=COUNTIF(F8:F200;">0")');

  sheet.getRange('A5').setValue(
    'Thông thường: nhập tổng tiền L3, đối tác L4, kỳ L5. Theo CHOT_CONGNO: tự lấy kỳ, công ty và dư vay từ bảng chốt.'
  );
  sheet.getRange('A5:J5').merge();
  sheet.getRange('A6').setValue(
    'Cấn trừ đối soát: giảm dư nợ nhưng không làm thay đổi Quỹ. Chỉ các dòng có Số tiền phân bổ > 0 mới được ghi.'
  );
  sheet.getRange('A6:J6').merge();

  sheet.getRange('A7:J7').setValues([[
    'Mã vay', 'Ngày vay', 'Đối tác', 'Dư nợ', 'Hạn trả gốc',
    'Số tiền phân bổ', 'Dư sau trả', 'Nội dung giao dịch', 'Không qua Quỹ', ''
  ]]);

  sheet.getRange('B2').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false).setHelpText('Nhập ngày hợp lệ').requireDate().build());
  sheet.getRange('D2').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false).setHelpText('Nhập tổng tiền lớn hơn 0').requireNumberGreaterThan(0).build());
  sheet.getRange('B3').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false).setHelpText('Để trống để phân bổ cho tất cả đối tác')
    .requireValueInRange(settings.getRange('K3:K'), true).build());
  sheet.getRange('D3').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false).setHelpText('Chọn thứ tự phân bổ')
    .requireValueInList(['Cũ nhất trước', 'Hạn trả gốc trước', 'Khoản lớn nhất'], true).build());
  sheet.getRange('F2').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false).setHelpText('Chọn đúng bản chất thanh toán')
    .requireValueInList(['Cấn trừ đối soát', 'Thanh toán thực từ Quỹ'], true).build());

  sheet.getRange('A8')
    .setFormula(getLoanAllocationPreviewFormula_())
    .setNote('Theo CHOT_CONGNO: lọc theo kỳ/công ty tại CHOT_CONGNO. Thông thường: lọc theo đối tác L4 và kỳ L5.');
  sheet.getRange('L5').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('Chọn kỳ cần hiển thị khi Nguồn phân bổ = Thông thường')
    .requireDate()
    .build())
    .setNumberFormat('MM/yyyy');
  sheet.getRange('K3').setValue('Tổng tiền cần phân bổ');
  sheet.getRange('L3').setNote(
    'Chỉ dùng cho chế độ Thông thường: nhập tổng số tiền muốn phân bổ cho các mã đang hiển thị.'
  );
  sheet.getRange('L8').setValue(
    'Theo CHOT: tự lấy đúng kỳ + công ty. Thông thường: nhập L3/L4 và chọn kỳ L5.'
  );

  var formulas = [];
  for (var row = LOAN_ALLOCATION_FIRST_ROW; row <= LOAN_ALLOCATION_LAST_ROW; row++) {
    formulas.push([
      '=IF(A' + row + '="";"";MAX(0;MIN(D' + row + ';$D$2-SUM($D$7:D' + (row - 1) + '))))',
      '=IF(A' + row + '="";"";D' + row + '-F' + row + ')',
      '=IF(F' + row + '>0;IF($F$2="Cấn trừ đối soát";"Cấn trừ đối soát khoản vay ["&A' + row + '&"]";"Thanh toán từ Quỹ khoản vay ["&A' + row + '&"]");"")',
      '=IF(A' + row + '="";"";IF(F' + row + '>0;$F$2="Cấn trừ đối soát";FALSE))'
    ]);
  }
  sheet.getRange('F8:I200').setFormulas(formulas);
  sheet.getRange('I8:I200').setDataValidation(SpreadsheetApp.newDataValidation()
    .setAllowInvalid(false)
    .setHelpText('TRUE khi lần phân bổ không làm biến động Quỹ')
    .requireCheckbox()
    .build());

  var teal = '#104C64';
  var dark = '#0D1D25';
  var mist = '#E8ECEF';
  var input = '#FFF2CC';
  var success = '#D9EAD3';
  var reset = '#FCE5CD';

  sheet.getRange('A1:J200').setBackground('#FFFFFF').setFontColor(dark)
    .setFontFamily('Mulish').setFontSize(10).setVerticalAlignment('middle');
  sheet.getRange('A1:J1').setBackground(teal).setFontColor('#FFFFFF')
    .setFontWeight('bold').setFontSize(14).setHorizontalAlignment('center');
  sheet.getRangeList(['A2:A4', 'C2:C3', 'E2:E3', 'H2:I4'])
    .setBackground(mist).setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRangeList(['B2', 'D2', 'B3', 'D3', 'F2'])
    .setBackground(input).setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('J2:J4').setBackground(success).setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('E3:F3').setBackground(reset).setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('D4:F4').setBackground(success).setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('B4:C4').setBackground('#F3F6F7').setFontWeight('bold').setHorizontalAlignment('center');
  sheet.getRange('A5:J5').setBackground('#EAF3F7').setFontWeight('bold').setHorizontalAlignment('left');
  sheet.getRange('A6:J6').setBackground('#F3F6F7').setFontColor('#4A5560')
    .setFontStyle('italic').setHorizontalAlignment('left');
  sheet.getRange('A7:J7').setBackground(teal).setFontColor('#FFFFFF')
    .setFontWeight('bold').setHorizontalAlignment('center').setWrap(true);
  sheet.getRange('A2:J200').setBorder(
    true, true, true, true, true, true, '#D9E1E5', SpreadsheetApp.BorderStyle.SOLID
  );
  sheet.getRange('A8:G200').setHorizontalAlignment('center');
  sheet.getRange('H8:H200').setHorizontalAlignment('left').setWrap(true);
  sheet.getRange('I8:I200').setHorizontalAlignment('center');
  sheet.getRangeList(['D2', 'J2:J3', 'D8:D200', 'F8:G200']).setNumberFormat('#,##0');
  sheet.getRangeList(['B2', 'B8:B200', 'E8:E200']).setNumberFormat('dd/MM/yyyy');

  sheet.setColumnWidth(1, 125);
  sheet.setColumnWidth(2, 95);
  sheet.setColumnWidth(3, 115);
  sheet.setColumnWidth(4, 115);
  sheet.setColumnWidth(5, 105);
  sheet.setColumnWidth(6, 125);
  sheet.setColumnWidth(7, 110);
  sheet.setColumnWidth(8, 260);
  sheet.setColumnWidth(9, 115);
  sheet.setColumnWidth(10, 160);
  sheet.setRowHeight(1, 36);
  sheet.setRowHeights(2, 3, 30);
  sheet.setRowHeight(5, 28);
  sheet.setRowHeight(6, 24);
  sheet.setRowHeight(7, 38);
  sheet.setRowHeights(8, 193, 24);
  sheet.setFrozenRows(7);
  sheet.setHiddenGridlines(true);

  var rules = [
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=ISEVEN(ROW())')
      .setBackground('#F7F9FA')
      .setRanges([sheet.getRange('A8:I200')])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenNumberGreaterThan(0)
      .setBackground(success)
      .setBold(true)
      .setRanges([sheet.getRange('F8:F200')])
      .build(),
    SpreadsheetApp.newConditionalFormatRule()
      .whenNumberGreaterThan(0)
      .setBackground(input)
      .setRanges([sheet.getRange('G8:G200')])
      .build()
  ];
  sheet.setConditionalFormatRules(rules);
  updateLoanAllocationModeUi_(sheet);
}

function breakMergedRanges_(sheet, a1) {
  sheet.getRange(a1).getMergedRanges().forEach(function(mergedRange) {
    mergedRange.breakApart();
  });
}

/**
 * Returns the spill formula that builds the loan list in A8:E200.
 *
 * Theo CHOT_CONGNO keeps the established accounting-period rules. In manual
 * mode, L5 is now an actual filter input instead of a display-only field.
 */
function getLoanAllocationPreviewFormula_() {
  return '=IF($L$2="Theo CHOT_CONGNO";' +
    'IFERROR(LET(' +
      'dt;BC_VAY!Y7:Y980;' +
      'nd;BC_VAY!X7:X980;' +
      'partner;CHOT_CONGNO!$E$3;' +
      'new;OR(AND(partner="Quang Quân";CHOT_CONGNO!$B$3>=DATE(2026;7;1));partner="Minh Vương");' +
      'ky;MAP(dt;nd;LAMBDA(d;n;IF(d="";0;IF(new;IF(REGEXMATCH(TO_TEXT(n);"^Trả lương");' +
        'LET(m;IFERROR(VALUE(REGEXEXTRACT(TO_TEXT(n);"T(1[0-2]|[1-9])"));MONTH(d));' +
          'DATE(YEAR(d)-IF(m>MONTH(d);1;0);m;1));' +
        'DATE(YEAR(d);MONTH(d);1));DATE(YEAR(d);MONTH(d);1)))));' +
      'target;EOMONTH(CHOT_CONGNO!$B$3;-1)+1;' +
      'bridge;AND(partner="Quang Quân";target=DATE(2026;7;1));' +
      'keep;MAP(dt;nd;ky;LAMBDA(d;n;k;OR(k=target;AND(bridge;d>=DATE(2026;7;1);' +
        'd<=EOMONTH(DATE(2026;7;1);0);REGEXMATCH(TO_TEXT(n);"^Trả lương.*T6([^0-9]|$)")))));' +
      'd;FILTER(BC_VAY!Y7:AM980;BC_VAY!AE7:AE980>0;BC_VAY!AA7:AA980=partner;keep);' +
      's;IF($D$3="Khoản lớn nhất";SORT(d;7;FALSE);' +
        'IF($D$3="Hạn trả gốc trước";SORT(d;12;TRUE);SORT(d;1;TRUE)));' +
      'CHOOSECOLS(s;2;1;3;7;12)' +
    ');"");' +
    'IFERROR(LET(' +
      'partner;$L$4;' +
      'period;$L$5;' +
      'd;FILTER(BC_VAY!Y7:AM980;' +
        'BC_VAY!AE7:AE980>0;' +
        'IF(partner="";ROW(BC_VAY!Y7:Y980)>0;BC_VAY!AA7:AA980=partner);' +
        'YEAR(BC_VAY!Y7:Y980)=YEAR(period);' +
        'MONTH(BC_VAY!Y7:Y980)=MONTH(period));' +
      's;IF($D$3="Khoản lớn nhất";SORT(d;7;FALSE);' +
        'IF($D$3="Hạn trả gốc trước";SORT(d;12;TRUE);SORT(d;1;TRUE)));' +
      'CHOOSECOLS(s;2;1;3;7;12)' +
    ');""))';
}

/**
 * Handles the two checkbox actions on PHANBO_VAY.
 * Script writes do not retrigger onEdit, so resetting a checkbox is safe.
 */
function handleLoanAllocationEdit_(e) {
  if (!e || !e.range) return false;
  if (e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return false;

  var sheet = e.range.getSheet();
  if (sheet.getName() !== LOAN_ALLOCATION_SHEET) return false;

  var a1 = e.range.getA1Notation();
  if (a1 === 'L2') {
    updateLoanAllocationModeUi_(sheet);
    return true;
  }

  if (a1 === LOAN_ALLOCATION_RESET_CELL) {
    if (e.range.getValue() === true) resetLoanAllocationForm_(sheet, true);
    return true;
  }

  if (a1 === LOAN_ALLOCATION_CONFIRM_CELL) {
    if (e.range.getValue() === true) confirmLoanAllocation_(e.source, sheet);
    return true;
  }

  return false;
}

/** Makes it visually clear which right-hand inputs are active for each mode. */
function updateLoanAllocationModeUi_(sheet) {
  var mode = String(sheet.getRange('L2').getValue() || '');
  var manualInputs = sheet.getRangeList(['L3', 'L4', 'L5']);

  if (mode === 'Theo CHOT_CONGNO') {
    manualInputs.setBackground('#E8ECEF').setFontColor('#7A8790');
    sheet.getRange('F2').setValue('Cấn trừ đối soát');
    sheet.getRange('L3').setNote('Không nhập ở chế độ Theo CHOT_CONGNO; tự lấy từ CHOT_CONGNO!B17.');
    sheet.getRange('L4').setNote('Không nhập ở chế độ Theo CHOT_CONGNO; tự lấy từ CHOT_CONGNO!E3.');
    sheet.getRange('L5').setNote('Không nhập ở chế độ Theo CHOT_CONGNO; tự lấy từ CHOT_CONGNO!B3.');
    return;
  }

  manualInputs.setBackground('#FFF2CC').setFontColor('#0D1D25');
  sheet.getRange('L3').setNote(
    'Chế độ Thông thường: nhập tổng số tiền muốn phân bổ cho các mã đang hiển thị.'
  );
  sheet.getRange('L4').setNote('Chế độ Thông thường: chọn đối tác cần phân bổ.');
  sheet.getRange('L5').setNote(
    'Chế độ Thông thường: danh sách mã vay được lọc theo tháng/năm của kỳ này.'
  );
}

/**
 * Validates the visible allocation preview and writes one Trả nợ row per
 * allocated loan into NHAP_VAY. All rows in the same operation share the same
 * Không qua Quỹ value derived from PHANBO_VAY!F2.
 */
function confirmLoanAllocation_(ss, sheet) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  var vay = ss.getSheetByName('NHAP_VAY');
  var lock = coordinatedFundLock_(LockService.getDocumentLock() || LockService.getScriptLock(),
    typeof FundWriteGate === 'undefined' ? null : FundWriteGate);

  if (!vay) {
    sheet.getRange(LOAN_ALLOCATION_CONFIRM_CELL).setValue(false);
    showEditWarning_(ss, 'Không tìm thấy Sheet NHAP_VAY.');
    return;
  }

  if (!lock.tryLock(10000)) {
    sheet.getRange(LOAN_ALLOCATION_CONFIRM_CELL).setValue(false);
    showEditWarning_(ss, 'Một giao dịch khác đang được xử lý. Vui lòng thử lại sau ít giây.');
    return;
  }

  try {
    assertFundWriteZone_(ss);
    // Re-read every input after the lock to prevent a rapid second click from
    // using stale values.
    if (sheet.getRange(LOAN_ALLOCATION_CONFIRM_CELL).getValue() !== true) return;

    var context = getLoanAllocationContext_(ss, sheet);
    var ngay = context.date;
    var tongTien = context.totalToAllocate;
    var cachThanhToan = context.paymentMethod;
    var khongQuaQuy = cachThanhToan === 'Cấn trừ đối soát';
    var isThanhToanQuaQuy = cachThanhToan === 'Thanh toán thực từ Quỹ';

    if (!isValidAllocationDate_(ngay)) {
      throw new Error('Ngày ghi nhận không hợp lệ.');
    }
    if (!Number.isFinite(tongTien) || !(tongTien > 0)) {
      throw new Error('Tổng tiền phân bổ phải lớn hơn 0.');
    }
    if (!context.partner) {
      throw new Error('Chưa xác định được đối tác cần phân bổ.');
    }
    if (!isValidAllocationDate_(context.period)) {
      throw new Error(context.mode === 'Theo CHOT_CONGNO'
        ? 'Kỳ CHOT_CONGNO không hợp lệ.'
        : 'Kỳ phân bổ tại L5 không hợp lệ.');
    }
    if (!khongQuaQuy && !isThanhToanQuaQuy) {
      throw new Error('Cách thanh toán không hợp lệ.');
    }
    if (context.mode === 'Theo CHOT_CONGNO' && !khongQuaQuy) {
      throw new Error('Chế độ Theo CHOT_CONGNO phải dùng Cấn trừ đối soát.');
    }

    SpreadsheetApp.flush();
    var plan = sheet.getRange(
      LOAN_ALLOCATION_FIRST_ROW,
      1,
      LOAN_ALLOCATION_LAST_ROW - LOAN_ALLOCATION_FIRST_ROW + 1,
      9
    ).getValues();
    var selected = [];

    plan.forEach(function(row) {
      var amount = Number(row[5]);
      if (!(amount > 0)) return;

      var loanId = row[0];
      var partner = row[2];
      var balance = Number(row[3]);
      var note = String(row[7] || '');
      var rowNonCash = row[8] === true;

      if (loanId === '' || partner === '') {
        throw new Error('Phương án có dòng thiếu Mã vay hoặc Đối tác.');
      }
      if (String(partner) !== String(context.partner)) {
        throw new Error('Đối tác của mã ' + loanId + ' không khớp nguồn phân bổ.');
      }
      if (!Number.isFinite(amount) || !Number.isFinite(balance) || !(balance > 0) || amount > balance + 0.5) {
        throw new Error('Số tiền phân bổ vượt dư nợ của mã ' + loanId + '.');
      }
      if (rowNonCash !== khongQuaQuy) {
        throw new Error('Giá trị Không qua Quỹ chưa đồng nhất. Hãy chờ bảng tính cập nhật rồi thử lại.');
      }

      selected.push({
        loanId: loanId,
        partner: partner,
        amount: amount,
        note: note || (khongQuaQuy
          ? 'Cấn trừ đối soát khoản vay [' + loanId + ']'
          : 'Thanh toán từ Quỹ khoản vay [' + loanId + ']')
      });
    });

    if (selected.length === 0) {
      throw new Error('Không có khoản vay nào được phân bổ.');
    }

    var allocatedTotal = selected.reduce(function(sum, item) {
      return sum + item.amount;
    }, 0);
    if (Math.abs(allocatedTotal - tongTien) > 0.5) {
      throw new Error('Tổng phân bổ chưa khớp Tổng tiền phân bổ.');
    }

    var firstTargetRow = getNextLoanInputRow_(vay);
    ensureLoanAllocationCapacity_(vay, firstTargetRow, selected.length);

    checkPaymentTarget_(vay, firstTargetRow, selected.length, false);
    // New rows inherit the native formatting and validation of NHAP_VAY.
    vay.getRange(2, 1, 1, 12).copyTo(
      vay.getRange(firstTargetRow, 1, selected.length, 12),
      SpreadsheetApp.CopyPasteType.PASTE_FORMAT,
      false
    );
    vay.getRange(2, 1, 1, 12).copyTo(
      vay.getRange(firstTargetRow, 1, selected.length, 12),
      SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION,
      false
    );

    var output = selected.map(function(item) {
      return [
        item.loanId,
        ngay,
        'Trả nợ',
        '',
        item.partner,
        item.amount,
        '',
        '',
        '',
        '',
        item.note,
        khongQuaQuy
      ];
    });
    writeLoanPayments_(vay, firstTargetRow, output, 'allocation', sheet);
    var saved = true;
    resetLoanAllocationForm_(sheet, false);
    ss.toast(
      'Đã ghi ' + output.length + ' dòng Trả nợ, tổng ' + formatAllocationAmount_(allocatedTotal) + '.',
      'Phân bổ thành công',
      8
    );
  } catch (error) {
    // Keep user inputs for correction, but always release the action checkbox.
    sheet.getRange(LOAN_ALLOCATION_CONFIRM_CELL).setValue(false);
    ss.toast(saved ? 'Đã ghi. Cần kiểm tra biểu mẫu.' : error.message, 'Lỗi', 8);
  } finally {
    lock.releaseLock();
  }
}

function resetLoanAllocationForm_(sheet, showToast) {
  var mode = String(sheet.getRange('L2').getValue() || '');
  sheet.getRange('B2').setFormula('=TODAY()');
  sheet.getRange('D3').setValue('Cũ nhất trước');
  sheet.getRange('F2').setValue('Cấn trừ đối soát');
  if (mode === 'Thông thường') {
    sheet.getRangeList(['L3', 'L4']).clearContent();
  }
  sheet.getRangeList([LOAN_ALLOCATION_RESET_CELL, LOAN_ALLOCATION_CONFIRM_CELL]).setValue(false);

  if (showToast) {
    SpreadsheetApp.getActiveSpreadsheet().toast('Đã xóa phương án phân bổ.', 'Thông báo', 4);
  }
}

/**
 * Resolves the authoritative allocation inputs for the selected mode.
 * D2/B3 are display cells only and are deliberately never used as sources.
 */
function getLoanAllocationContext_(ss, sheet) {
  var mode = String(sheet.getRange('L2').getValue() || '');
  var context = {
    mode: mode,
    date: sheet.getRange('B2').getValue(),
    paymentMethod: String(sheet.getRange('F2').getValue() || ''),
    partner: '',
    period: null,
    totalToAllocate: 0
  };

  if (mode === 'Theo CHOT_CONGNO') {
    var chot = ss.getSheetByName('CHOT_CONGNO');
    if (!chot) throw new Error('Không tìm thấy Sheet CHOT_CONGNO.');

    var header = chot.getRange('B3:E3').getValues()[0];
    context.period = header[0];
    context.partner = String(header[3] || '');
    context.totalToAllocate = Number(chot.getRange('B17').getValue());
    return context;
  }

  if (mode === 'Thông thường') {
    var manual = sheet.getRange('L3:L5').getValues();
    context.totalToAllocate = Number(manual[0][0]);
    context.partner = String(manual[1][0] || '');
    context.period = manual[2][0];
    return context;
  }

  throw new Error('Nguồn phân bổ không hợp lệ.');
}

function ensureLoanAllocationCapacity_(sheet, firstRow, rowCount) {
  var requiredLastRow = firstRow + rowCount - 1;
  var maxRows = sheet.getMaxRows();
  if (requiredLastRow > maxRows) {
    sheet.insertRowsAfter(maxRows, Math.max(100, requiredLastRow - maxRows));
  }
}

function verifyLoanAllocationWrite_(sheet, firstRow, expectedRows) {
  var actual = sheet.getRange(firstRow, 1, expectedRows.length, 12).getValues();

  expectedRows.forEach(function(expected, index) {
    var row = actual[index];
    if (String(row[0]) !== String(expected[0]) ||
        row[2] !== 'Trả nợ' ||
        row[4] !== expected[4] ||
        Math.abs(Number(row[5]) - Number(expected[5])) > 0.5 ||
        (row[11] === true) !== (expected[11] === true)) {
      throw new Error('Không xác minh được dòng vừa ghi tại NHAP_VAY!' + (firstRow + index) + '.');
    }
  });
}

function buildLoanAllocationSignature_(dateValue, paymentMethod, selected) {
  var tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  var dateText = Utilities.formatDate(dateValue, tz, 'yyyyMMdd');
  var details = selected.map(function(item) {
    return String(item.loanId) + ':' + String(item.amount);
  }).join('|');

  return dateText + '|' + paymentMethod + '|' + details;
}

function isValidAllocationDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
}

function formatAllocationAmount_(amount) {
  return String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
