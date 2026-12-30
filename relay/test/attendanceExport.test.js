const test = require('node:test');
const assert = require('node:assert/strict');
const { AttendanceExportService, digest } = require('../../backend/src/services/device/attendanceExportService');

function record(i) {
  return {
    source_event_key: i.toString(16).padStart(64, '0'),
    employee_code: 'EMP-' + i,
    check_time: '2026-10-12 09:00:00',
    check_type: 'check_in',
    is_overtime: 0,
  };
}
const clientId = 'inst_' + 'c'.repeat(24);
const otherId = 'inst_' + 'z'.repeat(24);

test('remote attendance snapshot pages are fixed, bounded, repeatable and client-bound', () => {
  const source = Array.from({ length: 71 }, (_, i) => record(i + 1));
  let officeZone = 'Asia/Kathmandu';
  const service = new AttendanceExportService({ readEvents: () => source,
    readTimezone: () => officeZone, now: () => 1000 });
  const opened = service.execute({ action: 'attendance.export.open', deviceId: 7, clientId });
  const reopened = service.execute({
    action: 'attendance.export.open', deviceId: 7, clientId,
  });
  assert.equal(reopened.snapshot_id, opened.snapshot_id);
  assert.equal(opened.source_timezone, 'Asia/Kathmandu');
  officeZone = 'Europe/London';
  assert.equal(service.execute({ action: 'attendance.export.open', deviceId: 7, clientId }).source_timezone,
    'Asia/Kathmandu', 'A live snapshot must not change source timezone');
  assert.throws(() => service.execute({
    action: 'attendance.export.open', deviceId: 8, clientId,
  }), (error) => error.code === 'EXPORT_ALREADY_ACTIVE');
  assert.equal(opened.total_records, 71);
  assert.equal(opened.total_pages, 3);
  source.push(record(100));
  const results = [];
  for (let pageIndex = 0; pageIndex < opened.total_pages; pageIndex++) {
    const page = service.execute({
      action: 'attendance.export.page', deviceId: 7, clientId,
      payload: { snapshot_id: opened.snapshot_id, page_index: pageIndex },
    });
    assert.equal(page.source_timezone, 'Asia/Kathmandu');
    assert.equal(page.page_hash, digest({ snapshot_id: opened.snapshot_id,
      source_timezone: 'Asia/Kathmandu', page_index: pageIndex, records: page.records }));
    results.push(...page.records);
  }
  assert.equal(results.length, 71);
  assert.equal(digest(results), opened.snapshot_hash);
  assert.throws(() => service.execute({
    action: 'attendance.export.page', deviceId: 7, clientId: otherId,
    payload: { snapshot_id: opened.snapshot_id, page_index: 0 },
  }), (error) => error.code === 'EXPORT_NOT_AUTHORIZED');
  assert.throws(() => service.execute({
    action: 'attendance.export.page', deviceId: 7, clientId,
    payload: { snapshot_id: opened.snapshot_id, page_index: 999 },
  }), (error) => error.code === 'EXPORT_PAGE_INVALID');
  service.execute({
    action: 'attendance.export.close', deviceId: 7, clientId,
    payload: { snapshot_id: opened.snapshot_id },
  });
  assert.throws(() => service.execute({
    action: 'attendance.export.page', deviceId: 7, clientId,
    payload: { snapshot_id: opened.snapshot_id, page_index: 0 },
  }), (error) => error.code === 'EXPORT_NOT_FOUND');
});

test('snapshot export refuses silently truncated datasets and expires old sessions', () => {
  let now = 1000;
  const service = new AttendanceExportService({
    readEvents: () => Array.from({ length: 10001 }, (_, i) => record(i + 1)),
    readTimezone: () => 'Asia/Kathmandu',
    now: () => now,
  });
  assert.throws(() => service.execute({
    action: 'attendance.export.open', deviceId: 5, clientId,
  }), (error) => error.code === 'EXPORT_TOO_LARGE');
  service.readEvents = () => [record(1)];
  const opened = service.execute({ action: 'attendance.export.open', deviceId: 5, clientId });
  now += 31 * 60 * 1000;
  assert.throws(() => service.execute({
    action: 'attendance.export.page', deviceId: 5, clientId,
    payload: { snapshot_id: opened.snapshot_id, page_index: 0 },
  }), (error) => error.code === 'EXPORT_NOT_FOUND');
});

test('office snapshots reject missing or invalid IANA timezone instead of exporting unsigned assumptions', () => {
  for (const timezone of ['', 'Not_A_Real_Timezone', 'Europe/Invalid_Name']) {
    const service = new AttendanceExportService({
      readEvents: () => [record(1)],
      readTimezone: () => timezone,
    });
    assert.throws(() => service.execute({
      action: 'attendance.export.open', deviceId: 5, clientId,
    }), (error) => error.code === 'INVALID_EXPORT_TIMEZONE');
  }
});
