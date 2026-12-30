import { useEffect, useRef } from 'react';

export function useAutoRefresh(reload, intervalMs = 60000, enabled = true) {
  const reloadRef = useRef(reload);

  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return undefined;
    let running = false;

    const tick = async () => {
      if (running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        await reloadRef.current();
      } catch (error) {
        console.warn('[auto-refresh] Refresh failed:', error?.message || error);
      } finally {
        running = false;
      }
    };

    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [intervalMs, enabled]);
}
