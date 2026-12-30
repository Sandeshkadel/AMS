import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api from '../services/api';
import { connectSocket, disconnectSocket } from '../services/socket';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [sessionExpiresAt, setSessionExpiresAt] = useState(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(() => {
    disconnectSocket();
    setUser(null);
    setSessionExpiresAt(null);
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      if (window.amsDesktop?.isDesktop) {
        const setup = await api.get('/desktop/setup-status');
        if (setup.data?.required) {
          setSetupRequired(true);
          clearSession();
          return null;
        }
        setSetupRequired(false);
      }

      const res = await api.get('/auth/me');
      setUser(res.data.user || null);
      setSessionExpiresAt(res.data.session?.expires_at || null);
      if (res.data.user) connectSocket();
      return res.data.user || null;
    } catch (error) {
      if (error.response?.status === 401) {
        clearSession();
        return null;
      }
      clearSession();
      return null;
    } finally {
      setLoading(false);
    }
  }, [clearSession]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    const handler = () => clearSession();
    window.addEventListener('ams:auth-required', handler);
    return () => window.removeEventListener('ams:auth-required', handler);
  }, [clearSession]);

  useEffect(() => {
    if (!user || !sessionExpiresAt) return undefined;

    const remaining = Date.parse(sessionExpiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      clearSession();
      return undefined;
    }

    const timer = window.setTimeout(clearSession, remaining);
    return () => window.clearTimeout(timer);
  }, [user, sessionExpiresAt, clearSession]);

  const login = useCallback(async (username, password) => {
    const res = await api.post('/auth/login', { username, password });
    setSetupRequired(false);
    setUser(res.data.user || null);
    setSessionExpiresAt(res.data.session?.expires_at || null);
    connectSocket();
    return res.data.user;
  }, []);

  const setupAdmin = useCallback(async (username, password) => {
    const res = await api.post('/desktop/setup-admin', { username, password });
    setSetupRequired(false);
    setUser(res.data.user || null);
    setSessionExpiresAt(res.data.session?.expires_at || null);
    connectSocket();
    return res.data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      clearSession();
    }
  }, [clearSession]);

  const value = useMemo(() => ({
    user,
    sessionExpiresAt,
    loading,
    setupRequired,
    login,
    setupAdmin,
    logout,
    refreshSession,
  }), [user, sessionExpiresAt, loading, setupRequired, login, setupAdmin, logout, refreshSession]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
