import { useEffect, useRef } from 'react';
import Modal from './Modal';
import Button from './Button';

export default function ConfirmDialog({ open, title, message, confirmLabel, confirmColor, onConfirm, onCancel, showInput, inputLabel, inputValue, onInputChange, inputPlaceholder, inputRequired }) {
  const inputRef = useRef(null);

  useEffect(() => {
    if (open && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  if (!open) return null;

  const isDanger = confirmColor === 'red';
  const requiredInputMissing = !!(
    showInput &&
    inputRequired &&
    !String(inputValue || '').trim()
  );

  return (
    <Modal title={title} onClose={onCancel} width="max-w-md">
      {message && (
        <div className="flex items-start gap-3 mb-4">
          <div className={`shrink-0 w-10 h-10 rounded-xl flex items-center justify-center ${isDanger ? 'bg-red-50' : 'bg-blue-50'}`}>
            {isDanger ? (
              <svg className="w-5 h-5 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            ) : (
              <svg className="w-5 h-5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            )}
          </div>
          <p className="text-sm text-gray-600 pt-1.5">{message}</p>
        </div>
      )}

      {showInput && (
        <div className="mb-4">
          <label className="label">{inputLabel || 'Reason'}</label>
          <input ref={inputRef} type="text" value={inputValue || ''} onChange={(e) => onInputChange?.(e.target.value)}
            placeholder={inputPlaceholder || 'Enter reason...'} required={inputRequired} className="input" />
          {inputRequired && (
            <p className="mt-1.5 text-xs text-slate-500">A reason is required before this action can continue.</p>
          )}
        </div>
      )}

      <div className="flex justify-end gap-3">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button variant={isDanger ? 'danger' : 'primary'} onClick={onConfirm} disabled={requiredInputMissing}>{confirmLabel || 'Confirm'}</Button>
      </div>
    </Modal>
  );
}
