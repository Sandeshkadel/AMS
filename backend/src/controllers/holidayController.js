const holidayRepository = require('../repositories/holidayRepository');
const { syncAffectedEmployees } = require('../services/sandwichSync');
const { addDays, toDateKey } = require('../services/sandwichPolicy');
const { parseId } = require('../utils/validate');
const { isStrictDate } = require('../services/attendanceContracts');
const { getCachedSettings, todayInTimezone } = require('../services/settings');

const SYNC_PAD_DAYS = 40;

async function syncAroundDate(date) {
  if (!date) return;
  const key = toDateKey(date);
  await syncAffectedEmployees(addDays(key, -SYNC_PAD_DAYS), addDays(key, SYNC_PAD_DAYS));
}


async function syncHolidayOccurrences(holiday) {
  if (!holiday?.date) return;
  await syncAroundDate(holiday.date);
  if (!holiday.is_recurring) return;

  const settings = getCachedSettings();
  const today = todayInTimezone(settings.timezone);
  const currentYear = Number(today.slice(0, 4));
  const monthDay = String(holiday.date).slice(5, 10);
  for (const year of [currentYear - 1, currentYear, currentYear + 1]) {
    const candidate = `${year}-${monthDay}`;
    if (isStrictDate(candidate)) await syncAroundDate(candidate);
  }
}

async function listHolidays(req, res) {
  try {
    const { year } = req.query;
    const holidays = await holidayRepository.list({ year });
    res.json({ holidays });
  } catch (error) {
    console.error('List holidays error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function createHoliday(req, res) {
  try {
    const { name, date, description, is_recurring } = req.body;
    if (!name || !date) {
      return res.status(400).json({ error: 'Name and date are required.' });
    }
    if (!isStrictDate(date)) {
      return res.status(400).json({ error: 'Invalid date format.' });
    }
    if (holidayRepository.findExactDuplicate(name, date)) {
      return res.status(409).json({ error: 'This holiday name is already defined for that date.' });
    }
    const holiday = await holidayRepository.create({
      name: String(name).trim(),
      date,
      description,
      is_recurring,
      created_by: null,
    });
    await syncHolidayOccurrences(holiday);
    res.status(201).json({ message: 'Holiday created', holiday });
  } catch (error) {
    console.error('Create holiday error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateHoliday(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid holiday ID.' });
    const { name, date, description, is_recurring } = req.body;
    if (date && !isStrictDate(date)) {
      return res.status(400).json({ error: 'Invalid date format.' });
    }
    const existing = await holidayRepository.findById(id);
    if (!existing) {
      return res.status(404).json({ error: 'Holiday not found.' });
    }
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextDate = date || existing.date;
    if (holidayRepository.findExactDuplicate(nextName, nextDate, id)) {
      return res.status(409).json({ error: 'This holiday name is already defined for that date.' });
    }
    const holiday = await holidayRepository.update(id, { name: nextName, date, description, is_recurring });
    await syncHolidayOccurrences(existing);
    await syncHolidayOccurrences(holiday);
    res.json({ message: 'Holiday updated', holiday });
  } catch (error) {
    console.error('Update holiday error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function deleteHoliday(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid holiday ID.' });
    const existing = await holidayRepository.findById(id);
    if (!existing) {
      return res.status(404).json({ error: 'Holiday not found.' });
    }
    await holidayRepository.remove(id);
    await syncHolidayOccurrences(existing);
    res.json({ message: 'Holiday deleted' });
  } catch (error) {
    console.error('Delete holiday error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = { listHolidays, createHoliday, updateHoliday, deleteHoliday };
