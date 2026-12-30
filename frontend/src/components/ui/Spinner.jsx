export default function Spinner({ className = '' }) {
  return (
    <svg className={`h-5 w-5 animate-spin text-blue-600 ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V1C5.925 1 1 5.925 1 12h3z" />
    </svg>
  );
}

export function LoadingScreen({ message = 'Loading…' }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-20 text-slate-500" role="status" aria-live="polite">
      <Spinner className="h-6 w-6" />
      <p className="text-sm">{message}</p>
    </div>
  );
}
