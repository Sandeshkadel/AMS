const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ExcelJS, EXCEL_MIME, EXCEL_MAX_CELL_LENGTH, safeExcelCell, completePageMargins, requireExcelFormat, sendExcelWorkbook,
} = require('../src/services/excelExport');

test('Excel exporter refuses CSV and other formats rather than relabeling them .xlsx', () => {
  assert.doesNotThrow(() => requireExcelFormat(undefined));
  assert.doesNotThrow(() => requireExcelFormat('xlsx'));
  for (const format of ['csv', 'xls', 'pdf']) {
    assert.throws(() => requireExcelFormat(format),
      (error) => error.statusCode === 400 && /Only Excel/.test(error.message));
  }
});

test('biometric names and notes are made XML safe, without creating spreadsheet formulas', () => {
  assert.equal(safeExcelCell('Employee\u0000\u000bName\u001f'), 'EmployeeName');
  assert.equal(safeExcelCell('=HYPERLINK("evil")'), '\'=HYPERLINK("evil")');
  assert.equal(safeExcelCell('@SUM(1,2)'), "'@SUM(1,2)");
  assert.equal(safeExcelCell(12.5), 12.5);
  assert.equal(safeExcelCell(Number.POSITIVE_INFINITY), '');
  assert.equal(safeExcelCell(null), '');
});


test('Excel compatibility: text values respect the 32,767-character limit and cannot contain malformed XML Unicode', () => {
  assert.equal(EXCEL_MAX_CELL_LENGTH, 32767);
  assert.equal(safeExcelCell('a'.repeat(40000)).length, EXCEL_MAX_CELL_LENGTH);
  assert.equal(safeExcelCell('=' + 'a'.repeat(40000)).length, EXCEL_MAX_CELL_LENGTH);
  assert.equal(safeExcelCell('Bad\u007fName\ud800Cell\udc00'), 'BadNameCell');
  assert.equal(safeExcelCell('Surrogate 😀 pair'), 'Surrogate 😀 pair');
  assert.ok(!/[\ud800-\udbff]$/.test(safeExcelCell('a'.repeat(32766) + '😀')));
});

test('formatted and daily Excel reports use complete print margins, including mandatory header/footer', async () => {
  const margins = completePageMargins({ top: 0.4, right: 0.4, bottom: 0.4, left: 0.4 });
  assert.deepEqual(margins, { top: 0.4, right: 0.4, bottom: 0.4, left: 0.4, header: 0.3, footer: 0.3 });
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Attendance Table', {
    pageSetup: { orientation: 'landscape', fitToPage: true, margins },
  });
  sheet.addRow(['Name', 'Notes']);
  sheet.addRow([safeExcelCell('Test Employee'), safeExcelCell('a'.repeat(38000))]);
  sheet.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 2 } };
  const bytes = await book.xlsx.writeBuffer();
  const roundtrip = new ExcelJS.Workbook();
  await roundtrip.xlsx.load(bytes);
  assert.equal(roundtrip.getWorksheet('Attendance Table').getCell('B2').value.length, EXCEL_MAX_CELL_LENGTH);
  assert.equal(roundtrip.getWorksheet('Attendance Table').pageSetup.margins.header, 0.3);
  assert.equal(roundtrip.getWorksheet('Attendance Table').pageSetup.margins.footer, 0.3);
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const report = readFileSync(join(__dirname, '../src/controllers/reportController.js'), 'utf8');
  assert.ok(report.includes('margins: completePageMargins({ top: 0.4'));
  assert.ok(report.includes('margins: completePageMargins({ top: 0.5'));
});

test('generated XLSX is a complete Excel ZIP and round-trips with saved headers and Unicode punches', async () => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Punch Details');
  sheet.addRow(['Name', 'Punch', 'Notes']);
  sheet.addRow([safeExcelCell('सिता\u000b राई'), safeExcelCell('2026-10-12 09:01:00'),
    safeExcelCell('=1+1')]);
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: 'C1' };
  const headers = {};
  let body = null;
  const res = {
    setHeader(key, value) { headers[key.toLowerCase()] = value; },
    send(buffer) { body = buffer; },
  };
  await sendExcelWorkbook(res, wb, 'attendance_2026-10-12');
  assert.ok(Buffer.isBuffer(body));
  assert.deepEqual([...body.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  assert.equal(headers['content-type'], EXCEL_MIME);
  assert.equal(Number(headers['content-length']), body.length);
  assert.match(headers['content-disposition'], /attendance_2026-10-12\.xlsx/);

  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(body);
  const restored = reopened.getWorksheet('Punch Details');
  assert.equal(restored.getCell('A2').value, 'सिता राई');
  assert.equal(restored.getCell('B2').value, '2026-10-12 09:01:00');
  assert.equal(restored.getCell('C2').value, "'=1+1");
  assert.equal(restored.getCell('C2').type, ExcelJS.ValueType.String);
});

test('report endpoints contain only XLSX workbook generation and All dates has an export range', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../src/controllers/reportController.js'), 'utf8');
  assert.equal(source.includes("res.setHeader('Content-Type', 'text/csv"), false);
  assert.equal(source.includes("if (exportFormat === 'csv')"), false);
  assert.equal(source.includes("findAllPunchExportBounds("), true);
  assert.equal((source.match(/sendExcelWorkbook\(/g) || []).length, 3);
});
