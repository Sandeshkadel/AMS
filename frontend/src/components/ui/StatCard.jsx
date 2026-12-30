export default function StatCard({ label, value, sub, icon, accent = 'blue', loading }) {
  const accents = {
    blue: 'bg-blue-50 text-blue-600',
    green: 'bg-emerald-50 text-emerald-600',
    red: 'bg-red-50 text-red-600',
    amber: 'bg-amber-50 text-amber-600',
    purple: 'bg-purple-50 text-purple-600',
    indigo: 'bg-indigo-50 text-indigo-600',
    gray: 'bg-slate-100 text-slate-500',
  };

  return (
    <div className="card flex min-w-0 items-start gap-4 p-4">
      {icon && (
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${accents[accent] || accents.blue}`}>
          {icon}
        </div>
      )}
      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        {loading ? (
          <div className="mt-2 h-6 w-16 animate-pulse rounded bg-slate-200" />
        ) : (
          <p className="mt-1 truncate text-2xl font-semibold tracking-tight text-slate-950">{value ?? '–'}</p>
        )}
        {sub && <p className="mt-1 text-xs leading-5 text-slate-500">{sub}</p>}
      </div>
    </div>
  );
}
