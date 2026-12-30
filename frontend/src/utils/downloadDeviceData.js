const DEVICE_DATA_TYPE = 'application/vnd.mih.ams-device-data+json';
const REVOKE_DELAY_MS = 30000;

/**
 * Download the exact exported AMS device package bytes. Delayed revocation
 * prevents a slow browser from losing the object URL while saving the file.
 */
export function downloadDeviceData(data, filename, {
  documentRef = document,
  urlApi = URL,
  defer = window.setTimeout.bind(window),
} = {}) {
  let bytes;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (data instanceof Uint8Array) bytes = data;
  else if (typeof data === 'string') bytes = new TextEncoder().encode(data);
  else bytes = new TextEncoder().encode(JSON.stringify(data));

  const url = urlApi.createObjectURL(new Blob([bytes], { type: DEVICE_DATA_TYPE }));
  const link = documentRef.createElement('a');
  try {
    link.href = url;
    link.download = filename;
    documentRef.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    defer(() => urlApi.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
}

export { REVOKE_DELAY_MS };
