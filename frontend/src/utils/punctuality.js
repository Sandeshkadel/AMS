// Shared punctuality profile metadata. Mirrors the backend punctuality service
// keys and provides the tier ordering used by leaderboards (best → worst).

export const PUNCTUALITY_META = {
  early_bird: { label: 'Early Bird', badge: 'badge-green', dot: 'bg-emerald-500', desc: 'Arrived early, left on time', tier: 1 },
  on_time: { label: 'On Time', badge: 'badge-green', dot: 'bg-green-500', desc: 'Arrived and left on time', tier: 2 },
  early_leaver: { label: 'Early Leaver', badge: 'badge-yellow', dot: 'bg-amber-500', desc: 'Left before the shift ended', tier: 3 },
  turtle: { label: 'Turtle', badge: 'badge-blue', dot: 'bg-sky-500', desc: 'Arrived early, left after the shift ended', tier: 4 },
  extended_day: { label: 'Extended Day', badge: 'badge-indigo', dot: 'bg-indigo-500', desc: 'Left after the shift ended', tier: 5 },
  late: { label: 'Late', badge: 'badge-orange', dot: 'bg-orange-500', desc: 'Arrived after the shift started', tier: 6 },
  late_early_leave: { label: 'Late & Early Leave', badge: 'badge-red', dot: 'bg-red-500', desc: 'Arrived late and left early', tier: 7 },
  no_check_out: { label: 'No Check-out', badge: 'badge-gray', dot: 'bg-gray-400', desc: 'Checked in but no check-out recorded', tier: 8 },
  no_check_in: { label: 'No Check-in', badge: 'badge-gray', dot: 'bg-gray-400', desc: 'Checked out but no check-in recorded', tier: 9 },
};

export const PUNCTUALITY_ORDER = Object.keys(PUNCTUALITY_META);

// Signed minutes → readable text ("12m early", "5m late", "on time").
export function fmtPunctDiff(minutes) {
  if (minutes == null) return null;
  if (minutes > 0) return `${minutes}m early`;
  if (minutes < 0) return `${Math.abs(minutes)}m late`;
  return 'on time';
}

export function punctualityTier(key) {
  return (PUNCTUALITY_META[key] || {}).tier ?? 99;
}
