export function punchSnapshot(record) {
  return { id: Number(record.id), check_time: record.check_time, check_type: record.check_type,
    is_overtime: Number(!!record.is_overtime), notes: record.notes || '' };
}

export function settingsPatch(current, baseline) {
  const changed = Object.fromEntries(Object.entries(current).filter(([key,value]) => value !== baseline[key]));
  return { ...changed, expected_settings: Object.fromEntries(Object.keys(changed).map(key => [key, baseline[key]])) };
}
