const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('report controller contains no known MySQL-only SQL constructs', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../src/controllers/reportController.js'),
    'utf8'
  );

  for (const forbidden of [
    'CONCAT(',
    'SUBSTRING_INDEX(',
    'HOUR(',
    'MINUTE(',
    "SEPARATOR ', '",
    'WHERE 1=1 date',
    'WHERE 1=1 (is_sandwich',
  ]) {
    assert.equal(source.includes(forbidden), false, 'Found forbidden report SQL: ' + forbidden);
  }
});

test('monthly reports are wired to the shared attendance period service', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../src/controllers/reportController.js'),
    'utf8'
  );
  assert.equal(source.includes("require('../services/attendancePeriodService')"), true);
  assert.equal((source.match(/buildAttendancePeriod\(/g) || []).length >= 2, true);
});
