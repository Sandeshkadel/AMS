// Removes near-identical consecutive punches (e.g. a double punch recorded by a
// device within a few seconds). Sorts ascending and keeps a punch only when it
// is at least `minGapMs` after the previously kept punch. `minGapMs <= 0`
// disables the cleanup.
function dedupePunches(times = [], minGapMs) {
  const sorted = [...times].sort((a, b) => a - b);
  if (sorted.length === 0 || !minGapMs || minGapMs <= 0) return sorted;
  const cleaned = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].getTime() - cleaned[cleaned.length - 1].getTime() >= minGapMs) {
      cleaned.push(sorted[i]);
    }
  }
  return cleaned;
}

function pairPunchSessions(checkInTimes = [], checkOutTimes = [], minGapMs) {
  // Only adjacent IN -> OUT pairs represent a confirmed working session.
  // Repeated IN makes the current session ambiguous: do not invent an OUT or
  // calculate hours until a later, unambiguous IN -> OUT pair begins.
  const events = [
    ...dedupePunches(checkInTimes, minGapMs).map((time) => ({ time, type: 'in' })),
    ...dedupePunches(checkOutTimes, minGapMs).map((time) => ({ time, type: 'out' })),
  ].sort((a, b) => a.time - b.time || (a.type === b.type ? 0 : a.type === 'out' ? -1 : 1));

  const sessions = [];
  let pendingIn = null;
  let ambiguous = false;

  for (const event of events) {
    if (event.type === 'in') {
      if (ambiguous) continue;
      if (pendingIn) {
        pendingIn = null;
        ambiguous = true;
      } else {
        pendingIn = event.time;
      }
    } else if (ambiguous) {
      // Consume the uncertain group's checkout without treating it as proof
      // that either previous Check In was correct.
      ambiguous = false;
      pendingIn = null;
    } else if (pendingIn) {
      if (event.time > pendingIn) sessions.push({ in: pendingIn, out: event.time });
      pendingIn = null;
    }
  }
  if (pendingIn && !ambiguous) sessions.push({ in: pendingIn, out: null });
  return sessions;
}

// Builds read-only normalized sessions. Never silently change the type of a
// physical Check In/Out event: a repeated punch may be a device configuration
// issue, not permission to fabricate a checkout. Flag uncertain sequences so
// the operator can review original K40 evidence instead.
function normalizePunchSequence({ checkIns = [], checkOuts = [], otCheckIns = [], otCheckOuts = [], minGapMs, shiftEnd } = {}) {
  const repairs = [];

  // Exclude overtime punches that fall inside office hours. The cutoff is the
  // scheduled shift end on each punch's own date (a check-out after midnight
  // belongs to the following day's records and is handled per-day as today).
  const parsedEnd = parseShiftEnd(shiftEnd);
  const cleanOtIns = dedupePunches(otCheckIns, minGapMs);
  const cleanOtOuts = dedupePunches(otCheckOuts, minGapMs);
  const validOtIns = [];
  const validOtOuts = [];
  if (parsedEnd) {
    for (const time of cleanOtIns) {
      const cutoff = shiftEndCutoff(time, parsedEnd);
      if (time < cutoff) {
        repairs.push({ time, recorded: 'check_in', treated: 'excluded', is_overtime: true, reason: 'Overtime check-in during office hours; not counted as overtime' });
      } else {
        validOtIns.push(time);
      }
    }
    for (const time of cleanOtOuts) {
      const cutoff = shiftEndCutoff(time, parsedEnd);
      if (time < cutoff) {
        repairs.push({ time, recorded: 'check_out', treated: 'excluded', is_overtime: true, reason: 'Overtime check-out during office hours; not counted as overtime' });
      } else {
        validOtOuts.push(time);
      }
    }
  } else {
    validOtIns.push(...cleanOtIns);
    validOtOuts.push(...cleanOtOuts);
  }

  const normalizeTrack = (ins, outs, isOvertime) => {
    const cleanIns = dedupePunches(ins, minGapMs);
    const cleanOuts = dedupePunches(outs, minGapMs);
    const events = [
      ...cleanIns.map((time) => ({ type: 'check_in', time })),
      ...cleanOuts.map((time) => ({ type: 'check_out', time })),
    ].sort((a, b) => a.time - b.time);

    const reviews = [];
    let previousType = null;
    for (const event of events) {
      if (previousType === null && event.type === 'check_out') {
        reviews.push({
          time: event.time, recorded: event.type, treated: 'review',
          is_overtime: isOvertime,
          reason: 'Orphan Check Out. Review raw device evidence; no Check In was invented.',
        });
      } else if (previousType === event.type) {
        reviews.push({
          time: event.time, recorded: event.type, treated: 'review',
          is_overtime: isOvertime,
          reason: `Repeated ${event.type}. Original device punch type preserved; review required.`,
        });
      }
      previousType = event.type;
    }

    return {
      checkIns: events.filter((e) => e.type === 'check_in').map((e) => e.time),
      checkOuts: events.filter((e) => e.type === 'check_out').map((e) => e.time),
      repairs: reviews,
    };
  };

  const regular = normalizeTrack(checkIns, checkOuts, false);
  const overtime = normalizeTrack(validOtIns, validOtOuts, true);
  return {
    checkIns: regular.checkIns,
    checkOuts: regular.checkOuts,
    otCheckIns: overtime.checkIns,
    otCheckOuts: overtime.checkOuts,
    repairs: [...repairs, ...regular.repairs, ...overtime.repairs],
  };
}

function parseShiftEnd(shiftEnd) {
  if (!shiftEnd || typeof shiftEnd !== 'string') return null;
  const m = shiftEnd.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return { h: parseInt(m[1], 10), min: parseInt(m[2], 10) };
}

function shiftEndCutoff(time, parsedEnd) {
  const cutoff = new Date(time);
  cutoff.setHours(parsedEnd.h, parsedEnd.min, 0, 0);
  return cutoff;
}

function calculateDailyWorkingSummary(records = [], {
  mode = 'every_valid_pair',
  minGapMs = 0,
} = {}) {
  const safeMode = mode === 'first_in_last_out' ? 'first_in_last_out' : 'every_valid_pair';
  const sorted = [...(Array.isArray(records) ? records : [])]
    .filter((r) => r && r.check_time)
    .sort((a, b) => String(a.check_time).localeCompare(String(b.check_time)) || Number(a.id || 0) - Number(b.id || 0));

  const regular = sorted.filter((r) => !Number(r.is_overtime));
  const checkInTimes = [];
  const checkOutTimes = [];
  for (const r of regular) {
    const dt = new Date(String(r.check_time).replace(' ', 'T'));
    if (!Number.isFinite(dt.getTime())) continue;
    if (r.check_type === 'check_in') checkInTimes.push(dt);
    else if (r.check_type === 'check_out') checkOutTimes.push(dt);
  }

  const paired = pairPunchSessions(checkInTimes, checkOutTimes, minGapMs);
  const session_pairs = paired.map((s, idx) => ({
    session: idx + 1,
    in_time: s.in ? s.in.toISOString() : null,
    out_time: s.out ? s.out.toISOString() : null,
    duration_seconds: s.in && s.out && s.out > s.in ? Math.round((s.out.getTime() - s.in.getTime()) / 1000) : null,
    status: s.out ? 'complete' : 'open',
  }));

  const pairedSeconds = session_pairs.reduce((sum, s) => sum + Number(s.duration_seconds || 0), 0);

  let calculatedWorkSeconds = pairedSeconds;
  if (safeMode === 'first_in_last_out') {
    const allRegularTimes = [...checkInTimes, ...checkOutTimes].sort((a, b) => a - b);
    if (allRegularTimes.length >= 2) {
      const span = Math.round((allRegularTimes[allRegularTimes.length - 1].getTime() - allRegularTimes[0].getTime()) / 1000);
      calculatedWorkSeconds = span > 0 ? span : 0;
    } else {
      calculatedWorkSeconds = 0;
    }
  }

  const anomalies = [];
  if (regular.length > 4) {
    anomalies.push({
      code: 'extra_punches',
      label: `${regular.length} punches (+${regular.length - 4})`,
    });
  }

  const normalized = normalizePunchSequence({
    checkIns: checkInTimes,
    checkOuts: checkOutTimes,
    minGapMs,
  });
  for (const r of normalized.repairs || []) {
    if (r.reason?.includes('Orphan Check Out')) {
      anomalies.push({ code: 'orphan_out', label: 'Orphan OUT', time: r.time?.toISOString?.() || null });
    } else if (r.reason?.includes('Repeated check_in')) {
      anomalies.push({ code: 'repeated_in', label: 'Repeated IN', time: r.time?.toISOString?.() || null });
    } else if (r.reason?.includes('Repeated check_out')) {
      anomalies.push({ code: 'repeated_out', label: 'Repeated OUT', time: r.time?.toISOString?.() || null });
    }
  }
  if (session_pairs.some((s) => s.status === 'open')) {
    anomalies.push({ code: 'missing_out', label: 'Missing OUT' });
  }

  // Deduplicate repeated anomaly codes while preserving first-seen order.
  const seenCodes = new Set();
  const uniqueAnomalies = anomalies.filter((item) => {
    if (seenCodes.has(item.code)) return false;
    seenCodes.add(item.code);
    return true;
  });

  return {
    hours_mode: safeMode,
    punch_count: sorted.length,
    regular_punch_count: regular.length,
    overflow_punches: regular.slice(4),
    session_pairs,
    calculated_work_seconds: calculatedWorkSeconds,
    anomalies: uniqueAnomalies,
    all_punches: sorted.map((r) => ({
      id: Number(r.id),
      check_time: r.check_time,
      check_type: r.check_type,
      is_overtime: Number(r.is_overtime) ? 1 : 0,
      device_raw_state: r.device_raw_state ?? null,
      source: r.source || null,
      notes: r.notes || null,
    })),
  };
}

module.exports = { pairPunchSessions, dedupePunches, normalizePunchSequence, calculateDailyWorkingSummary };
