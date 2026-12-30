function buildAttendanceEventDto(record, deviceInfo = null) {
  if (!record) return null;

  const deviceId = record.device_id ?? deviceInfo?.id ?? deviceInfo?.deviceId ?? null;
  const deviceName = deviceInfo?.name ?? deviceInfo?.deviceName ?? null;

  return {
    id: Number(record.id),
    employee_id: Number(record.employee_id),
    emp_code: record.emp_code ?? record.employee_code ?? null,
    emp_name: record.emp_name ?? record.employee_name ?? null,
    check_time: record.check_time,
    check_type: record.check_type,
    is_overtime: Number(record.is_overtime || 0),
    source: record.source || 'device',
    notes: record.notes ?? null,
    device_id: deviceId != null ? Number(deviceId) : null,
    device_ip: record.device_ip ?? deviceInfo?.ip ?? deviceInfo?.ip_address ?? null,
    device_model: record.device_model ?? deviceInfo?.model ?? null,
    device_serial: record.device_serial ?? null,
    device_name: deviceName,
  };
}

function buildAttendanceSocketPayload(record, deviceInfo = null) {
  return {
    record: buildAttendanceEventDto(record, deviceInfo),
    deviceInfo: deviceInfo
      ? {
          id: deviceInfo.id ?? deviceInfo.deviceId ?? record?.device_id ?? null,
          name: deviceInfo.name ?? deviceInfo.deviceName ?? null,
          ip: deviceInfo.ip ?? deviceInfo.ip_address ?? record?.device_ip ?? null,
          model: deviceInfo.model ?? record?.device_model ?? null,
        }
      : null,
  };
}

module.exports = {
  buildAttendanceEventDto,
  buildAttendanceSocketPayload,
};
