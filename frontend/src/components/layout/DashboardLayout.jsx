import { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { motion, useReducedMotion } from 'motion/react';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import { LoadingScreen } from '../ui/Spinner';
import PageErrorBoundary from '../ui/PageErrorBoundary';

export default function DashboardLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const location = useLocation();
  const reduceMotion = useReducedMotion();
  const [apiUnavailable, setApiUnavailable] = useState(false);

  useEffect(() => {
    const handleUnavailable = () => setApiUnavailable(true);
    window.addEventListener('ams:business-api-unavailable', handleUnavailable);
    return () => window.removeEventListener('ams:business-api-unavailable', handleUnavailable);
  }, []);

  return (
    <div className="min-h-dvh bg-slate-50 lg:pl-64">
      <a
        href="#main-content"
        className="fixed left-4 top-3 z-[100] -translate-y-20 rounded-lg bg-slate-950 px-4 py-2 text-sm font-semibold text-white shadow-lg transition-transform focus:translate-y-0 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
      >
        Skip to main content
      </a>

      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="flex min-h-dvh min-w-0 flex-col">
        <Topbar onToggleSidebar={() => setSidebarOpen(true)} />

        {apiUnavailable && (
          <div role="alert" className="mx-4 mt-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:mx-6 lg:mx-8">
            <div className="min-w-0">
              <p className="font-semibold">Attendance data service unavailable</p>
              <p className="mt-1 text-xs leading-5">This deployment can authenticate users, but its employee, attendance, device, and reporting APIs are not connected yet. Empty views must not be treated as proof that saved records were deleted.</p>
            </div>
            <button type="button" onClick={() => setApiUnavailable(false)} className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100">Dismiss</button>
          </div>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className="min-w-0 flex-1 overflow-x-hidden px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7"
        >
          <motion.div
            key={location.pathname}
            className="content-shell"
            initial={reduceMotion ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduceMotion ? 0.01 : 0.16, ease: 'easeOut' }}
          >
            <PageErrorBoundary key={location.pathname}>
              <Suspense fallback={<LoadingScreen message="Loading page..." />}>
                <Outlet />
              </Suspense>
            </PageErrorBoundary>
          </motion.div>
        </main>

      </div>
    </div>
  );
}
