export default function Toolbar({ leading, trailing, className = '', children }) {
  return (
    <div className={`section-toolbar ${className}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
        {leading}
        {children}
      </div>
      {trailing && <div className="flex flex-wrap items-center gap-2 sm:ml-auto">{trailing}</div>}
    </div>
  );
}
