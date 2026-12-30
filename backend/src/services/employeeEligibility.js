function effectiveJoinDate(employee) {
  const value = employee?.hire_date || employee?.created_at || null;
  return value ? String(value).slice(0, 10) : null;
}

function isEmployeeEligibleOn(employee, date) {
  const joinDate = effectiveJoinDate(employee);
  return !joinDate || joinDate <= date;
}

const EFFECTIVE_JOIN_SQL = "DATE(COALESCE(NULLIF(e.hire_date, ''), e.created_at))";

module.exports = {
  effectiveJoinDate,
  isEmployeeEligibleOn,
  EFFECTIVE_JOIN_SQL,
};
