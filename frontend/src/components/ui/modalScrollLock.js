// Prevent overlapping modals from leaving document.body locked after dismissal.
let count = 0;
let previousOverflow = '';

export function acquireModalScrollLock() {
  if (typeof document === 'undefined' || !document.body) return () => {};

  if (count === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  count += 1;
  let released = false;

  return () => {
    if (released) return;
    released = true;
    count -= 1;
    if (count === 0) {
      document.body.style.overflow = previousOverflow;
      previousOverflow = '';
    }
  };
}
