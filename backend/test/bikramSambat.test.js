const test = require('node:test');
const assert = require('node:assert/strict');
const calendar = require('../src/utils/bikramSambat');

// Published calendar anchors, not values computed from the implementation.
const anchors = {
  "2024-04-12": "2080-12-30",
  "2024-04-13": "2081-01-01",
  "2025-04-14": "2082-01-01",
  "2025-05-15": "2082-02-01",
  "2025-09-17": "2082-06-01",
  "2025-11-17": "2082-08-01",
  "2026-04-14": "2083-01-01",
  "2026-10-18": "2083-07-01",
  "2026-10-26": "2083-07-09",
  "2026-11-16": "2083-07-30",
  "2026-11-17": "2083-08-01",
  "2026-11-24": "2083-08-08",
  "2026-12-15": "2083-08-29",
  "2026-12-16": "2083-09-01",
  "2027-01-15": "2083-10-01",
  "2027-04-13": "2083-12-30",
  "2027-04-14": "2084-01-01"
};
const exportDates = {
  "2026-10-26": "2083-07-09",
  "2026-10-27": "2083-07-10",
  "2026-10-28": "2083-07-11",
  "2026-10-29": "2083-07-12",
  "2026-10-30": "2083-07-13",
  "2026-11-01": "2083-07-15",
  "2026-11-02": "2083-07-16",
  "2026-11-03": "2083-07-17",
  "2026-11-04": "2083-07-18",
  "2026-11-05": "2083-07-19",
  "2026-11-06": "2083-07-20",
  "2026-11-08": "2083-07-22",
  "2026-11-09": "2083-07-23",
  "2026-11-10": "2083-07-24",
  "2026-11-15": "2083-07-29",
  "2026-11-16": "2083-07-30",
  "2026-11-17": "2083-08-01",
  "2026-11-18": "2083-08-02",
  "2026-11-19": "2083-08-03",
  "2026-11-20": "2083-08-04",
  "2026-11-22": "2083-08-06",
  "2026-11-23": "2083-08-07",
  "2026-11-24": "2083-08-08"
};

test('published calendar anchors and all distinct dates from the reported export', () => {
  for (const [ad, bs] of Object.entries({ ...anchors, ...exportDates })) {
    assert.equal(calendar.adToBs(ad), bs, ad);
    assert.equal(calendar.bsToAd(bs), ad, bs);
  }
  assert.equal(calendar.weekdayName('2026-11-24'), 'Tuesday');
  assert.equal(calendar.weekdayName('2026-11-16'), 'Monday');
});

test('Kartik and Mangsir month ranges match the published 2083 calendar', () => {
  assert.deepEqual(calendar.bsMonthRange(2083, 7), {
    startAd: '2026-10-18', endAd: '2026-11-16', days: 30, nextMonthStartAd: '2026-11-17',
  });
  assert.deepEqual(calendar.bsMonthRange(2083, 8), {
    startAd: '2026-11-17', endAd: '2026-12-15', days: 29, nextMonthStartAd: '2026-12-16',
  });
});

test('all supported table dates round trip, with no month/year gaps or overlaps', () => {
  let previous;
  for (let year = calendar.BS_MIN_YEAR; year <= calendar.BS_MAX_YEAR; year++) {
    for (let month = 1; month <= 12; month++) {
      const range = calendar.bsMonthRange(year, month);
      if (previous) assert.equal(range.startAd, previous);
      for (let day = 1; day <= range.days; day++) {
        const bs = [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
        const ad = calendar.bsToAd(bs);
        assert.equal(calendar.adToBs(ad), bs);
        assert.equal(ad, calendar.addDays(range.startAd, day - 1));
      }
      previous = range.nextMonthStartAd;
    }
  }
});

test('rejects invalid dates and does not silently normalize month overflow', () => {
  assert.throws(() => calendar.adToBs('2026-02-30'), RangeError);
  assert.throws(() => calendar.bsToAd('2083-08-30'), RangeError);
  assert.throws(() => calendar.bsToAd('2083-13-01'), RangeError);
  assert.throws(() => calendar.adToBs('1900-01-01'), RangeError);
  assert.equal(calendar.daysInBsMonth(1969, 12), 0);
  assert.equal(calendar.daysInBsMonth(2101, 1), 0);
  assert.equal(calendar.adToBs('2026-11-24T00:00:00.000Z'), '2083-08-08');
  assert.equal(calendar.adToBs(new Date(2026, 10, 24)), '2083-08-08');
});

test('frontend and backend consume the same calendar functions', async () => {
  const frontend = await import('../../frontend/src/utils/bikramSambat.js');
  assert.equal(frontend.adToBs, calendar.adToBs);
  assert.equal(frontend.bsToAd, calendar.bsToAd);
  assert.equal(frontend.bsMonthRange, calendar.bsMonthRange);
  assert.equal(frontend.bsToday, calendar.bsToday);
});
