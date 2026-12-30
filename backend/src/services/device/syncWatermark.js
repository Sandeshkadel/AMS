'use strict';

const DEFAULT_OVERLAP_MS = 5 * 60 * 1000;
const DEFAULT_MAX_FUTURE_SKEW_MS = 60 * 60 * 1000;

function extractAttendanceCount(rawSize) {
  if (typeof rawSize === 'number') return parseCount(rawSize);
  if (!rawSize || typeof rawSize !== 'object') return null;
  return parseCount(
    rawSize.logCounts ?? rawSize.logCount ?? rawSize.attendanceCount ?? rawSize.size ?? null
  );
}

function parseCount(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.floor(num);
}

function parseTimestampMs(raw) {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Decides whether a full K40 buffer download can be skipped using the fast
 * getAttendanceSize() count check. Fails open (never skips) if counts are
 * unavailable, forceFull is requested, or the terminal buffer shrunk.
 */
function shouldSkipFullPull({ remoteSize, lastLogCount, forceFull = false } = {}) {
  const remote = parseCount(remoteSize);
  const previous = parseCount(lastLogCount);

  if (forceFull) {
    return {
      skip: false,
      reason: 'force_full',
      bufferResetDetected: remote !== null && previous !== null && remote < previous,
      remoteSize: remote,
    };
  }

  if (remote === null || previous === null) {
    return {
      skip: false,
      reason: remote === null ? 'remote_size_unavailable' : 'no_previous_sync',
      bufferResetDetected: false,
      remoteSize: remote,
    };
  }

  if (remote < previous) {
    return {
      skip: false,
      reason: 'buffer_reset_detected',
      bufferResetDetected: true,
      remoteSize: remote,
    };
  }

  if (remote === previous) {
    return {
      skip: true,
      reason: 'no_new_logs',
      bufferResetDetected: false,
      remoteSize: remote,
    };
  }

  return {
    skip: false,
    reason: 'new_logs_available',
    bufferResetDetected: false,
    remoteSize: remote,
  };
}

function newestPunchTimeFromLogs(logs, fallback = null, {
  nowMs = Date.now(),
  maxFutureSkewMs = DEFAULT_MAX_FUTURE_SKEW_MS,
  resetFallback = false,
} = {}) {
  const maxAllowedMs = Number.isFinite(nowMs) && Number.isFinite(maxFutureSkewMs)
    ? nowMs + maxFutureSkewMs
    : Infinity;
  let bestMs = resetFallback ? null : parseTimestampMs(fallback);
  if (bestMs !== null && bestMs > maxAllowedMs) bestMs = null;
  let bestIso = bestMs !== null ? new Date(bestMs).toISOString() : null;

  for (const log of logs || []) {
    const ms = parseTimestampMs(log?.checkTime ?? log?.check_time);
    if (ms === null || ms > maxAllowedMs) continue;
    if (bestMs === null || ms > bestMs) {
      bestMs = ms;
      bestIso = new Date(ms).toISOString();
    }
  }
  return bestIso;
}

/**
 * Filters a downloaded K40 buffer down to records at or after
 * (lastPunchTime - overlapMs). Unparseable timestamps are always kept so no
 * attendance event is silently dropped.
 */
function filterLogsByWatermark(logs, lastPunchTime, {
  overlapMs = DEFAULT_OVERLAP_MS,
  forceFull = false,
  nowMs = Date.now(),
  maxFutureSkewMs = DEFAULT_MAX_FUTURE_SKEW_MS,
} = {}) {
  const all = Array.isArray(logs) ? logs : [];
  const newestPunchTime = newestPunchTimeFromLogs(all, lastPunchTime, {
    nowMs,
    maxFutureSkewMs,
    resetFallback: forceFull,
  });
  const watermarkMs = parseTimestampMs(lastPunchTime);

  if (forceFull || watermarkMs === null) {
    return {
      candidates: all,
      skippedCount: 0,
      applied: false,
      cutoffIso: null,
      newestPunchTime,
    };
  }

  const safeOverlap = Number.isFinite(overlapMs) && overlapMs >= 0 ? overlapMs : DEFAULT_OVERLAP_MS;
  const cutoffMs = watermarkMs - safeOverlap;
  const candidates = [];
  let skippedCount = 0;

  for (const log of all) {
    const ms = parseTimestampMs(log?.checkTime);
    if (ms === null || ms >= cutoffMs) {
      candidates.push(log);
    } else {
      skippedCount += 1;
    }
  }

  return {
    candidates,
    skippedCount,
    applied: true,
    cutoffIso: new Date(cutoffMs).toISOString(),
    newestPunchTime,
  };
}

module.exports = {
  DEFAULT_OVERLAP_MS,
  DEFAULT_MAX_FUTURE_SKEW_MS,
  extractAttendanceCount,
  shouldSkipFullPull,
  filterLogsByWatermark,
  newestPunchTimeFromLogs,
};
