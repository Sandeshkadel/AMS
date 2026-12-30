const { randomUUID } = require('node:crypto');
const { getDb } = require('../config/database');

function db() { return getDb(); }
const TYPES = new Set(['attendance_record', 'day_status', 'slot_selection']);
const MAX_LIMIT = 100;
const MAX_PAGE = 10000;

function requirePositiveId(value, name) {
  const raw = String(value ?? '');
  if (!/^[1-9]\d*$/.test(raw)) throw Object.assign(new Error(`Invalid ${name}.`), { statusCode: 400 });
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) throw Object.assign(new Error(`Invalid ${name}.`), { statusCode: 400 });
  return id;
}

function requireDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw Object.assign(new Error('A YYYY-MM-DD date is required.'), { statusCode: 400 });
  }
  const [year, month, day] = value.split('-').map(Number);
  const normalized = new Date(Date.UTC(year, month - 1, day));
  if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() !== month - 1 || normalized.getUTCDate() !== day) {
    throw Object.assign(new Error('Invalid calendar date.'), { statusCode: 400 });
  }
  return value;
}

function pageOptions(options = {}) {
  const limit = options.limit == null ? 30 : Number(options.limit);
  const page = options.page == null ? 1 : Number(options.page);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT ||
      !Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE) {
    throw Object.assign(new Error(`History limit must be 1-${MAX_LIMIT}, page 1-${MAX_PAGE}.`), { statusCode: 400 });
  }
  return { limit, page, offset: (page - 1) * limit };
}

function eventDate(value) {
  if (!value) return null;
  const candidate = value.date || value.check_time;
  return typeof candidate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(candidate)
    ? candidate.slice(0, 10) : null;
}

function json(value) { return value == null ? null : JSON.stringify(value); }

// Must be called *inside the same transaction* as the corresponding mutation.
// The actor is taken from server-side authentication, never from imported metadata.
function appendEvent({
  eventUid = randomUUID(), entityType, entityKey, employeeId, recordId = null,
  action, reason, before = null, after = null, metadata = null, actor = null,
  sourceInstanceId = null, sourceEventUid = null,
}) {
  if (!TYPES.has(entityType)) throw new Error('Unsupported change entity type.');
  if (typeof entityKey !== 'string' || !entityKey || entityKey.length > 160) throw new Error('Invalid change entity key.');
  if (typeof action !== 'string' || !/^[a-z][a-z_]{0,49}$/.test(action)) throw new Error('Invalid change action.');
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) throw new Error('Change reason is required (maximum 500 characters).');
  if (typeof eventUid !== 'string' || !eventUid || eventUid.length > 160) throw new Error('Invalid event UID.');

  return db().prepare(`
    INSERT INTO attendance_change_events (
      event_uid, entity_type, entity_key, employee_id, attendance_record_id,
      action, reason, before_json, after_json, metadata_json,
      date_before, date_after, actor_user_id, actor_username, actor_session_id,
      source_instance_id, source_event_uid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    eventUid, entityType, entityKey, employeeId ?? null, recordId ?? null,
    action, reason.trim(), json(before), json(after), json(metadata),
    eventDate(before), eventDate(after),
    actor?.userId ?? null, actor?.username ?? null, actor?.sessionId ?? null,
    sourceInstanceId, sourceEventUid
  );
}

// Deterministic identifiers mean a legacy audit row creates at most one event.
// Never rewrites the immutable original and never impersonates a source actor.
function backfillLegacyAudit() {
  return db().prepare(`
    INSERT OR IGNORE INTO attendance_change_events (
      event_uid, entity_type, entity_key, employee_id, attendance_record_id,
      action, reason, before_json, after_json, metadata_json,
      date_before, date_after, actor_user_id, actor_username, actor_session_id,
      created_at
    )
    SELECT
      'legacy-audit:' || id, 'attendance_record', 'record:' || attendance_record_id,
      employee_id, attendance_record_id, action, reason, before_json, after_json,
      metadata_json,
      CASE WHEN json_valid(before_json) THEN substr(json_extract(before_json, '$.check_time'), 1, 10) END,
      CASE WHEN json_valid(after_json) THEN substr(json_extract(after_json, '$.check_time'), 1, 10) END,
      actor_user_id, actor_username, actor_session_id,
      COALESCE(created_at, strftime('%Y-%m-%d %H:%M:%f', 'now'))
    FROM attendance_audit_log AS a
    WHERE NOT EXISTS (
      SELECT 1 FROM attendance_change_events AS e WHERE e.event_uid = 'legacy-audit:' || a.id
    )
  `).run().changes;
}

function mapEvent(row) {
  const parse = (value) => {
    if (value == null) return null;
    try { return JSON.parse(value); } catch (_) { return null; }
  };
  return {
    id: row.id,
    event_uid: row.event_uid,
    entity_type: row.entity_type,
    entity_key: row.entity_key,
    employee_id: row.employee_id,
    attendance_record_id: row.attendance_record_id,
    action: row.action,
    reason: row.reason,
    before: parse(row.before_json),
    after: parse(row.after_json),
    metadata: parse(row.metadata_json),
    actor: { user_id: row.actor_user_id, username: row.actor_username },
    source: { instance_id: row.source_instance_id, event_uid: row.source_event_uid },
    created_at: row.created_at,
  };
}

function query(where, params, options) {
  const { limit, page, offset } = pageOptions(options);
  const total = db().prepare(`SELECT COUNT(*) AS count FROM attendance_change_events WHERE ${where}`).get(...params).count;
  const rows = db().prepare(`
    SELECT * FROM attendance_change_events WHERE ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
  return { events: rows.map(mapEvent), pagination: { page, page_size: limit, total, total_pages: Math.ceil(total / limit) } };
}

function listByRecord(recordId, options = {}) {
  return query('attendance_record_id = ?', [requirePositiveId(recordId, 'record id')], options);
}

function listByEmployeeDate(employeeId, date, options = {}) {
  return query('employee_id = ? AND (date_before = ? OR date_after = ?)',
    [requirePositiveId(employeeId, 'employee id'), requireDate(date), date], options);
}

module.exports = {
  appendEvent, backfillLegacyAudit, listByRecord, listByEmployeeDate,
  pageOptions, requirePositiveId, requireDate,
};
