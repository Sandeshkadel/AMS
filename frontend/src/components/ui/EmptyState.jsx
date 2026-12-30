export default function EmptyState({ icon, title = 'Nothing here yet', message, action }) {
  return (
    <div className="empty flex flex-col items-center px-6">
      {icon && (
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-400">
          {icon}
        </div>
      )}
      <p className="font-medium text-slate-700">{title}</p>
      {message && <p className="mt-1 max-w-lg text-center text-sm leading-6 text-slate-500">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
