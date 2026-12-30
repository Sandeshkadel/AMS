import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCalendarPreference, writeCalendarPreference, resolveCalendar, calendarMonthOf, fullMonthContaining, calendarMonthRange, safeFullMonth } from '../src/utils/calendarPreference.js';

test('browser preference overrides organization default and can be cleared', () => {
  const map = new Map();
  const storage = { getItem: k => map.get(k), setItem: (k,v) => map.set(k,v), removeItem: k => map.delete(k) };
  assert.equal(resolveCalendar(readCalendarPreference(storage),'BS'),'BS');
  writeCalendarPreference(storage,'AD');
  assert.equal(resolveCalendar(readCalendarPreference(storage),'BS'),'AD');
  writeCalendarPreference(storage,null);
  assert.equal(resolveCalendar(readCalendarPreference(storage),'BS'),'BS');
  assert.equal(resolveCalendar('invalid','AD'),'AD');
  assert.equal(readCalendarPreference(null),null);
  assert.doesNotThrow(()=>writeCalendarPreference(null,'BS'));
});

test('full calendar months resolve to canonical inclusive AD dates', () => {
  assert.deepEqual(fullMonthContaining('2026-11-10','BS'),{from:'2026-10-18',to:'2026-11-16'});
  assert.deepEqual(calendarMonthRange(2083,8,'BS'),{from:'2026-11-17',to:'2026-12-15'});
  assert.deepEqual(fullMonthContaining('2024-02-15','AD'),{from:'2024-02-01',to:'2024-02-29'});
  assert.deepEqual(fullMonthContaining('2026-11-10','AD'),{from:'2026-11-01',to:'2026-11-30'});
  assert.equal(safeFullMonth('','BS'),null);
  assert.equal(safeFullMonth('2026-02-30','AD'),null);
});

test('changing display calendar derives month labels without rewriting report boundaries', () => {
  const range = Object.freeze({from:'2026-10-18',to:'2026-11-16'});
  assert.deepEqual(calendarMonthOf(range.from,'AD'),{year:2026,month:10});
  assert.deepEqual(calendarMonthOf(range.from,'BS'),{year:2083,month:7});
  assert.deepEqual(range,{from:'2026-10-18',to:'2026-11-16'});
  const source = readFileSync(new URL('../src/pages/MonthlySummary.jsx',import.meta.url),'utf8');
  assert.match(source,/calendarMonthOf\(exportDateFrom, dateSystem\)/);
  assert.match(source,/\[exportDateFrom, exportDateTo, filterDept, scope, rangeError\]/);
  assert.doesNotMatch(source,/setYear\(|setMonth\(/);
  const topbar = readFileSync(new URL('../src/components/layout/Topbar.jsx',import.meta.url),'utf8');
  assert.match(topbar,/aria-pressed=\{dateSystem === system\}/);
  assert.match(topbar,/setDisplayCalendar\(system\)/);
});

test('monthly report requests are scoped, cancelled and exports require a matching result', () => {
  const source = readFileSync(new URL('../src/pages/MonthlySummary.jsx',import.meta.url),'utf8');
  assert.match(source,/report\?\.scope === scope && !rangeError/);
  assert.match(source,/active = false; controller\.abort\(\)/);
  assert.match(source,/disabled=\{!summary \|\| !!error \|\| loading\}/);
});
