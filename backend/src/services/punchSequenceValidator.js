function localClock(timezone = 'Asia/Kathmandu', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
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
    seconds: Number(values.hour) * 3600 + Number(values.minute) * 60 + Number(values.second),
  };
}

function partsOf(record) {
  const value = String(record?.check_time || '').replace('T', ' ');
  const match = value.match(/^(\d{4}-\d{2}-\d{2})\s+([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
  if (!match) return null;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4] || 0);
  return {
    date: match[1],
    seconds: hour * 3600 + minute * 60 + second,
    key: match[1] + ' ' + match[2] + ':' + match[3] + ':' + String(second).padStart(2, '0'),
  };
}

function validatePunchSequence(records = [], options = {}) {
  const date = String(options.date || '').slice(0, 10);
  const now = options.businessDate
    ? { date: options.businessDate, seconds: Number.isFinite(options.currentSeconds) ? options.currentSeconds : localClock(options.timezone).seconds }
    : localClock(options.timezone);
  const doublePressSeconds = Math.max(0, Number(options.doublePressWindowSeconds) || 0);
  const sorted = [...(Array.isArray(records) ? records : [])]
    .filter((record) => record && !Number(record.is_overtime))
    .map((record) => ({
      record,
      parts: partsOf(record),
      type: record.check_type === 'check_in' ? 'IN' : record.check_type === 'check_out' ? 'OUT' : null,
    }))
    .sort((left, right) => {
      if (!left.parts && !right.parts) return Number(left.record.id || 0) - Number(right.record.id || 0);
      if (!left.parts) return 1;
      if (!right.parts) return -1;
      return left.parts.seconds - right.parts.seconds || Number(left.record.id || 0) - Number(right.record.id || 0);
    });

  const issues = [];
  const addIssue = (code, message, record) => {
    const id = Number(record?.id || 0);
    issues.push({ code, key: code + ':' + id, message, punch_id: id || null });
  };
  const accepted = [];
  const ignoredIds = [];
  let previousRaw = null;
  const seenTimes = new Set();

  for (const event of sorted) {
    const record = event.record;
    if (!event.parts) {
      addIssue('invalid_time', 'A punch has an invalid date or time.', record);
      previousRaw = event;
      continue;
    }
    if (event.parts.date !== date) {
      addIssue('wrong_date', 'A punch belongs to another date.', record);
      previousRaw = event;
      continue;
    }
    if (event.parts.date > now.date) addIssue('future_date', 'A punch cannot be recorded for a future date.', record);
    if (!event.type) {
      addIssue('unsupported_type', 'A punch must be IN or OUT.', record);
      previousRaw = event;
      continue;
    }
    if (seenTimes.has(event.parts.key)) addIssue('duplicate_time', 'Two punches have the same timestamp.', record);
    seenTimes.add(event.parts.key);

    if (event.parts.date === now.date && event.parts.seconds > now.seconds) {
      addIssue('future_punch', 'A punch cannot be in the future.', record);
    }

    const isQuickDoublePress = previousRaw?.type === event.type && previousRaw.parts &&
      event.parts.seconds - previousRaw.parts.seconds <= doublePressSeconds &&
      event.parts.seconds >= previousRaw.parts.seconds;
    if (isQuickDoublePress && doublePressSeconds > 0) {
      ignoredIds.push(Number(record.id || 0));
      previousRaw = event;
      continue;
    }

    accepted.push(event);
    previousRaw = event;
  }

  if (accepted.length && accepted[0].type !== 'IN') {
    addIssue('first_must_be_in', 'The first punch must be IN.', accepted[0].record);
  }
  for (let index = 1; index < accepted.length; index += 1) {
    if (accepted[index].type === accepted[index - 1].type) {
      addIssue('must_alternate', 'Punches must alternate IN, OUT, IN, OUT.', accepted[index].record);
    }
  }

  const last = accepted[accepted.length - 1];
  if (last?.type === 'IN' && date < now.date) {
    addIssue('missing_final_out', 'A completed past day must end with OUT.', last.record);
  }

  return {
    valid: issues.length === 0,
    issues,
    ignoredIds,
    accepted: accepted.map((event) => event.record),
  };
}

function newlyIntroducedIssues(before, after) {
  const previous = new Set((before?.issues || []).map((issue) => issue.key));
  return (after?.issues || []).filter((issue) => !previous.has(issue.key));
}

module.exports = { validatePunchSequence, newlyIntroducedIssues, localClock };
