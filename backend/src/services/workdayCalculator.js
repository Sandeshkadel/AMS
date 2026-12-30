const DEFAULTS = Object.freeze({
  shiftStart: '10:00',
  shiftEnd: '18:00',
  halfDayStart: '14:00',
  halfDayCutoff: '13:00',
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  lunchAllowanceMinutes: 30,
  halfDayLunchAllowanceMinutes: 15,
  automaticHalfDayEnabled: true,
  doublePressWindowSeconds: 120,
});

function clockToSeconds(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  return hour * 3600 + minute * 60 + second;
}

function clockToMinutes(value) {
  const seconds = clockToSeconds(value);
  return seconds == null ? null : Math.floor(seconds / 60);
}

function formatMinutes(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const rounded = Math.trunc(Number(value));
  const sign = rounded < 0 ? '-' : '';
  const absolute = Math.abs(rounded);
  return sign + Math.floor(absolute / 60) + 'h ' + String(absolute % 60).padStart(2, '0') + 'm';
}

function dateTimeParts(record) {
  const source = String(record?.check_time || record?.timestamp || '').replace('T', ' ');
  const match = source.match(/^(\d{4}-\d{2}-\d{2})\s+([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?/);
  if (!match) return null;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4] || 0);
  return {
    date: match[1],
    hour,
    minute,
    second,
    minuteOfDay: hour * 60 + minute,
    secondsOfDay: hour * 3600 + minute * 60 + second,
    timestampKey: match[1] + ' ' + match[2] + ':' + match[3] + ':' + String(second).padStart(2, '0'),
  };
}

function currentClock(timezone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return {
    date: values.year + '-' + values.month + '-' + values.day,
    secondsOfDay: Number(values.hour) * 3600 + Number(values.minute) * 60 + Number(values.second),
  };
}

function emptyResult(date, state, errors = []) {
  return {
    date,
    state,
    status: state === 'in_progress' ? 'In progress' : state === 'upcoming' ? 'Upcoming' : 'Needs fix',
    dayType: 'full_day',
    requiredMinutes: null,
    workedMinutes: null,
    differenceMinutes: null,
    lateMinutes: 0,
    earlyMinutes: 0,
    totalAwayMinutes: 0,
    lunchBreakMinutes: 0,
    freeLunchMinutes: 0,
    excessAwayMinutes: 0,
    sessions: [],
    breaks: [],
    events: [],
    errors,
    counted: false,
  };
}

function calculateWorkday(records = [], options = {}) {
  const rules = { ...DEFAULTS, ...options };
  const date = String(rules.date || records?.[0]?.check_time || '').slice(0, 10);
  const nowClock = rules.businessDate && Number.isFinite(rules.currentSeconds)
    ? { date: rules.businessDate, secondsOfDay: rules.currentSeconds }
    : currentClock(rules.timezone, rules.now || new Date());
  const businessDate = rules.businessDate || nowClock.date;
  const shiftStart = clockToMinutes(rules.shiftStart);
  const shiftEnd = clockToMinutes(rules.shiftEnd);
  const halfDayStart = clockToMinutes(rules.halfDayStart);
  const halfDayCutoff = clockToMinutes(rules.halfDayCutoff);
  if ([shiftStart, shiftEnd, halfDayStart, halfDayCutoff].some((value) => value == null) || shiftEnd <= shiftStart) {
    return emptyResult(date, 'needs_fix', ['The configured working schedule is invalid.']);
  }

  const events = (Array.isArray(records) ? records : [])
    .map((record) => {
      const parts = dateTimeParts(record);
      if (!parts) return { record, parts: null, type: null };
      return {
        record,
        parts,
        type: record.check_type === 'check_in' ? 'IN' : record.check_type === 'check_out' ? 'OUT' : null,
      };
    })
    .sort((left, right) => {
      if (!left.parts && !right.parts) return Number(left.record?.id || 0) - Number(right.record?.id || 0);
      if (!left.parts) return 1;
      if (!right.parts) return -1;
      return left.parts.secondsOfDay - right.parts.secondsOfDay || Number(left.record?.id || 0) - Number(right.record?.id || 0);
    });

  if (date > businessDate) return emptyResult(date, 'upcoming');
  const manualType = String(rules.manualDayType || '').toLowerCase();
  const isToday = date === businessDate;
  if (!events.length && ['absent', 'leave'].includes(manualType)) {
    const result = emptyResult(date, isToday ? 'in_progress' : 'ok');
    result.status = manualType === 'absent' ? 'Absent' : 'Leave';
    result.dayType = manualType;
    result.requiredMinutes = 0;
    result.workedMinutes = 0;
    result.differenceMinutes = 0;
    result.counted = false;
    return result;
  }
  if (!events.length && ['official_duty', 'work_from_home', 'training', 'business_trip'].includes(manualType)) {
    const credit = Math.max(0, Number(rules.fullDayMinutes) || DEFAULTS.fullDayMinutes);
    const result = emptyResult(date, isToday ? 'in_progress' : 'ok');
    result.status = manualType.replace(/_/g, ' ');
    result.dayType = manualType;
    result.requiredMinutes = credit;
    result.workedMinutes = credit;
    result.differenceMinutes = 0;
    result.counted = !isToday;
    return result;
  }
  if (!events.length && isToday) return emptyResult(date, 'in_progress');
  if (!events.length && manualType === 'half_day') {
    const required = Math.max(0, Number(rules.halfDayMinutes) || DEFAULTS.halfDayMinutes);
    const result = emptyResult(date, isToday ? 'in_progress' : 'ok');
    result.status = 'Half day';
    result.dayType = 'half_day';
    result.requiredMinutes = required;
    result.workedMinutes = 0;
    result.differenceMinutes = -required;
    result.counted = !isToday;
    return result;
  }
  if (!events.length) return emptyResult(date, 'needs_fix', ['No attendance punches were recorded.']);

  const errors = [];
  const normalized = [];
  let previousRawEvent = null;
  const doublePressWindowSeconds = Math.max(0, Number(rules.doublePressWindowSeconds) || 0);
  for (const event of events) {
    if (!event.parts) {
      errors.push('A punch has an invalid date or time.');
      previousRawEvent = event;
      continue;
    }
    if (event.parts.date !== date) {
      errors.push('A punch belongs to a different date.');
      previousRawEvent = event;
      continue;
    }
    if (!event.type) {
      errors.push('A punch has an unsupported type.');
      previousRawEvent = event;
      continue;
    }
    if (event.parts.secondsOfDay > nowClock.secondsOfDay && date === businessDate) {
      errors.push('A punch is in the future at ' + event.parts.timestampKey.slice(11, 16) + '.');
    }
    if (previousRawEvent?.parts?.timestampKey === event.parts.timestampKey) {
      errors.push('Two punches have the same timestamp at ' + event.parts.timestampKey.slice(11, 16) + '.');
    }
    const immediatelyRepeated = previousRawEvent?.type === event.type && previousRawEvent?.parts &&
      (event.parts.secondsOfDay - previousRawEvent.parts.secondsOfDay) <= doublePressWindowSeconds;
    if (immediatelyRepeated && doublePressWindowSeconds > 0) {
      event.ignored = true;
      event.ignoredReason = 'Repeated ' + event.type + ' within the ' + Math.round(doublePressWindowSeconds / 60) + '-minute double-press window.';
      previousRawEvent = event;
      continue;
    }
    normalized.push(event);
    previousRawEvent = event;
  }

  if (normalized.length) {
    if (normalized[0].type !== 'IN') {
      errors.push('The first punch must be IN; found OUT at ' + normalized[0].parts.timestampKey.slice(11, 16) + '.');
    }
    for (let index = 1; index < normalized.length; index += 1) {
      if (normalized[index].type === normalized[index - 1].type) {
        errors.push('Expected ' + (normalized[index - 1].type === 'IN' ? 'OUT' : 'IN') + ' after ' +
          normalized[index - 1].type + '; found repeated ' + normalized[index].type + ' at ' +
          normalized[index].parts.timestampKey.slice(11, 16) + '.');
      }
    }
  }

  const last = normalized[normalized.length - 1];
  const hasOpenSession = !!last && last.type === 'IN';
  if (hasOpenSession && !isToday) errors.push('The final punch must be OUT; the last IN has no matching OUT.');
  if (hasOpenSession && isToday) errors.push('Waiting for the matching OUT punch; today is still in progress.');

  const eventsForDisplay = events.filter((event) => event.parts && event.type).map((event, index) => ({
    id: Number(event.record?.id || 0),
    time: event.parts.timestampKey.slice(11, 16),
    check_time: event.record?.check_time || event.parts.timestampKey,
    check_type: event.type === 'IN' ? 'check_in' : 'check_out',
    label: event.type,
    source: event.record?.source || 'device',
    verification_type: event.record?.verification_type || null,
    notes: event.record?.notes || '',
    device_raw_state: event.record?.device_raw_state ?? event.record?.raw_state ?? null,
    index,
    ignored: Boolean(event.ignored),
    ignored_reason: event.ignoredReason || null,
  }));

  if (errors.length) {
    const state = hasOpenSession && isToday && !errors.some((error) => /future|same timestamp|repeated|first punch|different date|unsupported type/i.test(error))
      ? 'in_progress'
      : 'needs_fix';
    const provisionalSessions = [];
    let clearSequenceLength = normalized.length;
    if (normalized[0]?.type !== 'IN') clearSequenceLength = 0;
    for (let index = 1; index < normalized.length; index += 1) {
      if (normalized[index].type === normalized[index - 1].type ||
          normalized[index].parts.timestampKey === normalized[index - 1].parts.timestampKey) {
        clearSequenceLength = index;
        break;
      }
    }
    const clearEvents = normalized.slice(0, clearSequenceLength);
    for (let index = 0; index < clearEvents.length; index += 2) {
      const inEvent = clearEvents[index];
      const outEvent = clearEvents[index + 1];
      if (!inEvent || !outEvent || inEvent.type !== 'IN' || outEvent.type !== 'OUT') continue;
      provisionalSessions.push({
        in_time: inEvent.parts.timestampKey.slice(11, 16),
        out_time: outEvent.parts.timestampKey.slice(11, 16),
        in_id: Number(inEvent.record?.id || 0),
        out_id: Number(outEvent.record?.id || 0),
        durationMinutes: Math.max(0, Math.floor(outEvent.parts.secondsOfDay / 60) - Math.floor(inEvent.parts.secondsOfDay / 60)),
      });
    }
    const result = emptyResult(date, state, [...new Set(errors)]);
    result.events = eventsForDisplay;
    result.sessions = provisionalSessions;
    result.status = state === 'in_progress' ? 'In progress' : 'Needs fix';
    result.openSession = hasOpenSession;
    return result;
  }

  const first = normalized[0];
  const lastOut = normalized[normalized.length - 1];
  const autoHalfDay = rules.automaticHalfDayEnabled !== false && manualType !== 'present' &&
    first.parts.minuteOfDay >= halfDayCutoff && first.parts.minuteOfDay < shiftEnd;
  const isHalfDay = manualType === 'half_day' || autoHalfDay;
  const dayType = isHalfDay ? 'half_day' : manualType || 'full_day';

  if (['absent', 'leave'].includes(manualType)) {
    const result = emptyResult(date, 'ok');
    result.status = manualType === 'absent' ? 'Absent' : 'Leave';
    result.dayType = manualType;
    result.events = eventsForDisplay;
    result.counted = false;
    result.requiredMinutes = 0;
    result.workedMinutes = 0;
    result.differenceMinutes = 0;
    return result;
  }

  const fullRequired = Math.max(0, Number(rules.fullDayMinutes) || DEFAULTS.fullDayMinutes);
  const halfRequired = Math.max(0, Number(rules.halfDayMinutes) || DEFAULTS.halfDayMinutes);
  const targetMinutes = isHalfDay ? halfRequired : fullRequired;
  const effectiveStart = isHalfDay ? halfDayStart : shiftStart;
  const effectiveEnd = shiftEnd;
  const lunchAllowance = Math.max(0, Number(isHalfDay ? rules.halfDayLunchAllowanceMinutes : rules.lunchAllowanceMinutes) || 0);

  const sessions = [];
  for (let index = 0; index < normalized.length; index += 2) {
    const inEvent = normalized[index];
    const outEvent = normalized[index + 1];
    if (!inEvent || !outEvent) continue;
    const clippedStart = Math.max(inEvent.parts.secondsOfDay, effectiveStart * 60);
    const clippedEnd = Math.min(outEvent.parts.secondsOfDay, effectiveEnd * 60);
    sessions.push({
      in_time: inEvent.parts.timestampKey.slice(11, 16),
      out_time: outEvent.parts.timestampKey.slice(11, 16),
      in_id: Number(inEvent.record?.id || 0),
      out_id: Number(outEvent.record?.id || 0),
      durationMinutes: Math.max(0, Math.floor(outEvent.parts.secondsOfDay / 60) - Math.floor(inEvent.parts.secondsOfDay / 60)),
      creditedMinutes: Math.max(0, Math.floor(clippedEnd / 60) - Math.floor(clippedStart / 60)),
    });
  }

  const breaks = [];
  for (let index = 0; index < normalized.length - 1; index += 2) {
    const outEvent = normalized[index + 1];
    const nextIn = normalized[index + 2];
    if (!outEvent || !nextIn) continue;
    const clippedStart = Math.max(outEvent.parts.secondsOfDay, effectiveStart * 60);
    const clippedEnd = Math.min(nextIn.parts.secondsOfDay, effectiveEnd * 60);
    const minutes = Math.max(0, Math.floor(clippedEnd / 60) - Math.floor(clippedStart / 60));
    if (minutes <= 0) continue;
    const touchesLunchWindow = clippedStart < 15 * 60 * 60 && clippedEnd > 12 * 60 * 60;
    const deviceMarkedLunch = Number(outEvent.record?.device_raw_state ?? outEvent.record?.raw_state) === 2
      && Number(nextIn.record?.device_raw_state ?? nextIn.record?.raw_state) === 3;
    breaks.push({
      from: outEvent.parts.timestampKey.slice(11, 16),
      to: nextIn.parts.timestampKey.slice(11, 16),
      minutes,
      deviceMarkedLunch,
      touchesLunchWindow,
    });
  }

  const deviceLunch = breaks.filter((item) => item.deviceMarkedLunch).sort((a, b) => b.minutes - a.minutes)[0];
  const lunchBreak = deviceLunch || breaks.filter((item) => item.touchesLunchWindow).sort((a, b) => b.minutes - a.minutes)[0] || null;
  const totalAwayMinutes = breaks.reduce((sum, item) => sum + item.minutes, 0);
  const lunchBreakMinutes = lunchBreak ? lunchBreak.minutes : 0;
  const freeLunchMinutes = Math.min(lunchAllowance, lunchBreakMinutes);
  const excessAwayMinutes = Math.max(0, totalAwayMinutes - freeLunchMinutes);

  const lateMinutes = Math.max(0, first.parts.minuteOfDay - effectiveStart);
  const earlyMinutes = Math.max(0, effectiveEnd - lastOut.parts.minuteOfDay);
  const lossMinutes = lateMinutes + earlyMinutes + excessAwayMinutes;
  const workedMinutes = Math.max(0, targetMinutes - lossMinutes);
  const differenceMinutes = workedMinutes - targetMinutes;

  if (['official_duty', 'work_from_home', 'training', 'business_trip'].includes(manualType)) {
    const result = emptyResult(date, 'ok');
    result.status = manualType.replace(/_/g, ' ');
    result.dayType = manualType;
    result.events = eventsForDisplay;
    result.sessions = sessions;
    result.requiredMinutes = fullRequired;
    result.workedMinutes = fullRequired;
    result.differenceMinutes = 0;
    result.counted = true;
    return result;
  }

  return {
    date,
    state: isToday ? 'in_progress' : 'ok',
    status: isToday ? 'In progress' : isHalfDay ? 'Half day' : 'OK',
    dayType,
    requiredMinutes: targetMinutes,
    workedMinutes,
    differenceMinutes,
    lateMinutes,
    earlyMinutes,
    totalAwayMinutes,
    lunchBreakMinutes,
    freeLunchMinutes,
    excessAwayMinutes,
    sessions,
    breaks,
    events: eventsForDisplay,
    errors: [],
    counted: !isToday,
    shiftStart: effectiveStart,
    shiftEnd: effectiveEnd,
  };
}

module.exports = {
  DEFAULTS,
  clockToSeconds,
  clockToMinutes,
  formatMinutes,
  calculateWorkday,
};
