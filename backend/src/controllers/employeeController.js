const { getDb } = require('../config/database');
function db() { return getDb(); }
const employeeRepository = require('../repositories/employeeRepository');
const deviceRepository = require('../repositories/deviceRepository');
const departmentRepository = require('../repositories/departmentRepository');
const { parseId, isValidEmail } = require('../utils/validate');
const { normalizePagination, paginationMeta } = require('../services/pagination');

function nullIfEmpty(v) {
  return v === '' || v === null || v === undefined ? null : v;
}

function nullableNumber(value, parser) {
  if (value === '' || value === null) return null;
  if (value === undefined) return undefined;
  const parsed = parser(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function listEmployees(req, res) {
  try {
    const { department_id, is_active, search } = req.query;
    const filters = { department_id, is_active, search };
    const paging = normalizePagination(req.query, {
      defaultPageSize: 100,
      maxPageSize: 5000,
    });
    const { employees, total } = employeeRepository.listPage(filters, {
      limit: paging.pageSize,
      offset: paging.offset,
    });
    res.json({
      employees,
      pagination: paginationMeta({
        page: paging.page,
        pageSize: paging.pageSize,
        total,
      }),
      summary: employeeRepository.directorySummary(),
    });
  } catch (error) {
    console.error('List employees error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function getEmployee(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid employee ID.' });
    const employee = employeeRepository.findById(id);
    if (!employee) return res.status(404).json({ error: 'Employee not found.' });
    res.json({ employee });
  } catch (error) {
    console.error('Get employee error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function createEmployee(req, res) {
  try {
    const { employee_id, first_name, last_name, email, phone, department_id, designation, device_id, device_enroll_id, device_display_name, hire_date, shift_start, shift_end, grace_period_minutes, late_threshold_minutes, working_hours_full_day, working_hours_half_day } = req.body;

    if (!employee_id || !first_name || !last_name) return res.status(400).json({ error: 'employee_id, first_name, and last_name are required.' });
    if (email && !isValidEmail(email)) return res.status(400).json({ error: 'Invalid email.' });
    if (department_id) { const dept = departmentRepository.findById(department_id); if (!dept) return res.status(400).json({ error: 'Invalid department.' }); }

    const duplicate = employeeRepository.existsByCode(employee_id);
    if (duplicate) return res.status(409).json({ error: 'Employee ID already exists.' });

    const employee = employeeRepository.create({
      employee_id, first_name, last_name, email: email || null, phone: phone || null,
      department_id: department_id || null, designation: designation || null,
      device_id: nullIfEmpty(device_id), device_enroll_id: nullIfEmpty(device_enroll_id),
      device_display_name: nullIfEmpty(device_display_name), hire_date: hire_date || null,
      shift_start: nullIfEmpty(shift_start), shift_end: nullIfEmpty(shift_end),
      grace_period_minutes: nullableNumber(grace_period_minutes, (value) => parseInt(value, 10)) ?? null,
      late_threshold_minutes: nullableNumber(late_threshold_minutes, (value) => parseInt(value, 10)) ?? null,
      working_hours_full_day: nullableNumber(working_hours_full_day, (value) => parseFloat(value)) ?? null,
      working_hours_half_day: nullableNumber(working_hours_half_day, (value) => parseFloat(value)) ?? null,
    });
    res.status(201).json({ message: 'Employee created', employee });
  } catch (error) {
    console.error('Create employee error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateEmployee(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid employee ID.' });
    const existing = employeeRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Employee not found.' });

    const { first_name, last_name, email, phone, department_id, designation, device_id, device_enroll_id, device_display_name, hire_date, is_active, shift_start, shift_end, grace_period_minutes, late_threshold_minutes, working_hours_full_day, working_hours_half_day } = req.body;

    if (email && !isValidEmail(email)) return res.status(400).json({ error: 'Invalid email.' });
    if (department_id) { const dept = departmentRepository.findById(department_id); if (!dept) return res.status(400).json({ error: 'Invalid department.' }); }

    const employee = employeeRepository.update(id, {
      first_name: first_name || existing.first_name, last_name: last_name || existing.last_name,
      email: email !== undefined ? (email || null) : existing.email,
      phone: phone !== undefined ? (phone || null) : existing.phone,
      department_id: department_id !== undefined ? (department_id || null) : existing.department_id,
      designation: designation !== undefined ? (designation || null) : existing.designation,
      device_id: device_id !== undefined ? nullIfEmpty(device_id) : existing.device_id,
      device_enroll_id: device_enroll_id !== undefined ? nullIfEmpty(device_enroll_id) : existing.device_enroll_id,
      device_display_name: device_display_name !== undefined ? nullIfEmpty(device_display_name) : existing.device_display_name,
      hire_date: hire_date !== undefined ? (hire_date || null) : existing.hire_date,
      is_active: is_active !== undefined ? is_active : existing.is_active,
      shift_start: shift_start !== undefined ? nullIfEmpty(shift_start) : existing.shift_start,
      shift_end: shift_end !== undefined ? nullIfEmpty(shift_end) : existing.shift_end,
      grace_period_minutes: grace_period_minutes !== undefined
        ? nullableNumber(grace_period_minutes, (value) => parseInt(value, 10))
        : existing.grace_period_minutes,
      late_threshold_minutes: late_threshold_minutes !== undefined
        ? nullableNumber(late_threshold_minutes, (value) => parseInt(value, 10))
        : existing.late_threshold_minutes,
      working_hours_full_day: working_hours_full_day !== undefined
        ? nullableNumber(working_hours_full_day, (value) => parseFloat(value))
        : existing.working_hours_full_day,
      working_hours_half_day: working_hours_half_day !== undefined
        ? nullableNumber(working_hours_half_day, (value) => parseFloat(value))
        : existing.working_hours_half_day,
    });

    // AMS employee edits are database-only. Never silently write to a K40
    // merely because someone corrected a local employee name or enrollment ID.
    res.json({ message: 'AMS employee updated. No biometric device was changed.', employee, device_push: [] });
  } catch (error) {
    console.error('Update employee error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function pushEmployeeToDevices(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid employee ID.' });
    return res.status(405).json({
      code: 'DEVICE_USER_WRITES_DISABLED',
      error: 'Push to biometric devices is disabled until identity-safe hardware writes are verified. AMS employee records are unchanged.',
    });
  } catch (error) {
    console.error('Push employee to devices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}


module.exports = { listEmployees, getEmployee, createEmployee, updateEmployee, pushEmployeeToDevices };
