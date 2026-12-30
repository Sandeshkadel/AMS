const { normalizeDateTime } = require('./attendanceContracts');
const { dedupePunches, pairPunchSessions } = require('./punchSession');

const REVIEW_MESSAGES = {
  invalid_timestamp: 'Invalid or out-of-day regular punch timestamp.',
  invalid_type: 'Unknown regular punch type.',
  duplicate_suppressed: 'Nearby regular punches were suppressed by the duplicate interval.',
  simultaneous_punches: 'Multiple regular punches share the same timestamp.',
  orphan_checkout: 'A regular check-out has no preceding check-in.',
  repeated_checkin: 'Repeated regular check-in before check-out.',
  missing_checkout: 'A regular check-in has no following check-out.',
};

// Canonical stored punches are organization-local civil timestamps, not
// instants. UTC encoding here is arithmetic only, avoiding host DST/timezone
// effects. No timestamps are rewritten and no cross-midnight pairing guessed.
function assessRegularPunches(records, { date, minGapMs = 0 } = {}) {
  const issues = new Set();
  const ins = [], outs = [];
  let punchCount = 0;
  for (const record of records || []) {
    if (Number(record.is_overtime || 0) !== 0) continue;
    punchCount++;
    const normalized = normalizeDateTime(record.check_time);
    if (!normalized || (date && normalized.slice(0, 10) !== date)) {
      issues.add('invalid_timestamp');
      continue;
    }
    const time = new Date(normalized.replace(' ', 'T') + 'Z');
    if (record.check_type === 'check_in') ins.push(time);
    else if (record.check_type === 'check_out') outs.push(time);
    else issues.add('invalid_type');
  }
  const allTimes = [...ins, ...outs].map(time => time.getTime());
  if (new Set(allTimes).size !== allTimes.length) issues.add('simultaneous_punches');
  const cleanIns = dedupePunches(ins, minGapMs);
  const cleanOuts = dedupePunches(outs, minGapMs);
  if (cleanIns.length + cleanOuts.length < ins.length + outs.length) issues.add('duplicate_suppressed');
  const events = [
    ...cleanIns.map(time => ({ time, type: 'in' })),
    ...cleanOuts.map(time => ({ time, type: 'out' })),
  ].sort((a, b) => a.time - b.time || (a.type === b.type ? 0 : a.type === 'out' ? -1 : 1));
  let open = false;
  for (const event of events) {
    if (event.type === 'in') {
      if (open) issues.add('repeated_checkin');
      open = true;
    } else {
      if (!open) issues.add('orphan_checkout');
      open = false;
    }
  }
  if (open) issues.add('missing_checkout');
  // Reuse the existing conservative session pairing rules. If timestamps or
  // types are ambiguous, no reliable elapsed value is returned for this day.
  const unreliable = ['invalid_timestamp', 'invalid_type', 'simultaneous_punches'].some(code => issues.has(code));
  const pairs = unreliable ? [] : pairPunchSessions(cleanIns, cleanOuts, 0)
    .filter(session => session.out && session.out > session.in);
  const codes = [...issues].sort();
  return {
    state: punchCount === 0 ? 'no_punches' : codes.length ? 'needs_review' : 'balanced',
    punch_count: punchCount,
    paired_session_count: unreliable ? null : pairs.length,
    paired_seconds: unreliable ? null : pairs.reduce((seconds, pair) => seconds + (pair.out - pair.in) / 1000, 0),
    issue_codes: codes,
    issues: codes.map(code => REVIEW_MESSAGES[code]),
  };
}

function regularRecordsFromDailyRow(row) {
  const records = [];
  for (const [field, type] of [['check_ins', 'check_in'], ['check_outs', 'check_out']]) {
    if (typeof row[field] !== 'string' || !row[field]) continue;
    for (const timestamp of row[field].split(',')) records.push({ check_time: timestamp.trim(), check_type: type });
  }
  return records;
}

// Advisory flags only. Explicit day corrections keep their established
// precedence; today is still open. Missing evidence is not an unpaid verdict.
function historicalReviewReasons({ row, category, day, today, onManualLeave }) {
  if (!row || day >= today || row.day_status_correction) return [];
  const evidence = row.regular_evidence;
  if (!evidence || evidence.punch_count === 0) return [];
  const reasons = [...evidence.issues];
  // A valid short day is a measured attendance deficit, not a malformed punch sequence.
  // The canonical calculator reports its exact difference instead of relabelling it for review.
  if (onManualLeave) reasons.push('Regular attendance evidence overlaps an approved leave date.');
  return reasons;
}

module.exports = { assessRegularPunches, regularRecordsFromDailyRow, historicalReviewReasons };
