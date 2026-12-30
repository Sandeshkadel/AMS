import {
  adToBs, bsToAd, weekdayName, bsMonthName, BS_MIN_YEAR, BS_MAX_YEAR, bsMonthRange,
} from './bikramSambat.js';

const DIGITS = '०१२३४५६७८९';
const MONTHS_NE = ['बैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज', 'कार्तिक', 'मंसिर', 'पुस', 'माघ', 'फागुन', 'चैत'];
const DAYS_NE = {
  Sunday: 'आइतबार', Monday: 'सोमबार', Tuesday: 'मंगलबार', Wednesday: 'बुधबार',
  Thursday: 'बिहीबार', Friday: 'शुक्रबार', Saturday: 'शनिबार',
};

export const AD_MIN = bsMonthRange(BS_MIN_YEAR, 1).startAd;
export const AD_MAX = bsMonthRange(BS_MAX_YEAR, 12).endAd;
export const toNepaliDigits = (value) => String(value).replace(/[0-9]/g, (digit) => DIGITS[Number(digit)]);
export const fromNepaliDigits = (value) => String(value).replace(/[०-९]/g, (digit) => String(DIGITS.indexOf(digit)));

// The converter is date-only. Do not accept timestamps or silently normalize invalid days.
export function convertDate(source, input) {
  if (source !== 'AD' && source !== 'BS') throw new RangeError('Choose AD or BS.');
  const raw = fromNepaliDigits(input).trim();
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
  if (!match) throw new RangeError('Enter a date in YYYY-MM-DD format.');
  const normalized = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
  const ad = source === 'AD' ? normalized : bsToAd(normalized);
  const bs = adToBs(ad);
  const [year, month, day] = bs.split('-').map(Number);
  const weekday = weekdayName(ad);
  return {
    ad, bs, weekday, weekdayNe: DAYS_NE[weekday],
    bsMonth: bsMonthName(month),
    bsLabelNe: toNepaliDigits(day) + ' ' + MONTHS_NE[month - 1] + ' ' + toNepaliDigits(year),
    verifiedYear: year === 2082 || year === 2083,
  };
}

export function todayInNepal(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return [get('year'), get('month'), get('day')].join('-');
}
