import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FORMATTED_SORT, nextFormattedSort, visibleFormattedRecords,
} from '../src/utils/recordsPresentation.js';

test('formatted table defaults to date descending while preserving manual column sorting', () => {
  assert.deepEqual(DEFAULT_FORMATTED_SORT, { field: 'date', direction: 'desc' });
  assert.deepEqual(nextFormattedSort(DEFAULT_FORMATTED_SORT, 'date'), { field: 'date', direction: 'asc' });
  assert.deepEqual(nextFormattedSort({ field: 'employee', direction: 'asc' }, 'date'), { field: 'date', direction: 'desc' });
  assert.deepEqual(nextFormattedSort(DEFAULT_FORMATTED_SORT, 'employee'), { field: 'employee', direction: 'asc' });
});

test('review-only rows exclude active-day partial punches, without changing data', () => {
  const rows = [
    { employee_id: 1, date: '2026-10-10', incomplete: false, needs_review: false },
    { employee_id: 2, date: '2026-10-10', incomplete: true, needs_review: true },
    { employee_id: 3, date: '2026-10-12', incomplete: true, needs_review: false, in_progress: true },
    { employee_id: 1, date: '2026-10-09', incomplete: true, needs_review: true },
  ];
  assert.deepEqual(visibleFormattedRecords(rows, false), rows);
  assert.deepEqual(visibleFormattedRecords(rows, true), [rows[1], rows[3]]);
  assert.equal(rows.length, 4);
  assert.deepEqual(visibleFormattedRecords([], true), []);
});
