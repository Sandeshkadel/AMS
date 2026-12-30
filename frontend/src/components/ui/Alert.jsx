const STYLES = {
  info: 'border-blue-200 bg-blue-50 text-blue-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  danger: 'border-red-200 bg-red-50 text-red-900',
};

export default function Alert({ variant = 'info', title, children, actions, className = '' }) {
  return (
    <div role={variant === 'danger' ? 'alert' : 'status'} className={`rounded-xl border px-4 py-3 ${STYLES[variant] || STYLES.info} ${className}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {title && <p className="text-sm font-semibold">{title}</p>}
          {children && <div className={`${title ? 'mt-1' : ''} text-sm leading-6 opacity-80`}>{children}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
