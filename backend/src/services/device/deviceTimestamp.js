const { normalizeDateTime } = require('../attendanceContracts');

const pad = n => String(n).padStart(2, '0');
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// A pull or package normally uses one timezone for thousands of events.
// Keep a single bounded formatter cache rather than constructing Intl per event.
let formatter = null;
let formatterZone = null;
function formatInstant(instant, timezone) {
  if (!formatter || formatterZone !== timezone) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year:'numeric', month:'2-digit', day:'2-digit',
      hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
    });
    formatterZone = timezone;
  }
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
  return parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second;
}

// The SDK's packed terminal clock is decoded using new Date(y,m,d,h,m,s)
// and full-history reads return Date.toString(). A different host timezone
// would silently shift the terminal's civil clock. Reject that disagreement
// instead of changing the historical ingest identity on replay.
function normalizeDeviceTimestamp(value, timezone = 'Asia/Kathmandu') {
  const fail = error => ({ value: null, error });
  let instant;
  let sdkCivil = null;
  if (value instanceof Date) {
    instant = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    const iso = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/i);
    const sdk = text.match(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT([+-]\d{4})(?: .*)?$/);
    if (iso) {
      if (!normalizeDateTime(iso[1] + ' ' + iso[2])) return fail('Invalid device timestamp.');
      instant = new Date(text.replace(' ', 'T'));
    } else if (sdk) {
      sdkCivil = normalizeDateTime(sdk[3] + '-' + pad(MONTHS.indexOf(sdk[1]) + 1) + '-' + sdk[2] + ' ' + sdk[4]);
      if (!sdkCivil) return fail('Invalid terminal clock timestamp.');
      instant = new Date(sdkCivil.replace(' ', 'T') + sdk[5].slice(0,3) + ':' + sdk[5].slice(3));
    } else {
      return fail('Device timestamp has no supported explicit timezone; review the source clock before importing.');
    }
  } else {
    return fail('Invalid device timestamp.');
  }
  if (!Number.isFinite(instant.getTime())) return fail('Invalid device timestamp.');
  try {
    const local = formatInstant(instant, timezone);
    if (!normalizeDateTime(local)) return fail('Invalid normalized device date.');
    if (sdkCivil && sdkCivil !== local) return fail('Terminal clock and AMS timezone disagree. Check the computer and organization timezone before importing.');
    return { value: local, error: null };
  } catch (_) {
    return fail('Invalid organization timezone; device attendance was not imported.');
  }
}

// Stored check_time is a civil timestamp. Encode it as UTC only for
// arithmetic, never as an instant in the host's local timezone.
function civilWindowStart(value, gapMs) {
  const normalized = normalizeDateTime(value);
  if (!normalized || !Number.isFinite(gapMs) || gapMs < 0) throw new Error('Invalid civil duplicate window.');
  return new Date(Date.parse(normalized.replace(' ', 'T') + 'Z') - gapMs).toISOString().slice(0,19).replace('T',' ');
}

module.exports = { normalizeDeviceTimestamp, civilWindowStart };
