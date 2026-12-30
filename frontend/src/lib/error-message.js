function firstText(values) {
  return values.find((value) => typeof value === 'string' && value.trim())?.trim() || '';
}

export function getErrorMessage(error, fallback = 'Something went wrong. Please try again.') {
  const body = error?.response?.data;
  const nested = body?.error;
  return firstText([
    typeof nested === 'object' && nested !== null ? nested.message : '',
    typeof nested === 'object' && nested !== null ? nested.error : '',
    typeof nested === 'string' ? nested : '',
    body?.message,
    error?.message,
    typeof error === 'string' ? error : '',
  ]) || fallback;
}

export function normalizeApiError(error) {
  const body = error?.response?.data;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return error;

  const nested = body.error;
  const nestedCode = nested && typeof nested === 'object' ? nested.code : undefined;
  const message = getErrorMessage({ response: { data: body }, message: error?.message }, 'Request failed.');

  error.response.data = {
    ...body,
    ...(body.code || !nestedCode ? {} : { code: nestedCode }),
    error: message,
  };
  error.message = message;
  return error;
}
