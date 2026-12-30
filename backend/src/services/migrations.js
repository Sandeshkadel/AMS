const { randomUUID } = require('node:crypto');
const { getDb } = require('../config/database');

function runMigrations() {
  getDb().pragma('journal_mode = WAL');
  getDb().pragma('foreign_keys = ON');

  getDb().exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id TEXT NOT NULL UNIQUE,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      department_id INTEGER,
      designation TEXT,
      device_id TEXT,
      device_enroll_id TEXT,
      device_display_name TEXT,
      hire_date TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      archived_at TEXT,
      shift_start TEXT,
      shift_end TEXT,
      grace_period_minutes INTEGER,
      late_threshold_minutes INTEGER,
      working_hours_full_day REAL,
      working_hours_half_day REAL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      check_time TEXT NOT NULL,
      check_type TEXT NOT NULL DEFAULT 'check_in' CHECK(check_type IN ('check_in', 'check_out')),
      is_overtime INTEGER NOT NULL DEFAULT 0,
      device_id INTEGER,
      device_ip TEXT,
      device_model TEXT,
      device_serial TEXT,
      device_sn TEXT,
      ingest_key TEXT,
      source TEXT NOT NULL DEFAULT 'device' CHECK(source IN ('device', 'manual', 'import', 'override')),
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_check_time ON attendance_records(check_time);
    CREATE INDEX IF NOT EXISTS idx_employee_check_time ON attendance_records(employee_id, check_time);
    CREATE INDEX IF NOT EXISTS idx_emp_time_type ON attendance_records(employee_id, check_time, check_type);

    CREATE TABLE IF NOT EXISTS raw_device_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ingest_key TEXT NOT NULL UNIQUE,
      device_id INTEGER,
      device_name TEXT,
      device_ip TEXT,
      enroll_id TEXT,
      device_record_id TEXT,
      raw_state TEXT,
      verify_mode TEXT,
      raw_check_time TEXT,
      normalized_check_time TEXT,
      check_type TEXT,
      is_overtime INTEGER,
      ingest_status TEXT NOT NULL DEFAULT 'pending'
        CHECK(ingest_status IN ('pending', 'imported', 'duplicate', 'unmatched', 'unknown_state', 'error')),
      employee_id INTEGER,
      attendance_record_id INTEGER,
      error_message TEXT,
      raw_payload TEXT,
      seen_count INTEGER NOT NULL DEFAULT 1,
      first_seen_at TEXT DEFAULT (datetime('now')),
      last_seen_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_raw_device_events_status
      ON raw_device_events(ingest_status, last_seen_at);
    CREATE INDEX IF NOT EXISTS idx_raw_device_events_device_time
      ON raw_device_events(device_id, normalized_check_time);

    CREATE TABLE IF NOT EXISTS attendance_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendance_record_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('update', 'delete')),
      reason TEXT NOT NULL,
      before_json TEXT NOT NULL,
      after_json TEXT,
      metadata_json TEXT,
      actor_user_id INTEGER,
      actor_username TEXT,
      actor_session_id INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_audit_record ON attendance_audit_log(attendance_record_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_attendance_audit_employee ON attendance_audit_log(employee_id, created_at);

    CREATE TRIGGER IF NOT EXISTS trg_attendance_audit_no_update
    BEFORE UPDATE ON attendance_audit_log
    BEGIN
      SELECT RAISE(ABORT, 'attendance audit log is immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_attendance_audit_no_delete
    BEFORE DELETE ON attendance_audit_log
    BEGIN
      SELECT RAISE(ABORT, 'attendance audit log is immutable');
    END;

    -- Phase 12: append-only change history. Existing attendance_audit_log is retained.
    CREATE TABLE IF NOT EXISTS attendance_change_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_uid TEXT NOT NULL UNIQUE,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('attendance_record', 'day_status', 'slot_selection')),
      entity_key TEXT NOT NULL,
      employee_id INTEGER,
      attendance_record_id INTEGER,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      metadata_json TEXT,
      date_before TEXT,
      date_after TEXT,
      actor_user_id INTEGER,
      actor_username TEXT,
      actor_session_id INTEGER,
      source_instance_id TEXT,
      source_event_uid TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_att_change_record
      ON attendance_change_events(attendance_record_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_att_change_employee_day
      ON attendance_change_events(employee_id, date_before, date_after, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_att_change_employee_after
      ON attendance_change_events(employee_id, date_after, created_at DESC, id DESC);

    CREATE TRIGGER IF NOT EXISTS trg_att_change_no_update
    BEFORE UPDATE ON attendance_change_events
    BEGIN
      SELECT RAISE(ABORT, 'attendance change events are immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_att_change_no_delete
    BEFORE DELETE ON attendance_change_events
    BEGIN
      SELECT RAISE(ABORT, 'attendance change events are immutable');
    END;

    -- Phase 13: portable identities. This database stores public identity only;
    -- the future signing private key must remain in a separate protected file.
    CREATE TABLE IF NOT EXISTS records_transfer_installation (
      installation_id TEXT PRIMARY KEY,
      signing_public_key TEXT,
      signing_fingerprint TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS records_transfer_trusted_sources (
      source_installation_id TEXT PRIMARY KEY,
      signing_public_key TEXT NOT NULL,
      signing_fingerprint TEXT NOT NULL,
      source_name TEXT,
      trust_status TEXT NOT NULL DEFAULT 'pending'
        CHECK(trust_status IN ('pending', 'trusted', 'blocked')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS records_transfer_packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_id TEXT NOT NULL UNIQUE,
      source_installation_id TEXT NOT NULL,
      package_digest TEXT NOT NULL,
      destination_actor_user_id INTEGER,
      destination_actor_username TEXT,
      import_reason TEXT NOT NULL,
      imported_records INTEGER NOT NULL DEFAULT 0,
      skipped_records INTEGER NOT NULL DEFAULT 0,
      blocked_records INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_records_packages_source
      ON records_transfer_packages(source_installation_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS records_transfer_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_installation_id TEXT NOT NULL,
      source_record_uid TEXT NOT NULL,
      source_payload_digest TEXT NOT NULL,
      destination_record_id INTEGER,
      import_package_id TEXT NOT NULL,
      disposition TEXT NOT NULL CHECK(disposition IN ('inserted', 'semantic_duplicate')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(source_installation_id, source_record_uid)
    );

    CREATE INDEX IF NOT EXISTS idx_records_transfer_items_target
      ON records_transfer_items(destination_record_id);

    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      date TEXT NOT NULL,
      description TEXT,
      is_recurring INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      leave_type TEXT NOT NULL DEFAULT 'casual',
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
      is_sandwich INTEGER NOT NULL DEFAULT 0,
      sandwich_block_start TEXT,
      sandwich_block_end TEXT,
      auto_generated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_status_dates ON leave_requests(status, start_date, end_date);
    CREATE INDEX IF NOT EXISTS idx_auto_generated ON leave_requests(auto_generated);

    CREATE TABLE IF NOT EXISTS attendance_slot_selections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      check_in_record_id INTEGER NOT NULL DEFAULT -1,
      out1_record_id INTEGER NOT NULL DEFAULT -1,
      in2_record_id INTEGER NOT NULL DEFAULT -1,
      out2_record_id INTEGER NOT NULL DEFAULT -1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      UNIQUE(employee_id, date)
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_slot_selection_date
      ON attendance_slot_selections(date, employee_id);

    CREATE TABLE IF NOT EXISTS attendance_day_status (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'absent' CHECK(status IN ('present', 'absent', 'half_day', 'official_duty', 'work_from_home', 'training', 'business_trip', 'leave')),
      note TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      UNIQUE(employee_id, date)
    );

    CREATE TABLE IF NOT EXISTS device_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 4370,
      model TEXT DEFAULT 'ZKTeco K40 Pro',
      location TEXT,
      connection_mode TEXT NOT NULL DEFAULT 'local',
      transfer_key TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      auto_sync_enabled INTEGER NOT NULL DEFAULT 1,
      last_sync_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS device_user_mapping (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      device_user_id INTEGER NOT NULL,
      device_user_name TEXT,
      direction INTEGER DEFAULT 0,
      sync_status TEXT DEFAULT 'pending' CHECK(sync_status IN ('pending', 'synced', 'failed')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (device_id) REFERENCES device_configs(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      UNIQUE(device_id, employee_id),
      UNIQUE(device_id, device_user_id)
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key TEXT NOT NULL UNIQUE,
      setting_value TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sync_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL,
      log_type TEXT NOT NULL DEFAULT 'info' CHECK(log_type IN ('connection', 'sync', 'error', 'info')),
      message TEXT NOT NULL,
      details TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (device_id) REFERENCES device_configs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS device_transfer_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_id TEXT NOT NULL,
      checksum TEXT NOT NULL,
      source_transfer_key TEXT NOT NULL,
      source_name TEXT NOT NULL,
      device_id INTEGER NOT NULL,
      exported_at TEXT NOT NULL,
      users_total INTEGER NOT NULL DEFAULT 0,
      attendance_total INTEGER NOT NULL DEFAULT 0,
      employees_created INTEGER NOT NULL DEFAULT 0,
      employees_linked INTEGER NOT NULL DEFAULT 0,
      employees_needing_review INTEGER NOT NULL DEFAULT 0,
      attendance_imported INTEGER NOT NULL DEFAULT 0,
      attendance_duplicate INTEGER NOT NULL DEFAULT 0,
      attendance_unmatched INTEGER NOT NULL DEFAULT 0,
      attendance_unknown_state INTEGER NOT NULL DEFAULT 0,
      attendance_errors INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (device_id) REFERENCES device_configs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_device_transfer_imports_imported_at
      ON device_transfer_imports(imported_at DESC);

    CREATE INDEX IF NOT EXISTS idx_device_created ON sync_logs(device_id, created_at);

    CREATE TABLE IF NOT EXISTS sync_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('sync_attendance', 'sync_employees', 'restart', 'clear_data')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed')),
      priority INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (device_id) REFERENCES device_configs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_status_priority ON sync_queue(status, priority, created_at);
  `);

  const ensureColumn = (tableName, columnName, definition) => {
    const columns = getDb().prepare(`PRAGMA table_info(${tableName})`).all();
    if (!columns.some((column) => column.name === columnName)) {
      getDb().exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    }
  };

  // Backward-compatible upgrades for databases created before Phase A.
  ensureColumn('employees', 'archived_at', 'TEXT');
  ensureColumn('device_configs', 'auto_sync_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('device_configs', 'connection_mode', "TEXT NOT NULL DEFAULT 'local'");
  ensureColumn('device_configs', 'transfer_key', 'TEXT');
  // Incremental sync watermark state (non-destructive; NULL means full pull).
  ensureColumn('device_configs', 'last_log_count', 'INTEGER');
  ensureColumn('device_configs', 'last_punch_time', 'TEXT');
  ensureColumn('device_configs', 'last_full_reconcile_at', 'TEXT');
  ensureColumn('attendance_records', 'device_id', 'INTEGER');
  ensureColumn('attendance_records', 'device_model', 'TEXT');
  ensureColumn('attendance_records', 'device_serial', 'TEXT');
  ensureColumn('attendance_records', 'ingest_key', 'TEXT');
  ensureColumn('attendance_records', 'record_uid', 'TEXT');
  // Non-destructive device-transfer history deduplication. Old rows keep NULL
  // digests and remain valid historical evidence.
  ensureColumn('device_transfer_imports', 'selection_digest', 'TEXT');
  ensureColumn('device_transfer_imports', 'outcome_digest', 'TEXT');
  ensureColumn('attendance_audit_log', 'actor_user_id', 'INTEGER');
  ensureColumn('attendance_audit_log', 'actor_username', 'TEXT');
  ensureColumn('attendance_audit_log', 'actor_session_id', 'INTEGER');
  getDb().exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_device_configs_transfer_key
      ON device_configs(transfer_key)
      WHERE transfer_key IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_ingest_key
      ON attendance_records(ingest_key)
      WHERE ingest_key IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_device_transfer_history_outcome
      ON device_transfer_imports(package_id, checksum, selection_digest, outcome_digest)
      WHERE selection_digest IS NOT NULL AND outcome_digest IS NOT NULL;
  `);

  // Backfill stable, per-record origin identities in a single transaction.
  // Do not touch check_time, employee IDs, source, or any existing punch value.
  const database = getDb();
  const noUid = database.prepare(
    "SELECT id FROM attendance_records WHERE record_uid IS NULL OR trim(record_uid) = '' ORDER BY id"
  ).all();
  const install = database.prepare(
    'SELECT installation_id FROM records_transfer_installation LIMIT 1'
  ).get();
  if (noUid.length || !install) {
    database.exec('BEGIN');
    try {
      const setUid = database.prepare(
        "UPDATE attendance_records SET record_uid = ? WHERE id = ? AND (record_uid IS NULL OR trim(record_uid) = '')"
      );
      for (const row of noUid) setUid.run(randomUUID(), row.id);
      if (!install) {
        database.prepare('INSERT INTO records_transfer_installation (installation_id) VALUES (?)')
          .run(randomUUID());
      }
      database.exec('COMMIT');
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
  }

  // SQLite fallback covers legacy insertion paths without duplicating UUID
  // generation across every writer. Each imported origin is also separately
  // tracked in records_transfer_items.
  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_record_uid
      ON attendance_records(record_uid)
      WHERE record_uid IS NOT NULL;

    CREATE TRIGGER IF NOT EXISTS trg_attendance_fill_record_uid
      AFTER INSERT ON attendance_records
      WHEN NEW.record_uid IS NULL OR trim(NEW.record_uid) = ''
    BEGIN
      UPDATE attendance_records
         SET record_uid = lower(hex(randomblob(16)))
       WHERE id = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_attendance_lock_record_uid
      BEFORE UPDATE OF record_uid ON attendance_records
      WHEN OLD.record_uid IS NOT NULL AND NEW.record_uid IS NOT OLD.record_uid
    BEGIN
      SELECT RAISE(ABORT, 'attendance record UID is immutable');
    END;
  `);

  // Legacy update/delete evidence is copied, never altered. Repeated startups are safe.
  require('../repositories/attendanceChangeRepository').backfillLegacyAudit();

  // Seed default settings if empty
  const count = getDb().prepare('SELECT COUNT(*) as cnt FROM system_settings').get();
  if (count.cnt === 0) {
    const { DEFAULT_SETTINGS } = require('./settings');
    const database = getDb();
    const insert = database.prepare(
      'INSERT OR IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, ?)'
    );

    database.exec('BEGIN');
    try {
      for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        insert.run(key, String(value));
      }
      database.exec('COMMIT');
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch (_) {}
      throw error;
    }

    console.log('Default settings seeded');
  }

  console.log('Database tables ready');
}


module.exports = { runMigrations };
