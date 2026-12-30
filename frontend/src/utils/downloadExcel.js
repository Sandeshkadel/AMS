const EXCEL_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function errorFromBlob(blob, fallback) {
  try {
    const text = (await blob.text()).slice(0, 2048);
    const json = JSON.parse(text);
    if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  } catch {
    // A backend/proxy HTML error is not an Excel workbook.
  }
  return fallback;
}

export async function assertExcelWorkbook(blob) {
  if (!(blob instanceof Blob) || blob.size < 4) {
    throw new Error('The server returned an empty or incomplete Excel file.');
  }
  const bytes = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    throw new Error(await errorFromBlob(blob, 'The server did not return a valid .xlsx Excel file.'));
  }
  if (blob.size < 100) {
    throw new Error('The server returned an incomplete Excel workbook.');
  }
  return blob;
}

export async function downloadExcelResponse(response, filename) {
  const received = response?.data;
  const blob = received instanceof Blob ? received : new Blob([received]);
  await assertExcelWorkbook(blob);
  // Only the server controls file bytes. Setting a MIME label cannot turn
  // JSON, CSV or truncated data into an Excel workbook.
  const file = blob.type === EXCEL_MIME ? blob : new Blob([blob], { type: EXCEL_MIME });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  try {
    anchor.href = url;
    anchor.download = filename.endsWith('.xlsx') ? filename : filename + '.xlsx';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // Firefox and slower browsers can still be starting the download after
    // click() returns. Revoking immediately may truncate the saved workbook.
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

export async function excelExportError(error, fallback = 'Excel export failed. Please try again.') {
  if (error?.response?.data instanceof Blob) {
    return errorFromBlob(error.response.data, fallback);
  }
  return error?.response?.data?.error || error?.message || fallback;
}
