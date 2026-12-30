const ExcelJS = require('exceljs');

const EXCEL_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// XML 1.0 forbids these control characters even inside otherwise valid text.
// Old biometric terminals sometimes emit them in user names and device notes.
const INVALID_XML_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/g;
const UNPAIRED_SURROGATES = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g;
const EXCEL_MAX_CELL_LENGTH = 32767;

// Excel has a hard 32,767 UTF-16-code-unit limit for text cells. ExcelJS can
// serialize longer values, but desktop Excel may offer to repair the workbook.
function excelSafeText(value) {
  const clean = String(value)
    .replace(INVALID_XML_CHARACTERS, '')
    .replace(UNPAIRED_SURROGATES, '');
  const clipped = clean.slice(0, EXCEL_MAX_CELL_LENGTH);
  // Do not leave a half-surrogate at the truncation boundary.
  return clipped.replace(/[\uD800-\uDBFF]$/, '');
}

function completePageMargins({ top = 0.5, bottom = 0.5, left = 0.5, right = 0.5 } = {}) {
  // OOXML pageMargins expects both header and footer margins as well.
  return { left, right, top, bottom, header: 0.3, footer: 0.3 };
}

function safeExcelCell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  if (typeof value === 'boolean' || value instanceof Date) return value;
  let text = excelSafeText(value);
  // Never interpret user/device-provided strings as formulas or links.
  if (/^[\s]*[=+@]/.test(text)) text = "'" + text.slice(0, EXCEL_MAX_CELL_LENGTH - 1);
  return text;
}

function requireExcelFormat(format) {
  if (format && format !== 'xlsx') {
    const error = new Error('Only Excel (.xlsx) export is supported.');
    error.statusCode = 400;
    throw error;
  }
}

async function sendExcelWorkbook(res, workbook, filename) {
  if (!/^[a-zA-Z0-9_-]+$/.test(filename)) {
    throw new Error('Invalid Excel export filename.');
  }
  if (!workbook.worksheets?.length) {
    throw new Error('Excel export has no worksheets.');
  }
  const raw = await workbook.xlsx.writeBuffer();
  const buffer = Buffer.from(raw);
  if (buffer.length < 100 || buffer[0] !== 0x50 || buffer[1] !== 0x4b ||
      buffer[2] !== 0x03 || buffer[3] !== 0x04) {
    throw new Error('Generated Excel workbook is incomplete or invalid.');
  }
  res.setHeader('Content-Type', EXCEL_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}

module.exports = { EXCEL_MIME, EXCEL_MAX_CELL_LENGTH, ExcelJS, safeExcelCell, completePageMargins, requireExcelFormat, sendExcelWorkbook };
