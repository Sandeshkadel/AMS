// K40/ZKTeco terminal punch state, distinct from verification mode.
// Preserve these protocol values: do NOT infer IN/OUT from scan order or hour.
const ZK_STATE_MAP = Object.freeze({
  0: Object.freeze({ checkType: 'check_in', isOvertime: 0, label: 'Check In' }),
  1: Object.freeze({ checkType: 'check_out', isOvertime: 0, label: 'Check Out' }),
  2: Object.freeze({ checkType: 'check_out', isOvertime: 0, label: 'Break Out' }),
  3: Object.freeze({ checkType: 'check_in', isOvertime: 0, label: 'Break In' }),
  4: Object.freeze({ checkType: 'check_in', isOvertime: 1, label: 'Overtime In' }),
  5: Object.freeze({ checkType: 'check_out', isOvertime: 1, label: 'Overtime Out' }),
});

function mapZkState(value) {
  const raw = typeof value === 'string' ? value.trim() : value;
  const numeric = typeof raw === 'number' ? raw : (
    typeof raw === 'string' && /^[0-5]$/.test(raw) ? Number(raw) : NaN
  );
  if (Number.isInteger(numeric) && Object.hasOwn(ZK_STATE_MAP, numeric)) {
    return ZK_STATE_MAP[numeric];
  }
  return {
    checkType: null, isOvertime: 0, label: `Unknown state (${String(value)})`, unknownState: true,
  };
}

/**
 * Verify the connector/bridge's interpreted type against the terminal's raw
 * state before writing any attendance evidence. A mismatch must be reviewed,
 * never silently accepted or rewritten based on a guessed time of day.
 */
function validateDevicePunchType(record) {
  const state = record?.inOutMode ?? record?.state;
  if (state === undefined || state === null || state === '') {
    return { hasRawState: false, valid: ['check_in', 'check_out'].includes(record?.checkType) };
  }
  const mapped = mapZkState(state);
  const actualType = record?.checkType;
  const actualOvertime = record?.isOvertime ? 1 : 0;
  return {
    hasRawState: true,
    valid: mapped.checkType !== null &&
      actualType === mapped.checkType && actualOvertime === mapped.isOvertime,
    rawState: state,
    expectedType: mapped.checkType,
    expectedOvertime: mapped.isOvertime,
    actualType,
    actualOvertime,
  };
}

module.exports = { ZK_STATE_MAP, mapZkState, validateDevicePunchType };
