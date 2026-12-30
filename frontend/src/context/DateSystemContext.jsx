import { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import api from '../services/api';
import { LoadingScreen } from '../components/ui/Spinner';
import { readCalendarPreference, writeCalendarPreference, resolveCalendar, validCalendar } from '../utils/calendarPreference';
import { adToBs, bsToAd, bsToday, bsMonthName, BS_MONTH_NAMES, daysInBsMonth } from '../utils/bikramSambat';

const DateSystemContext = createContext(null);

function toAdStr(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(value);
  const trimmed = str.trim();
  // ISO strings with an explicit timezone ("...Z" / "...+05:45") are absolute
  // instants. Render them in the browser's local date so BS/AD labels match the
  // wall-clock day the user actually sees (raw UTC slicing drifts by a day).
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${dd}`;
    }
  }
  const t = str.indexOf('T');
  const datePart = (t > -1 ? str.slice(0, t) : str).split(' ')[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : null;
}

function bsParts(adValue) {
  const ad = toAdStr(adValue);
  if (!ad) return null;
  let bs;
  try { bs = adToBs(ad); } catch { return null; }
  const [y, m, d] = bs.split('-').map(Number);
  return { year: y, month: m, day: d, bs };
}

function fmtTime(adValue) {
  if (!adValue) return '---';
  const d = new Date(adValue);
  if (isNaN(d.getTime())) return '---';
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
}

export function DateSystemProvider({ children }) {
  const [organizationDefault, setOrganizationDefault] = useState('AD');
  const [preference, setPreference] = useState(() => { try { return readCalendarPreference(window.localStorage); } catch { return null; } });
  const dateSystem = resolveCalendar(preference, organizationDefault);
  const setDisplayCalendar = useCallback(value => {
    if (value !== null && !validCalendar(value)) return;
    setPreference(value);
    try { writeCalendarPreference(window.localStorage, value); } catch { /* storage disabled */ }
  }, []);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/settings');
      const sys = res.data.settings?.date_system === 'BS' ? 'BS' : 'AD';
      setOrganizationDefault(sys);
    } catch {
      // Keep the last known default and browser preference on a failed reload.
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const value = useMemo(() => {
    const isBs = dateSystem === 'BS';

    const fmtDate = (adValue) => {
      const ad = toAdStr(adValue);
      if (!ad) return '---';
      if (!isBs) {
        return new Date(ad + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
      }
      const p = bsParts(ad);
      if (!p) return ad;
      return `${bsMonthName(p.month)} ${p.day}, ${p.year}`;
    };

    const fmtDateShort = (adValue) => {
      const ad = toAdStr(adValue);
      if (!ad) return '';
      if (!isBs) return ad;
      return bsParts(ad)?.bs || ad + ' (AD)';
    };

    const fmtDateShortDisp = (adValue) => {
      const ad = toAdStr(adValue);
      if (!ad) return '---';
      if (!isBs) {
        return new Date(ad + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      }
      const p = bsParts(ad);
      if (!p) return ad;
      return `${bsMonthName(p.month)} ${p.day}, ${p.year}`;
    };

    const fmtDateTime = (adValue) => {
      const ad = toAdStr(adValue);
      if (!ad) return '---';
      if (!isBs) {
        const d = new Date(adValue);
        return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
      }
      const p = bsParts(ad);
      if (!p) return ad;
      return `${bsMonthName(p.month)} ${p.day}, ${p.year}, ${fmtTime(adValue)}`;
    };

    const fmtShortDateTime = (adValue) => {
      const ad = toAdStr(adValue);
      if (!ad) return '---';
      if (!isBs) {
        const d = new Date(adValue);
        return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
      }
      const p = bsParts(ad);
      if (!p) return ad;
      return `${bsMonthName(p.month)} ${p.day}, ${fmtTime(adValue)}`;
    };

    const monthLabel = (month) => (isBs ? bsMonthName(month) : ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month - 1] || '');

    const currentYear = () => (isBs ? Number(bsToday().split('-')[0]) : new Date().getFullYear());
    const currentMonth = () => (isBs ? Number(bsToday().split('-')[1]) : new Date().getMonth() + 1);

    const yearOptions = () => Array.from({ length: 5 }, (_, i) => currentYear() - 2 + i);

    return {
      dateSystem,
      organizationDefault,
      preference,
      setDisplayCalendar,
      isBs,
      loaded,
      load,
      fmtDate,
      fmtDateShort,
      fmtDateShortDisp,
      fmtDateTime,
      fmtShortDateTime,
      fmtTime,
      monthLabel,
      currentYear,
      currentMonth,
      yearOptions,
      adToBs,
      bsToAd,
      bsToday,
      bsMonthName,
      bsMonthNames: BS_MONTH_NAMES,
      bsDaysInMonth: (y, m) => daysInBsMonth(y, m),
    };
  }, [dateSystem, organizationDefault, preference, setDisplayCalendar, loaded, load]);

  // Resolve the initial calendar before mounting date-dependent page state.
  if (!loaded) return <LoadingScreen message="Loading calendar preference..." />;

  return <DateSystemContext.Provider value={value}>{children}</DateSystemContext.Provider>;
}

export function useDateSystem() {
  const ctx = useContext(DateSystemContext);
  if (!ctx) throw new Error('useDateSystem must be used within DateSystemProvider');
  return ctx;
}
