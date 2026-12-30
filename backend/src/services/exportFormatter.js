// Deduplicate near-identical consecutive punches before alternating into
// check-ins / check-outs. A device double punch (e.g. two check-outs recorded
// a few seconds apart) would otherwise shift the alternation and produce bogus
// sessions. `minGapMs <= 0` disables the cleanup.
function sequencePunches(punches = [], minGapMs) {
  const sorted = [...punches].sort((a, b) => a - b);
  const cleaned = dedupePunches(sorted, minGapMs);
  const checkIns = [];
  const checkOuts = [];
  cleaned.forEach((time, index) => {
    if (index % 2 === 0) checkIns.push(time);
    else checkOuts.push(time);
  });
  return { checkIns, checkOuts };
}

function dedupePunches(times = [], minGapMs) {
  if (times.length === 0 || !minGapMs || minGapMs <= 0) return times;
  const cleaned = [times[0]];
  for (let i = 1; i < times.length; i += 1) {
    if (times[i].getTime() - cleaned[cleaned.length - 1].getTime() >= minGapMs) {
      cleaned.push(times[i]);
    }
  }
  return cleaned;
}

// Builds the Check In / Check Out / Check In 2 / Check Out 2 display columns
// straight from the actual punches in the database (paired by session order).
// No time-window guessing: each column maps to one real punch, so a value is
// never duplicated across columns.
function buildDisplayPunchColumns({ checkIns = [], checkOuts = [], otCheckIns = [], otCheckOuts = [] } = {}) {
  const regularIns = [...checkIns].sort((a, b) => a - b);
  const regularOuts = [...checkOuts].sort((a, b) => a - b);
  const otIns = [...otCheckIns].sort((a, b) => a - b);
  const otOuts = [...otCheckOuts].sort((a, b) => a - b);

  return {
    'Check In': regularIns[0] || null,
    'Check Out': regularOuts[0] || null,
    'Check In 2': regularIns[1] || null,
    'Check Out 2': regularOuts[1] || null,
    'OT Check In': otIns[0] || null,
    'OT Check Out': otOuts[0] || null,
  };
}

function buildExportEventSummary({ checkIns = [], checkOuts = [], otCheckIns = [], otCheckOuts = [] } = {}) {
  const standardEvents = [
    ...checkIns.map((time) => ({ time, label: 'Check In' })),
    ...checkOuts.map((time) => ({ time, label: 'Check Out' })),
  ].sort((a, b) => a.time - b.time);

  const otEvents = [
    ...otCheckIns.map((time) => ({ time, label: 'OT In' })),
    ...otCheckOuts.map((time) => ({ time, label: 'OT Out' })),
  ].sort((a, b) => a.time - b.time);

  const regularSessions = [];
  const regIns = [...checkIns].sort((a, b) => a - b);
  const regOuts = [...checkOuts].sort((a, b) => a - b);
  const regLen = Math.min(regIns.length, regOuts.length);
  for (let i = 0; i < regLen; i += 1) {
    regularSessions.push({ session: i + 1, in: regIns[i], out: regOuts[i] });
  }
  if (regIns.length > regOuts.length) {
    regularSessions.push({ session: regularSessions.length + 1, in: regIns[regOuts.length], out: null });
  }

  const otSessions = [];
  const otIn = [...otCheckIns].sort((a, b) => a - b);
  const otOut = [...otCheckOuts].sort((a, b) => a - b);
  const otLen = Math.min(otIn.length, otOut.length);
  for (let i = 0; i < otLen; i += 1) {
    otSessions.push({ session: i + 1, in: otIn[i], out: otOut[i] });
  }
  if (otIn.length > otOut.length) {
    otSessions.push({ session: otSessions.length + 1, in: otIn[otOut.length], out: null });
  }

  return {
    standardEvents: standardEvents.map((e) => `${e.label}: ${e.time.toISOString()}`).join(' | '),
    otEvents: otEvents.map((e) => `${e.label}: ${e.time.toISOString()}`).join(' | '),
    sessionBreakdown: regularSessions.map((s) => `Session ${s.session}: ${s.in.toISOString()} → ${s.out ? s.out.toISOString() : 'open'}`).join(' | '),
    otSessionBreakdown: otSessions.map((s) => `OT Session ${s.session}: ${s.in.toISOString()} → ${s.out ? s.out.toISOString() : 'open'}`).join(' | '),
  };
}

function formatAllPunchesText(records = []) {
  const sorted = [...(Array.isArray(records) ? records : [])]
    .filter((record) => record && record.check_time)
    .sort((left, right) => String(left.check_time).localeCompare(String(right.check_time)));

  return sorted.map((record) => {
    const time = String(record.check_time).replace('T', ' ').split(/\s+/)[1]?.slice(0, 8) || String(record.check_time);
    const direction = record.check_type === 'check_out' ? 'OUT' : 'IN';
    const overtime = Number(record.is_overtime) ? ' (OT)' : '';
    const rawState = record.device_raw_state == null ? '' : ' [K40 ' + record.device_raw_state + ']';
    return time + ' ' + direction + overtime + rawState;
  }).join(' | ');
}

function buildExportSessionColumns({ checkIns = [], checkOuts = [], otCheckIns = [], otCheckOuts = [], maxSessions = 1 } = {}) {
  const safeMax = Math.max(1, Math.min(12, parseInt(maxSessions, 10) || 1));
  const headers = [];
  const values = {};

  for (let i = 1; i <= safeMax; i += 1) {
    headers.push(`Session ${i} Check In`, `Session ${i} Check Out`);
    const regIns = [...checkIns].sort((a, b) => a - b);
    const regOuts = [...checkOuts].sort((a, b) => a - b);
    values[`Session ${i} Check In`] = regIns[i - 1] || null;
    values[`Session ${i} Check Out`] = regOuts[i - 1] || null;
  }

  for (let i = 1; i <= safeMax; i += 1) {
    headers.push(`OT Session ${i} Check In`, `OT Session ${i} Check Out`);
    const otIns = [...otCheckIns].sort((a, b) => a - b);
    const otOuts = [...otCheckOuts].sort((a, b) => a - b);
    values[`OT Session ${i} Check In`] = otIns[i - 1] || null;
    values[`OT Session ${i} Check Out`] = otOuts[i - 1] || null;
  }

  return { headers, values };
}

function collectExportSessionHeaders(rows = []) {
  const headerSet = new Set();
  rows.forEach((row) => {
    if (!row || typeof row !== 'object') return;
    Object.keys(row).forEach((key) => {
      if (key.startsWith('Session ') || key.startsWith('OT Session ')) {
        headerSet.add(key);
      }
    });
  });

  return Array.from(headerSet).sort((a, b) => {
    const aNum = Number((a.match(/\d+/) || [0])[0]);
    const bNum = Number((b.match(/\d+/) || [0])[0]);
    if (aNum !== bNum) return aNum - bNum;
    return a.localeCompare(b);
  });
}

module.exports = { buildExportEventSummary, buildExportSessionColumns, collectExportSessionHeaders, buildDisplayPunchColumns, sequencePunches, dedupePunches, formatAllPunchesText };
