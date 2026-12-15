const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));

class FakeSheet {
  constructor(rows) { this.rows = rows; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return this.rows.reduce((max, row) => Math.max(max, row.length), 0); }
  getRange(row, column, rowCount, columnCount) {
    const values = Array.from({ length: rowCount }, (_, r) =>
      Array.from({ length: columnCount }, (_, c) => this.rows[row - 1 + r]?.[column - 1 + c] ?? ''));
    return { getValues: () => values, getDisplayValues: () => values.map((item) => item.map(String)) };
  }
}

function loadService(sheetRows) {
  const sheets = Object.fromEntries(Object.entries(sheetRows).map(([name, rows]) => [name, new FakeSheet(rows)]));
  const context = vm.createContext({
    SheetService: { getCatalogs: () => { throw new Error('Facade delegation is not used by readCatalogs tests.'); } },
    SheetReadService: {},
    SpreadsheetApp: { DataValidationCriteria: { VALUE_IN_LIST: 'list', VALUE_IN_RANGE: 'range' } },
    ValidationService: { parseNumber: (value) => Number(value) || 0 }
  });
  new vm.Script(read('NormalizationUtils.gs'), { filename: 'NormalizationUtils.gs#catalog-test' }).runInContext(context);
  new vm.Script(read('CatalogService.gs'), { filename: 'CatalogService.gs#test' }).runInContext(context);
  return { service: context.CatalogService, ss: { getSheetByName: (name) => sheets[name] || null } };
}

const sheetRows = {
  DM_NhanSu: [
    ['Tên', 'Vai trò', 'Người tuyển', '', '', '', '', '', '', 'Trạng thái'],
    [' An ', 'Tài xế', 'Bình', '', '', '', '', '', '', 'Đang làm'],
    ['Nghỉ', 'Điều hành', '', '', '', '', '', '', '', 'Đã nghỉ']
  ],
  DM_Xe: [
    ['Mã', 'Biển số', '', '', '', 'Trạng thái', '', 'Chủ xe'],
    ['X1', '30A-001', '', '', '', 'Đang chạy', '', 'Đông Bắc'],
    ['X2', '30A-002', '', '', '', 'Dừng', '', 'Đối tác']
  ],
  DM_DuAn: [['Dự án', 'Km'], ['Mỏ A', 12.5]],
  DM_PhatNoiBo: [['Mã', 'Nội dung', 'Số tiền', 'Trạng thái'], ['P01', 'Đi muộn', 100000, 'Đang áp dụng']],
  DM_ThamSo: [['Mã', 'Tên', 'Giá trị'], ['KPI', 'Mức KPI', 25]],
  NL_ChamCong: [
    ['Từ ngày', 'Đến ngày', 'Tháng', 'Nhân sự', 'Hình thức', 'Số ngày', 'Tính lương cứng', 'Nhóm xử lý', 'Loại ngày công hợp lệ', 'Lưu ý', 'Ghi chú'],
    ['', '', '', '', '', '', '', '', 'Ngày công', 'Không dùng làm lựa chọn', ''],
    ['', '', '', '', '', '', '', '', 'Ngày công', '', ''],
    ['', '', '', '', '', '', '', '', 'Nghỉ phép', '', '']
  ],
  NL_Dau: [
    [],
    ['Ngày', 'Tháng', 'Biển số', 'Nguồn dầu', '', '', '', 'Nguồn chi'],
    ['', '', '', 'Quang Minh', '', '', '', 'Quang Quân'],
    ['', '', '', 'Đổ ngoài', '', '', '', 'Quỹ']
  ],
  NL_NghiVanHanh: [
    ['Ngày', 'Tháng', 'Biển số xe', 'Dự án', 'Loại nghỉ'],
    ['', '', '', '', 'Mỏ báo nghỉ']
  ],
  SYS_DanhSach: [
    ['DS_NhomVanHanh'],
    ['Tràng Duệ'],
    ['Amata'],
    ['Dự án nhỏ']
  ]
};

test('catalog reader preserves the full baseline payload and active filters', () => {
  const { service, ss } = loadService(sheetRows);
  const result = plain(service.readCatalogs(ss, ''));
  assert.deepEqual(result.activeVehicles.map((item) => item.plate), ['30A-001']);
  assert.deepEqual(result.activePeople.map((item) => item.name), ['An']);
  assert.deepEqual(result.activeDrivers.map((item) => item.name), ['An']);
  assert.deepEqual(result.projects, [{ name: 'Mỏ A', distanceKm: 12.5 }]);
  assert.deepEqual(result.operationGroups.map((item) => item.name), ['Tràng Duệ', 'Amata', 'Dự án nhỏ']);
  assert.deepEqual(result.activePenalties.map((item) => item.code), ['P01']);
  assert.deepEqual(result.params, { KPI: 25 });
  assert.deepEqual(result.chamCongTypes.map((item) => item.name), ['Ngày công', 'Nghỉ phép']);
  assert.deepEqual(result.assignments, []);
  assert.deepEqual(result.fuelSources, ['Quang Minh', 'Đổ ngoài']);
  assert.deepEqual(result.fuelPaymentSources, ['Quang Quân', 'Quỹ']);
  assert.deepEqual(result.nghiVanHanhTypes, ['Mỏ báo nghỉ']);
});

test('fallback options include late fuel sources and payments without reading other data columns', () => {
  const rows = [[], ['Ngày', 'Tháng', 'Biển số', 'Nguồn dầu', '', '', '', 'Nguồn chi']];
  for (let i = 3; i <= 2806; i++) rows.push(['', '', '', i === 850 ? ' Quang Quân ' : i === 2806 ? 'quang quân' : 'Quang Minh', '', '', '', i === 2806 ? ' Quỹ mới ' : 'Quỹ']);
  const { service, ss } = loadService({ NL_Dau: rows });
  const sheet = ss.getSheetByName('NL_Dau');
  const original = sheet.getRange.bind(sheet), reads = [];
  sheet.getRange = (...args) => { reads.push(args); return original(...args); };
  const result = plain(service.readCatalogs(ss, 'dau'));
  assert.deepEqual(result.fuelSources, ['Quang Minh', 'Quang Quân']);
  assert.deepEqual(result.fuelPaymentSources, ['Quỹ', 'Quỹ mới']);
  const dataReads = reads.filter(([row]) => row >= 3);
  assert.ok(dataReads.length > 2);
  for (const [, column, count, width] of dataReads) {
    assert.ok([4, 8].includes(column)); assert.equal(width, 1); assert.ok(count <= 1000);
  }
  for (const column of [4, 8]) {
    const covered = dataReads.filter((r) => r[1] === column).flatMap(([row, , count]) => Array.from({ length: count }, (_, i) => row + i));
    assert.equal(covered.length, 2804); assert.equal(new Set(covered).size, 2804);
    assert.equal(covered[0], 3); assert.equal(covered.at(-1), 2806);
  }
});

for (const criteria of ['list', 'range']) test(`fuel options preserve authoritative validation ${criteria} including unused choices`, () => {
  const rows = [[], ['Nguồn dầu'], ['Legacy'], ...Array.from({ length: 900 }, () => ['Historical'])];
  const { service, ss } = loadService({ NL_Dau: rows });
  const sheet = ss.getSheetByName('NL_Dau'), original = sheet.getRange.bind(sheet), dataReads = [];
  sheet.getRange = (...args) => {
    const range = original(...args);
    if (args[0] >= 3) {
      dataReads.push(args);
      range.getDataValidations = () => [[{ getCriteriaType: () => criteria, getCriteriaValues: () => criteria === 'list'
        ? [[' Quang Quân ', 'Quang Minh', 'quang quân', '']]
        : [{ getDisplayValues: () => [[' Quang Quân '], ['Quang Minh'], ['quang quân'], ['']] }] }]];
    }
    return range;
  };
  assert.deepEqual(plain(service.readCatalogs(ss, 'dau')).fuelSources, ['Quang Quân', 'Quang Minh']);
  assert.equal(dataReads.length, 1, 'validation is authoritative; historical fallback must not be merged');
});

test('catalog form needs remain narrow and unknown forms fall back to the full set', () => {
  const { service, ss } = loadService(sheetRows);
  const transport = plain(service.readCatalogs(ss, 'vanChuyen'));
  assert.equal(transport.vehicles.length, 2);
  assert.equal(transport.projects.length, 1);
  assert.equal(transport.people.length, 0);
  assert.deepEqual(transport.params, {});

  const attendance = plain(service.readCatalogs(ss, 'chamCong'));
  assert.equal(attendance.people.length, 2);
  assert.equal(attendance.vehicles.length, 0);
  assert.equal(attendance.chamCongTypes.length, 2);

  const drivers = plain(service.readCatalogs(ss, 'taiXe'));
  assert.equal(drivers.vehicles.length, 2);
  assert.equal(drivers.people.length, 2);
  assert.equal(drivers.projects.length, 1);
  assert.deepEqual(drivers.assignments, []);

  const fallback = plain(service.readCatalogs(ss, 'unknown'));
  assert.equal(fallback.people.length, 2);
  assert.equal(fallback.vehicles.length, 2);
  assert.equal(fallback.projects.length, 1);
  assert.equal(fallback.penalties.length, 1);
});

test('transport catalogs follow header names when source columns move', () => {
  const reordered = {
    DM_NhanSu: [
      ['Trạng Thái', 'Người tuyển', 'Nhân sự', 'Chức vụ'],
      ['Đang làm', 'Bình', 'An', 'Tài xế']
    ],
    DM_Xe: [
      ['Công ty sở hữu', 'Trạng thái', 'Biển số xe'],
      ['Đông Bắc', 'Đang chạy', '30A-001']
    ],
    DM_DuAn: [
      ['Nhóm vận hành', 'Số km', 'Tên dự án'],
      ['Tràng Duệ', 12.5, 'Mỏ A']
    ],
    DM_PhatNoiBo: [
      ['Trạng thái', 'Số tiền', 'Nội dung', 'Mã phạt'],
      ['Đang áp dụng', 100000, 'Đi muộn', 'P01']
    ],
    DM_PhanCongXe: [
      ['Ghi chú', 'Đến ngày', 'Nhóm vận hành', 'Biển số xe', 'Từ ngày', 'Trạng thái'],
      ['', '', 'Tràng Duệ', '30A-001', '2026-09-01', 'Đang áp dụng']
    ],
    NL_NghiVanHanh: [['Loại nghỉ'], ['Mỏ báo nghỉ']],
    DM_ThamSo: [['Mã', 'Tên', 'Giá trị']]
  };
  const { service, ss } = loadService(reordered);
  const full = plain(service.readCatalogs(ss, ''));
  assert.deepEqual(full.activeDrivers.map((item) => item.name), ['An']);
  assert.deepEqual(full.activeVehicles.map((item) => item.plate), ['30A-001']);
  assert.deepEqual(full.projects, [{ name: 'Mỏ A', distanceKm: 12.5 }]);
  assert.deepEqual(full.activePenalties.map((item) => item.code), ['P01']);
  assert.deepEqual(full.operationGroups.map((item) => item.name), ['Tràng Duệ']);

  const stop = plain(service.readCatalogs(ss, 'nghiVanHanh'));
  assert.deepEqual(stop.assignments, [{
    plate: '30A-001', operationGroup: 'Tràng Duệ', startDate: '2026-09-01',
    endDate: '', note: '', status: 'Đang áp dụng'
  }]);
});

test('CatalogService owns transport catalog implementation while SheetService retains cache orchestration only', () => {
  const catalog = read('CatalogService.gs');
  const sheet = read('SheetService.gs');
  assert.match(catalog, /function readCatalogs\(ss, formType\)/);
  assert.match(sheet, /CatalogService\.readCatalogs\(getSpreadsheet_\(\), formType\)/);
  assert.doesNotMatch(sheet, /function catalogNeeds_/);
  assert.doesNotMatch(sheet, /function readChamCongTypes_/);
  assert.doesNotMatch(sheet, /function readParams_/);
});

test('fuel price catalog exposes only live input columns and protects the delta formula', () => {
  const source = read('CatalogService.gs');
  assert.match(source, /DM_GiaDau:\s*\['Ngày áp dụng', 'Giá dầu áp dụng'\]/);
  assert.doesNotMatch(source, /DM_GiaDau:\s*\[[^\]]*'Ghi chú'/);
});
