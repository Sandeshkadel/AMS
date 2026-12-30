const departmentRepository = require('../repositories/departmentRepository');
const { parseId } = require('../utils/validate');

async function listDepartments(req, res) {
  try {
    const departments = await departmentRepository.list();
    res.json({ departments });
  } catch (error) {
    console.error('List departments error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function getDepartment(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid department ID.' });
    const department = await departmentRepository.findById(id);
    if (!department) {
      return res.status(404).json({ error: 'Department not found.' });
    }
    res.json({ department });
  } catch (error) {
    console.error('Get department error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function createDepartment(req, res) {
  try {
    const { name, code, description } = req.body;
    if (!name || !code) {
      return res.status(400).json({ error: 'Name and code are required.' });
    }

    const duplicate = await departmentRepository.existsByNameOrCode(name, code);
    if (duplicate) {
      return res.status(409).json({ error: 'Department name or code already exists.' });
    }

    const department = await departmentRepository.create({ name, code, description });
    res.status(201).json({ message: 'Department created', department });
  } catch (error) {
    console.error('Create department error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateDepartment(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid department ID.' });
    const { name, code, description, is_active } = req.body;

    if (!(await departmentRepository.findById(id))) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    if (name || code) {
      const duplicate = await departmentRepository.existsByNameOrCode(name, code, id);
      if (duplicate) {
        return res.status(409).json({ error: 'Department name or code already exists.' });
      }
    }

    const department = await departmentRepository.update(id, { name, code, description, is_active });
    res.json({ message: 'Department updated', department });
  } catch (error) {
    console.error('Update department error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function deleteDepartment(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid department ID.' });
    if (!(await departmentRepository.findById(id))) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    await departmentRepository.clearEmployeeDepartment(id);
    await departmentRepository.remove(id);
    res.json({ message: 'Department deleted' });
  } catch (error) {
    console.error('Delete department error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = { listDepartments, getDepartment, createDepartment, updateDepartment, deleteDepartment };
