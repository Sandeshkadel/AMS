export default function Card({
  title,
  subtitle,
  actions,
  className = '',
  bodyClassName = '',
  children,
  interactive = false,
}) {
  return (
    <div className={`${interactive ? 'interactive-card' : 'card'} ${className}`}>
      {(title || subtitle || actions) && (
        <div className="card-header">
          <div className="min-w-0">
            {title && <h3 className="card-title">{title}</h3>}
            {subtitle && <p className="card-subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={title || subtitle || actions ? bodyClassName || 'card-body' : bodyClassName || 'p-5'}>
        {children}
      </div>
    </div>
  );
}
