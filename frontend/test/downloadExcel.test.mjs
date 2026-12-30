import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertExcelWorkbook, excelExportError } from '../src/utils/downloadExcel.js';

test('Excel download accepts real ZIP signature rather than trusting a filename', async () => {
  const bytes = new Uint8Array(128);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  assert.equal(await assertExcelWorkbook(blob), blob);
});

test('Excel download refuses empty files, JSON errors and non-ZIP CSV contents', async () => {
  await assert.rejects(() => assertExcelWorkbook(new Blob([])), /empty or incomplete/);
  const notExcel = new Blob([JSON.stringify({ error: 'A bounded report date range is required.' })],
    { type: 'application/json' });
  await assert.rejects(() => assertExcelWorkbook(notExcel),
    /A bounded report date range is required/);
  await assert.rejects(() => assertExcelWorkbook(new Blob(['a,b,c\n1,2,3\n'.repeat(12)])),
    /not return a valid/);
});

test('blob-shaped API failures show backend errors instead of saving JSON disguised as xlsx', async () => {
  const error = {
    response: {
      data: new Blob([JSON.stringify({ error: 'Report exceeds 100000 row limit.' })],
        { type: 'application/json' }),
    },
  };
  assert.equal(await excelExportError(error), 'Report exceeds 100000 row limit.');
});

test('Attendance bounded From/To Excel export and all report surfaces omit CSV controls', () => {
  const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const attendance = fs.readFileSync(path.join(folder, 'pages/Attendance.jsx'), 'utf8');
  const monthly = fs.readFileSync(path.join(folder, 'pages/MonthlySummary.jsx'), 'utf8');
  const formatted = fs.readFileSync(path.join(folder, 'features/attendance/FormattedAttendanceTable.jsx'), 'utf8');
  assert.match(attendance, /params\.startDate = selectedRange\.from/);
  assert.match(attendance, /params\.endDate = selectedRange\.to/);
  assert.doesNotMatch(attendance, /params\.all = '1'/);
  for (const code of [attendance, monthly, formatted]) {
    assert.doesNotMatch(code, /handleExport\('csv'\)|exportTable\('csv'\)|handleExportAttendance\('csv'\)/);
    assert.match(code, /downloadExcelResponse\(/);
  }
});
