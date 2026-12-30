import test from 'node:test';
import assert from 'node:assert/strict';
import { convertDate, toNepaliDigits, fromNepaliDigits, todayInNepal, AD_MIN, AD_MAX } from '../src/utils/dateConverter.js';

test('converter uses the same calendar for AD, BS, weekday and Nepali display', () => {
  const row = convertDate('AD', '2026-11-24');
  assert.equal(row.bs, '2083-08-08');
  assert.equal(row.weekday, 'Tuesday');
  assert.equal(row.weekdayNe, 'मंगलबार');
  assert.equal(row.bsLabelNe, '८ मंसिर २०८३');
  assert.deepEqual(convertDate('BS', '२०८३/८/८'), row);
  assert.deepEqual(convertDate('AD', '२०२६-११-२४'), row);
  assert.equal(row.verifiedYear, true);
});

test('converter retains correct month boundaries and does not accept impossible dates or timestamps', () => {
  assert.equal(convertDate('AD', '2026-11-16').bs, '2083-07-30');
  assert.equal(convertDate('BS', '2083-08-01').ad, '2026-11-17');
  assert.equal(convertDate('BS', '2083-08-29').ad, '2026-12-15');
  for (const [source, date] of [['AD','2026-02-30'], ['BS','2083-08-30'], ['AD','2026-11-24T00:00:00'], ['AD',''], ['BS','2101-01-01'], ['AD','1900-01-01'], ['unknown','2083-08-01']]) {
    assert.throws(() => convertDate(source, date), RangeError);
  }
});

test('range, numeral round trip, provisional warning and Nepal today are consistent', () => {
  assert.equal(convertDate('AD', AD_MIN).bs, '1970-01-01');
  assert.equal(convertDate('AD', AD_MAX).bs.slice(0, 4), '2100');
  assert.equal(convertDate('BS', '2084-01-01').verifiedYear, false);
  assert.equal(fromNepaliDigits(toNepaliDigits('2083-08-08')), '2083-08-08');
  assert.equal(todayInNepal(new Date('2026-11-24T18:14:59Z')), '2026-11-24');
  assert.equal(todayInNepal(new Date('2026-11-24T18:15:00Z')), '2026-11-25');
});
