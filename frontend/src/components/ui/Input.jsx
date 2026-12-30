import { useId, useState } from 'react';

function useFieldIds(id, hint, error) {
  const generated = useId();
  const fieldId = id || `field-${generated.replace(/:/g, '')}`;
  return {
    fieldId,
    hintId: hint ? `${fieldId}-hint` : undefined,
    errorId: error ? `${fieldId}-error` : undefined,
  };
}

function describedBy(explicit, hintId, errorId) {
  return [explicit, hintId, errorId].filter(Boolean).join(' ') || undefined;
}

export function Input({ label, hint, error, id, className = '', wrapperClassName = '', revealable = false, ...props }) {
  const { fieldId, hintId, errorId } = useFieldIds(id, hint, error);
  const [revealed, setRevealed] = useState(false);
  const canReveal = revealable && props.type === 'password';
  return (
    <div className={wrapperClassName}>
      {label && <label htmlFor={fieldId} className="label">{label}</label>}
      <div className={canReveal ? 'relative' : undefined}>
        <input
          id={fieldId}
          className={`input ${error ? 'border-red-400 focus:border-red-500' : ''} ${canReveal ? 'pr-12' : ''} ${className}`}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(props['aria-describedby'], hintId, errorId)}
          {...props}
          type={canReveal && revealed ? 'text' : props.type}
        />
        {canReveal && (
          <button
            type="button"
            aria-label={revealed ? 'Hide password' : 'Show password'}
            aria-pressed={revealed}
            title={revealed ? 'Hide password' : 'Show password'}
            onClick={() => setRevealed((old) => !old)}
            className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            {revealed ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18M10.6 10.7a2 2 0 002.7 2.7M9.8 5.2a10.8 10.8 0 012.2-.2c5.5 0 9 7 9 7a17 17 0 01-3.3 4.1M6.3 6.4C3.9 8 3 12 3 12s3.5 7 9 7c1.5 0 2.8-.5 4-1.2"/>
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            )}
          </button>
        )}
      </div>
      {hint && !error && <p id={hintId} className="mt-1.5 text-xs leading-5 text-slate-500">{hint}</p>}
      {error && <p id={errorId} className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}

export function Textarea({ label, hint, error, id, className = '', wrapperClassName = '', ...props }) {
  const { fieldId, hintId, errorId } = useFieldIds(id, hint, error);
  return (
    <div className={wrapperClassName}>
      {label && <label htmlFor={fieldId} className="label">{label}</label>}
      <textarea
        id={fieldId}
        className={`textarea ${error ? 'border-red-400 focus:border-red-500' : ''} ${className}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(props['aria-describedby'], hintId, errorId)}
        {...props}
      />
      {hint && !error && <p id={hintId} className="mt-1.5 text-xs leading-5 text-slate-500">{hint}</p>}
      {error && <p id={errorId} className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}

export function Select({ label, hint, error, id, className = '', wrapperClassName = '', children, ...props }) {
  const { fieldId, hintId, errorId } = useFieldIds(id, hint, error);
  return (
    <div className={wrapperClassName}>
      {label && <label htmlFor={fieldId} className="label">{label}</label>}
      <select
        id={fieldId}
        className={`select ${error ? 'border-red-400 focus:border-red-500' : ''} ${className}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(props['aria-describedby'], hintId, errorId)}
        {...props}
      >
        {children}
      </select>
      {hint && !error && <p id={hintId} className="mt-1.5 text-xs leading-5 text-slate-500">{hint}</p>}
      {error && <p id={errorId} className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}
