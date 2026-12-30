import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

const ToastContext = createContext(null);

const VARIANTS = {
  success: {
    border: 'border-emerald-200',
    icon: 'bg-emerald-100 text-emerald-700',
    title: 'text-emerald-950',
    symbol: '✓',
  },
  error: {
    border: 'border-red-200',
    icon: 'bg-red-100 text-red-700',
    title: 'text-red-950',
    symbol: '!',
  },
  warning: {
    border: 'border-amber-200',
    icon: 'bg-amber-100 text-amber-700',
    title: 'text-amber-950',
    symbol: '!',
  },
  info: {
    border: 'border-blue-200',
    icon: 'bg-blue-100 text-blue-700',
    title: 'text-blue-950',
    symbol: 'i',
  },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());
  const reduceMotion = useReducedMotion();

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) window.clearTimeout(timer);
    timersRef.current.delete(id);
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback((variant, message, options = {}) => {
    const id = options.id || `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const duration = options.duration ?? (variant === 'error' ? 6000 : 4000);
    const toast = {
      id,
      variant: VARIANTS[variant] ? variant : 'info',
      message,
      title: options.title || null,
    };

    setToasts((previous) => {
      const withoutExisting = previous.filter((item) => item.id !== id);
      return [...withoutExisting, toast].slice(-4);
    });

    const existingTimer = timersRef.current.get(id);
    if (existingTimer) window.clearTimeout(existingTimer);

    if (duration > 0) {
      const timer = window.setTimeout(() => dismiss(id), duration);
      timersRef.current.set(id, timer);
    }

    return id;
  }, [dismiss]);

  const api = useMemo(() => ({
    success: (message, options) => push('success', message, options),
    error: (message, options) => push('error', message, options),
    warning: (message, options) => push('warning', message, options),
    info: (message, options) => push('info', message, options),
    dismiss,
  }), [dismiss, push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="pointer-events-none fixed right-4 top-20 z-[80] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
        aria-live="polite"
        aria-atomic="false"
      >
        <AnimatePresence initial={false}>
          {toasts.map((toast) => {
            const style = VARIANTS[toast.variant] || VARIANTS.info;
            return (
              <motion.div
                key={toast.id}
                role={toast.variant === 'error' ? 'alert' : 'status'}
                className={`pointer-events-auto rounded-xl border bg-white p-3 shadow-lg ${style.border}`}
                initial={reduceMotion ? false : { opacity: 0, y: -8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 16 }}
                transition={{ duration: reduceMotion ? 0.01 : 0.16, ease: 'easeOut' }}
              >
                <div className="flex items-start gap-3">
                  <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${style.icon}`}>
                    {style.symbol}
                  </div>
                  <div className="min-w-0 flex-1">
                    {toast.title && (
                      <p className={`text-sm font-semibold ${style.title}`}>{toast.title}</p>
                    )}
                    <p className={`${toast.title ? 'mt-0.5' : ''} text-sm leading-5 text-slate-600`}>
                      {toast.message}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => dismiss(toast.id)}
                    className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    aria-label="Dismiss notification"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside ToastProvider');
  return context;
}
