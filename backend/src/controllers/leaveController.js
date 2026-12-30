const leaveRepository = require('../repositories/leaveRepository');
const { getCachedSettings, getSandwichPolicy } = require('../services/settings');
const { addDays, toDateKey } = require('../services/sandwichPolicy');
const { parseId, isValidDate } = require('../utils/validate');

// The system is attendance-driven: leave requests are not created or approved.
// This endpoint returns the materialized leave rows (sandwich unpaid days) plus
// any historical leave data kept for continuity.
async function listLeaves(req, res) {
  try {
    const { employee_id, status, leave_type } = req.query;
    const leaves = await leaveRepository.list({ employee_id, status, leave_type });
    res.json({ leaves });
  } catch (error) {
    console.error('List leaves error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

// Detail data for materialized sandwich unpaid days in a date range, grouped by
// employee and holiday/weekend block. Lets HR pull the full picture in one call.
async function sandwichDetails(req, res) {
  try {
    const employeeId = req.query.employee_id ? parseId(req.query.employee_id) : null;
    const { start_date, end_date } = req.query;
    if ((start_date && !isValidDate(start_date)) || (end_date && !isValidDate(end_date))) {
      return res.status(400).json({ error: 'Invalid date format.' });
    }
    const policy = getSandwichPolicy(getCachedSettings());

    const rows = await leaveRepository.findSandwichRows({
      employee_id: employeeId,
      start_date,
      end_date,
    });

    const employees = new Map();
    for (const r of rows) {
      if (!employees.has(r.employee_id)) {
        employees.set(r.employee_id, {
          employee_id: r.employee_id,
          emp_code: r.emp_code,
          emp_name: r.emp_name,
          unpaid_days: 0,
          blocks: [],
        });
      }
      const emp = employees.get(r.employee_id);
      emp.unpaid_days += 1;
      let block = emp.blocks.find(b => b.block_start === r.sandwich_block_start && b.block_end === r.sandwich_block_end);
      if (!block) {
        block = {
          block_start: r.sandwich_block_start,
          block_end: r.sandwich_block_end,
          before_date: r.sandwich_block_start ? addDays(toDateKey(r.sandwich_block_start), -1) : null,
          after_date: r.sandwich_block_end ? addDays(toDateKey(r.sandwich_block_end), 1) : null,
          days: [],
        };
        emp.blocks.push(block);
      }
      block.days.push({
        date: toDateKey(r.start_date),
        kind: 'holiday',
      });
    }

    res.json({
      sandwich_enabled: policy.enabled,
      max_block_days: policy.maxBlockDays,
      employees: Array.from(employees.values()),
    });
  } catch (error) {
    console.error('Sandwich details error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = { listLeaves, sandwichDetails };
