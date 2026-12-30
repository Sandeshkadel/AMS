const crypto = require('node:crypto');

const MAX_EVENTS = 10000;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_PAGE_BYTES = 24 * 1024;
const MAX_EVENTS_PER_PAGE = 25;
const MAX_ACTIVE_EXPORTS = 4;
const EXPORT_TTL_MS = 30 * 60 * 1000;
const ALLOWED_TYPES = new Set(['check_in', 'check_out']);

function officeTimezone() {
  const { getCachedSettings } = require('../settings');
  return getCachedSettings().timezone;
}

function requireIanaTimezone(value) {
  const zone = String(value || '');
  if (!zone || zone.length > 100 || !zone.split('/').every((part) =>
    /^[A-Za-z0-9_+-]+$/.test(part))) {
    throw error('INVALID_EXPORT_TIMEZONE', 'Office IANA timezone is missing or invalid.');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch (_) {
    throw error('INVALID_EXPORT_TIMEZONE', 'Office IANA timezone is missing or invalid.');
  }
  return zone;
}

function error(code, message) {
  return Object.assign(new Error(message), { code });
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function readOfficeEvents(deviceId) {
  const { getDb } = require('../../config/database');
  return getDb().prepare(`
    SELECT r.ingest_key AS source_event_key,
           a.check_time, a.check_type, a.is_overtime,
           e.employee_id AS employee_code
      FROM raw_device_events r
      JOIN attendance_records a ON a.id = r.attendance_record_id
      JOIN employees e ON e.id = a.employee_id
     WHERE r.device_id = ?
       AND r.ingest_status IN ('imported', 'duplicate')
     ORDER BY r.id ASC
     LIMIT ${MAX_EVENTS + 1}
  `).all(deviceId);
}

function validateEvent(row) {
  const item = {
    source_event_key: String(row.source_event_key || '').toLowerCase(),
    employee_code: String(row.employee_code || ''),
    check_time: String(row.check_time || '').replace('T', ' '),
    check_type: String(row.check_type || ''),
    is_overtime: Number(row.is_overtime) === 1 ? 1 : 0,
  };
  if (!/^[a-f0-9]{64}$/i.test(item.source_event_key)
    || !item.employee_code || item.employee_code.length > 100
    || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(item.check_time)
    || !ALLOWED_TYPES.has(item.check_type)) {
    throw error('INVALID_EXPORT_RECORD', 'An office attendance event is not valid for safe remote transfer.');
  }
  return item;
}

function buildPages(events) {
  const pages = [];
  let page = [];
  for (const row of events) {
    const eventBytes = Buffer.byteLength(JSON.stringify(row), 'utf8');
    if (eventBytes > MAX_PAGE_BYTES) throw error('EXPORT_EVENT_TOO_LARGE', 'A single attendance event is too large.');
    const candidate = [...page, row];
    if (page.length && (page.length >= MAX_EVENTS_PER_PAGE
      || Buffer.byteLength(JSON.stringify(candidate), 'utf8') > MAX_PAGE_BYTES)) {
      pages.push(page);
      page = [row];
    } else {
      page = candidate;
    }
  }
  if (page.length) pages.push(page);
  return pages;
}

class AttendanceExportService {
  constructor({ readEvents = readOfficeEvents, readTimezone = officeTimezone, now = Date.now } = {}) {
    this.readEvents = readEvents;
    this.readTimezone = readTimezone;
    this.now = now;
    this.sessions = new Map();
  }

  _prune() {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }

  execute({ action, deviceId, clientId, payload = {} }) {
    this._prune();
    const officeDeviceId = Number(deviceId);
    const actor = String(clientId || '');
    if (!Number.isSafeInteger(officeDeviceId) || officeDeviceId <= 0 || !/^inst_[A-Za-z0-9_-]{20,80}$/.test(actor)) {
      throw error('INVALID_EXPORT_REQUEST', 'A valid device and authorized client identity are required.');
    }

    if (action === 'attendance.export.open') {
      const existing = [...this.sessions.entries()].find(([, session]) => session.clientId === actor);
      if (existing) {
        const [id, session] = existing;
        if (session.deviceId !== officeDeviceId) {
          throw error('EXPORT_ALREADY_ACTIVE', 'Finish the existing device export before starting another.');
        }
        return {
          snapshot_id: id, snapshot_hash: session.snapshotHash,
          source_timezone: session.sourceTimezone,
          device_id: session.deviceId, total_records: session.totalRecords,
          total_pages: session.pages.length,
          expires_at: new Date(session.expiresAt).toISOString(),
        };
      }
      if (this.sessions.size >= MAX_ACTIVE_EXPORTS) {
        throw error('EXPORT_CAPACITY', 'Too many active attendance exports.');
      }
      const sourceTimezone = requireIanaTimezone(this.readTimezone());
      const sourceRows = this.readEvents(officeDeviceId);
      if (!Array.isArray(sourceRows) || sourceRows.length > MAX_EVENTS) {
        throw error('EXPORT_TOO_LARGE', 'Office attendance history exceeds the bounded export limit.');
      }
      const events = sourceRows.map(validateEvent);
      if (Buffer.byteLength(JSON.stringify(events), 'utf8') > MAX_SNAPSHOT_BYTES) {
        throw error('EXPORT_TOO_LARGE', 'Office attendance history exceeds the safe snapshot size.');
      }
      const snapshotId = crypto.randomUUID();
      const pages = buildPages(events);
      const snapshotHash = digest(events);
      const expiresAt = this.now() + EXPORT_TTL_MS;
      this.sessions.set(snapshotId, {
        clientId: actor, deviceId: officeDeviceId, pages, snapshotHash,
        sourceTimezone,
        totalRecords: events.length, expiresAt,
      });
      return {
        snapshot_id: snapshotId,
        snapshot_hash: snapshotHash,
        source_timezone: sourceTimezone,
        device_id: officeDeviceId,
        total_records: events.length,
        total_pages: pages.length,
        expires_at: new Date(expiresAt).toISOString(),
      };
    }

    const snapshotId = String(payload?.snapshot_id || '');
    const session = this.sessions.get(snapshotId);
    if (!session || session.expiresAt <= this.now()) {
      throw error('EXPORT_NOT_FOUND', 'Attendance export is missing or has expired.');
    }
    if (session.clientId !== actor || session.deviceId !== officeDeviceId) {
      throw error('EXPORT_NOT_AUTHORIZED', 'This export belongs to a different computer or device.');
    }
    if (action === 'attendance.export.close') {
      this.sessions.delete(snapshotId);
      return { closed: true };
    }
    if (action !== 'attendance.export.page') {
      throw error('REMOTE_ACTION_NOT_IMPLEMENTED', 'Unknown export operation.');
    }
    const pageIndex = Number(payload?.page_index);
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex >= session.pages.length) {
      throw error('EXPORT_PAGE_INVALID', 'Requested attendance page is out of bounds.');
    }
    const records = session.pages[pageIndex];
    return {
      snapshot_id: snapshotId,
      snapshot_hash: session.snapshotHash,
      source_timezone: session.sourceTimezone,
      page_index: pageIndex,
      total_pages: session.pages.length,
      records,
      page_hash: digest({ snapshot_id: snapshotId, source_timezone: session.sourceTimezone,
        page_index: pageIndex, records }),
    };
  }
}

module.exports = { AttendanceExportService, MAX_EVENTS, MAX_PAGE_BYTES, digest };
