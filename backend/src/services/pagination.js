const { addDays } = require('../utils/bikramSambat');

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizePagination(query = {}, {
  defaultPageSize = 100,
  maxPageSize = 500,
} = {}) {
  const page = positiveInteger(query.page, 1);
  const requestedSize = positiveInteger(query.page_size ?? query.pageSize, defaultPageSize);
  const pageSize = Math.min(Math.max(requestedSize, 1), maxPageSize);
  return {
    page,
    pageSize,
    offset: (page - 1) * pageSize,
  };
}

function paginationMeta({ page, pageSize, total }) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const totalPages = Math.max(1, Math.ceil(safeTotal / pageSize));
  return {
    page,
    page_size: pageSize,
    total: safeTotal,
    total_pages: totalPages,
    has_previous: page > 1,
    has_next: page < totalPages,
  };
}

function daySpan(startDate, endDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate || '')) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate || ''))) {
    return null;
  }
  // Date.parse accepts impossible dates such as February 30. Reject them.
  try {
    if (addDays(startDate, 0) !== startDate || addDays(endDate, 0) !== endDate) return null;
  } catch (_) {
    return null;
  }
  const start = Date.parse(startDate + 'T00:00:00Z');
  const end = Date.parse(endDate + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.floor((end - start) / 86400000) + 1;
}

module.exports = {
  normalizePagination,
  paginationMeta,
  daySpan,
};
