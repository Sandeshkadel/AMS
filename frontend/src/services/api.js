import axios from 'axios';
import { normalizeApiError } from '../lib/error-message';

function isDesktopRuntime() {
  return typeof window !== 'undefined' && !!window.amsDesktop?.request;
}

function normalizeDesktopData(data) {
  if (typeof data !== 'string') return data;
  const trimmed = data.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return data;
  }
}

async function desktopAdapter(config) {
  const result = await window.amsDesktop.request({
    method: String(config.method || 'get').toUpperCase(),
    url: config.url,
    params: config.params || {},
    data: normalizeDesktopData(config.data),
    responseType: config.responseType || 'json',
  });

  const response = {
    data: result?.data ?? null,
    status: Number(result?.status || 500),
    statusText: '',
    headers: result?.headers || {},
    config,
    request: null,
  };

  if (response.status >= 200 && response.status < 300) return response;

  const error = new Error(response.data?.error || `Desktop request failed with status ${response.status}`);
  error.config = config;
  error.request = null;
  error.response = response;
  error.isAxiosError = true;
  throw error;
}

const API_BASE_URL = String(import.meta.env?.VITE_API_BASE_URL || '/api').trim() || '/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  timeout: 60000,
  withCredentials: true,
  ...(isDesktopRuntime() ? { adapter: desktopAdapter } : {}),
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    normalizeApiError(error);
    const requestUrl = String(error.config?.url || '');
    const isAuthRequest = requestUrl.startsWith('/auth/');
    if (error.response?.status === 401 && !isAuthRequest) {
      window.dispatchEvent(new Event('ams:auth-required'));
    }
    if (!isAuthRequest && (
      !error.response || error.response.status === 404 || error.response.status === 503 || error.response.status >= 500
    )) {
      window.dispatchEvent(new Event('ams:business-api-unavailable'));
    }
    return Promise.reject(error);
  }
);

export default api;
