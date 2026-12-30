import { useDateSystem } from '../../context/DateSystemContext';
import { adToBs, bsToAd, bsToday, daysInBsMonth } from '../../utils/bikramSambat';
import BsDatePicker from './BsDatePicker';

const pad = (n) => String(n).padStart(2, '0');

export default function DateRangeSelector({ startDate, endDate, onStartChange, onEndChange, presets = true, dayNav = true }) {
  const { isBs } = useDateSystem();

  function applyPreset(preset) {
    const today = new Date();
    const y = today.getFullYear();
    const m = today.getMonth();
    const d = today.getDate();

    if (isBs) {
      const parts = bsToday().split('-').map(Number);
      const by = parts[0];
      const bm = parts[1];
      const bsStart = `${by}-${pad(bm)}-01`;
      const bsEnd = `${by}-${pad(bm)}-${daysInBsMonth(by, bm)}`;
      let sy = by;
      let sm = bm;
      switch (preset) {
        case 'today': {
          const todayBs = bsToday();
          onStartChange(bsToAd(todayBs));
          onEndChange(bsToAd(todayBs));
          break;
        }
        case 'this_week': {
          const dayOfWeek = today.getDay();
          const mon = new Date(today);
          mon.setDate(d - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
          const sun = new Date(mon);
          sun.setDate(mon.getDate() + 6);
          onStartChange(`${mon.getFullYear()}-${pad(mon.getMonth() + 1)}-${pad(mon.getDate())}`);
          onEndChange(`${sun.getFullYear()}-${pad(sun.getMonth() + 1)}-${pad(sun.getDate())}`);
          break;
        }
        case 'this_month': {
          onStartChange(bsToAd(bsStart));
          onEndChange(bsToAd(bsEnd));
          break;
        }
        case 'last_3_months': {
          for (let i = 0; i < 2; i++) {
            sm -= 1;
            if (sm < 1) { sm = 12; sy -= 1; }
          }
          onStartChange(bsToAd(`${sy}-${pad(sm)}-01`));
          onEndChange(bsToAd(bsEnd));
          break;
        }
      }
      return;
    }

    switch (preset) {
      case 'today': {
        const s = `${y}-${pad(m + 1)}-${pad(d)}`;
        onStartChange(s); onEndChange(s);
        break;
      }
      case 'this_week': {
        const dayOfWeek = today.getDay();
        const mon = new Date(today);
        mon.setDate(d - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
        const sun = new Date(mon);
        sun.setDate(mon.getDate() + 6);
        onStartChange(`${mon.getFullYear()}-${pad(mon.getMonth() + 1)}-${pad(mon.getDate())}`);
        onEndChange(`${sun.getFullYear()}-${pad(sun.getMonth() + 1)}-${pad(sun.getDate())}`);
        break;
      }
      case 'this_month': {
        onStartChange(`${y}-${pad(m + 1)}-01`);
        const lastDay = new Date(y, m + 1, 0).getDate();
        onEndChange(`${y}-${pad(m + 1)}-${pad(lastDay)}`);
        break;
      }
      case 'last_3_months': {
        const start = new Date(y, m - 2, 1);
        onStartChange(`${start.getFullYear()}-${pad(start.getMonth() + 1)}-01`);
        const lastDay = new Date(y, m + 1, 0).getDate();
        onEndChange(`${y}-${pad(m + 1)}-${pad(lastDay)}`);
        break;
      }
    }
  }

  function stepDay(delta) {
    const next = (str) => {
      const [y, m, d] = str.split('-').map(Number);
      const dt = new Date(y, m - 1, d + delta);
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
    };
    if (!startDate || !endDate) return;
    onStartChange(next(startDate));
    onEndChange(next(endDate));
  }

  const PRESETS = [
    { key: 'today', label: 'Today' },
    { key: 'this_week', label: 'This Week' },
    { key: 'this_month', label: 'This Month' },
    { key: 'last_3_months', label: 'Last 3 Months' },
  ];

  return (
    <div className="flex items-center gap-2">
      {dayNav && (
        <div className="flex items-center rounded-lg border border-gray-200 bg-white overflow-hidden">
          <button type="button" onClick={() => stepDay(-1)} title="Previous day" aria-label="Previous day" className="px-2 py-1.5 text-gray-500 hover:bg-gray-100 transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          </button>
          <button type="button" onClick={() => stepDay(1)} title="Next day" aria-label="Next day" className="px-2 py-1.5 text-gray-500 hover:bg-gray-100 border-l border-gray-200 transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>
      )}
      {presets && PRESETS.map((p) => (
        <button key={p.key} type="button" onClick={() => applyPreset(p.key)}
          className="px-2.5 py-1.5 text-xs font-medium text-gray-600 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg transition-colors">
          {p.label}
        </button>
      ))}
      <div className="flex items-center gap-1">
        {isBs ? (
          <>
            <BsDatePicker value={startDate ? adToBs(startDate) : ''} onChange={(bs) => onStartChange(bsToAd(bs))} placeholder="From" className="w-32" />
            <span className="text-gray-400 text-xs">to</span>
            <BsDatePicker value={endDate ? adToBs(endDate) : ''} onChange={(bs) => onEndChange(bsToAd(bs))} placeholder="To" className="w-32" />
          </>
        ) : (
          <>
            <input type="date" value={startDate} onChange={(e) => onStartChange(e.target.value)}
              className="w-32 px-2 py-1.5 border border-gray-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500" />
            <span className="text-gray-400 text-xs">to</span>
            <input type="date" value={endDate} onChange={(e) => onEndChange(e.target.value)}
              className="w-32 px-2 py-1.5 border border-gray-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </>
        )}
      </div>
    </div>
  );
}
