import { useEffect, useRef, useState } from 'react';
import { useDateSystem } from '../../context/DateSystemContext';
import { BS_MIN_YEAR, BS_MAX_YEAR } from '../../utils/bikramSambat';

function pad(n) {
  return n > 9 ? String(n) : '0' + n;
}

export default function BsDatePicker({ value, onChange, placeholder, className = '', ariaLabel }) {
  const { bsToday, bsToAd, bsMonthName, bsDaysInMonth } = useDateSystem();
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(null);
  const [viewMonth, setViewMonth] = useState(null);
  const wrapRef = useRef(null);

  const todayBs = bsToday();
  const todayParts = todayBs.split('-').map(Number);

  const selParts = value ? value.split('-').map(Number) : null;

  useEffect(() => {
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  function openPicker() {
    const base = selParts || todayParts;
    setViewYear(base[0]);
    setViewMonth(base[1]);
    setOpen(true);
  }

  function shiftMonth(delta) {
    let y = viewYear;
    let m = viewMonth + delta;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    if (y < BS_MIN_YEAR || y > BS_MAX_YEAR) return;
    setViewYear(y);
    setViewMonth(m);
  }

  function shiftYear(delta) {
    const year = viewYear + delta;
    if (year >= BS_MIN_YEAR && year <= BS_MAX_YEAR) setViewYear(year);
  }

  const viewReady = viewYear >= BS_MIN_YEAR && viewYear <= BS_MAX_YEAR && viewMonth >= 1 && viewMonth <= 12;
  const daysInMonth = viewReady ? bsDaysInMonth(viewYear, viewMonth) : 0;
  const firstWeekday = viewReady ? new Date(bsToAd(`${viewYear}-${pad(viewMonth)}-01`) + 'T00:00:00').getDay() : 0;

  const cells = [];
  if (viewReady) {
    for (let i = 0; i < firstWeekday; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  }

  return (
    <div className={`relative inline-block ${className}`} ref={wrapRef}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPicker())}
        className={`w-full px-2 py-1.5 border border-gray-200 rounded text-xs text-left focus:outline-none focus:ring-1 focus:ring-blue-500 flex items-center justify-between gap-1 ${value ? 'text-gray-800' : 'text-gray-400'}`}
      >
        <span>{value ? `${bsMonthName(selParts[1])} ${selParts[2]}, ${selParts[0]}` : (placeholder || 'Select date')}</span>
        <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      </button>

      {open && viewReady && (
        <div className="absolute z-40 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg w-64 p-2">
          <div className="flex items-center justify-between mb-1">
            <button type="button" disabled={viewYear <= BS_MIN_YEAR} onClick={() => shiftYear(-1)} className="p-1 text-gray-400 hover:text-gray-700">«</button>
            <button type="button" disabled={viewYear === BS_MIN_YEAR && viewMonth === 1} onClick={() => shiftMonth(-1)} className="p-1 text-gray-400 hover:text-gray-700">‹</button>
            <div className="text-xs font-semibold text-gray-700">
              {bsMonthName(viewMonth)} {viewYear}
            </div>
            <button type="button" disabled={viewYear === BS_MAX_YEAR && viewMonth === 12} onClick={() => shiftMonth(1)} className="p-1 text-gray-400 hover:text-gray-700">›</button>
            <button type="button" disabled={viewYear >= BS_MAX_YEAR} onClick={() => shiftYear(1)} className="p-1 text-gray-400 hover:text-gray-700">»</button>
          </div>

          <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] text-gray-400 mb-1">
            {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w, i) => <div key={i} className="py-0.5">{w}</div>)}
          </div>

          <div className="grid grid-cols-7 gap-0.5">
            {cells.map((d, i) => {
              if (!d) return <div key={`e${i}`} />;
              const bsDate = `${viewYear}-${pad(viewMonth)}-${pad(d)}`;
              const isSelected = selParts && selParts[0] === viewYear && selParts[1] === viewMonth && selParts[2] === d;
              const isToday = todayParts[0] === viewYear && todayParts[1] === viewMonth && todayParts[2] === d;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => { onChange(bsDate); setOpen(false); }}
                  className={`h-7 rounded text-xs transition-colors ${isSelected ? 'bg-blue-600 text-white' : isToday ? 'bg-blue-50 text-blue-700 font-semibold' : 'text-gray-700 hover:bg-gray-100'}`}
                >
                  {d}
                </button>
              );
            })}
          </div>

          <div className="mt-1 pt-1 border-t border-gray-100 text-center">
            <button
              type="button"
              onClick={() => { onChange(todayBs); setOpen(false); }}
              className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
            >
              Today
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
