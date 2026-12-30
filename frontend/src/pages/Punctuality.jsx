import { useEffect, useState } from 'react';
import api from '../services/api';
import { useDateSystem } from '../context/DateSystemContext';
import { todayLocal } from '../utils/date';
import { adToBs, bsToAd, bsToday, daysInBsMonth } from '../utils/bikramSambat';
import { PUNCTUALITY_META, PUNCTUALITY_ORDER, fmtPunctDiff, punctualityTier } from '../utils/punctuality';
import BsDatePicker from '../components/ui/BsDatePicker';
import PageHeader from '../components/ui/PageHeader';
import StatCard from '../components/ui/StatCard';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';

const pad = (n) => String(n).padStart(2, '0');

function addDays(adDate, delta) {
  if (!adDate) return null;
  const [y, m, d] = adDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function rankBadge(idx) {
  if (idx === 0) return 'bg-gradient-to-br from-yellow-300 to-yellow-500 text-white';
  if (idx === 1) return 'bg-gradient-to-br from-slate-200 to-slate-400 text-white';
  if (idx === 2) return 'bg-gradient-to-br from-amber-500 to-orange-600 text-white';
  return 'bg-gray-100 text-gray-500';
}

// Monday..Sunday of the current week (AD), matching the export selector.
function thisWeekRange() {
  const today = new Date();
  const dayOfWeek = today.getDay();
  const mon = new Date(today);
  mon.setDate(today.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  return {
    from: `${mon.getFullYear()}-${pad(mon.getMonth() + 1)}-${pad(mon.getDate())}`,
    to: `${sun.getFullYear()}-${pad(sun.getMonth() + 1)}-${pad(sun.getDate())}`,
  };
}

function thisMonthRange(isBs) {
  if (isBs) {
    const parts = bsToday().split('-').map(Number);
    return {
      from: bsToAd(`${parts[0]}-${pad(parts[1])}-01`),
      to: bsToAd(`${parts[0]}-${pad(parts[1])}-${pad(daysInBsMonth(parts[0], parts[1]))}`),
    };
  }
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth() + 1;
  const last = new Date(y, m, 0).getDate();
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}` };
}

// Most frequent punctuality profile for an aggregated (range) row.
function dominantKey(row) {
  let best = null;
  let bestN = 0;
  for (const k of PUNCTUALITY_ORDER) {
    const n = row.counts?.[k] || 0;
    if (n > bestN) { bestN = n; best = k; }
  }
  return best || 'on_time';
}

export default function Punctuality() {
  const { isBs, fmtDate } = useDateSystem();
  const [period, setPeriod] = useState('day');
  const [date, setDate] = useState(todayLocal());
  const [range, setRange] = useState(() => thisWeekRange());
  const [departments, setDepartments] = useState([]);
  const [filterDept, setFilterDept] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('all');

  useEffect(() => {
    api.get('/departments').then(res => setDepartments(Array.isArray(res.data?.departments) ? res.data.departments : [])).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const params = {};
    if (filterDept) params.department_id = filterDept;

    if (period === 'day') {
      params.date = date;
      api.get('/attendance/summary', { params })
        .then(res => {
          if (!active) return;
          const summary = Array.isArray(res.data?.summary) ? res.data.summary : [];
          setRows(summary.filter(e => e?.punctuality).map(e => {
            const p = e.punctuality;
            const ci = p.check_in;
            const co = p.check_out;
            return {
              employee_id: e.employee_id,
              emp_code: e.emp_code,
              emp_name: e.emp_name,
              department_name: e.department_name,
              days_tracked: 1,
              counts: { [p.key]: 1 },
              total_early_minutes: ci && ci.diff_minutes > 0 ? ci.diff_minutes : 0,
              total_late_minutes: ci && ci.diff_minutes < 0 ? Math.abs(ci.diff_minutes) : 0,
              total_working_hours: e.working_hours ?? 0,
              avg_check_in_diff: ci ? ci.diff_minutes : null,
              avg_check_out_diff: co ? co.diff_minutes : null,
              shiftRef: `${p.shift_start} - ${p.shift_end} \u00B7 ${p.late_threshold_minutes}m tolerance`,
            };
          }));
        })
        .catch(() => { if (active) setRows([]); })
        .finally(() => { if (active) setLoading(false); });
    } else {
      params.from = range.from;
      params.to = range.to;
      api.get('/attendance/punctuality-summary', { params })
        .then(res => { if (active) setRows(Array.isArray(res.data?.employees) ? res.data.employees : []); })
        .catch(() => { if (active) setRows([]); })
        .finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, [period, date, range, filterDept]);

  function changePeriod(next) {
    setFilter('all');
    setPeriod(next);
    if (next === 'week') setRange(thisWeekRange());
    else if (next === 'month') setRange(thisMonthRange(isBs));
  }

  const totals = {};
  for (const r of rows) {
    for (const k of PUNCTUALITY_ORDER) {
      totals[k] = (totals[k] || 0) + (r.counts?.[k] || 0);
    }
  }

  const withKey = rows.map(r => ({ ...r, key: dominantKey(r) }));

  const earlyBirds = withKey
    .filter(r => r.total_early_minutes > 0)
    .sort((a, b) => b.total_early_minutes - a.total_early_minutes)
    .slice(0, 5);

  const turtles = withKey
    .filter(r => (r.counts.turtle || 0) + (r.counts.extended_day || 0) > 0)
    .sort((a, b) =>
      ((b.counts.turtle || 0) + (b.counts.extended_day || 0)) - ((a.counts.turtle || 0) + (a.counts.extended_day || 0))
      || (b.total_working_hours - a.total_working_hours))
    .slice(0, 5);

  const ranked = withKey.slice().sort((a, b) => {
    const t = punctualityTier(a.key) - punctualityTier(b.key);
    if (t !== 0) return t;
    return (b.avg_check_in_diff ?? -9999) - (a.avg_check_in_diff ?? -9999);
  });

  const filterChips = ['all', ...PUNCTUALITY_ORDER.filter(k => totals[k] > 0)];
  const visible = filter === 'all' ? ranked : ranked.filter(r => r.key === filter);

  const shiftRef = rows[0]?.shiftRef || null;

  const subtitle = period === 'day'
    ? `${fmtDate(date)} · daily early bird and turtle ranking`
    : `${fmtDate(range.from)} to ${fmtDate(range.to)} · ${period === 'week' ? 'weekly' : 'monthly'} punctuality ranking`;

  function LeaderCard({ title, accent, rows: cardRows, emptyMsg, detail }) {
    return (
      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-800">{title}</h3>
          {accent && <span className={`w-2 h-2 rounded-full ${accent}`} />}
        </div>
        <div className="divide-y divide-gray-50">
          {cardRows.length === 0 ? (
            <p className="px-4 py-8 text-xs text-gray-400 text-center">{emptyMsg}</p>
          ) : cardRows.map((emp, i) => (
            <div key={emp.employee_id} className="flex items-center gap-3 px-4 py-2.5">
              <span className={`shrink-0 w-6 h-6 rounded-full text-[11px] font-bold flex items-center justify-center ${rankBadge(i)}`}>{i + 1}</span>
              <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 text-xs font-bold shrink-0">
                {(emp.emp_name || '?')[0]}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-800 truncate">{emp.emp_name}</p>
                <p className="text-[11px] text-gray-400 font-mono">{emp.emp_code} {'\u00B7'} {emp.department_name || '---'}</p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-xs font-mono font-semibold text-gray-800">{detail(emp)}</p>
                <p className="text-[10px] text-gray-400">
                  {period === 'day' ? fmtPunctDiff(emp.avg_check_in_diff) : `${emp.days_tracked} day${emp.days_tracked === 1 ? '' : 's'} tracked`}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Punctuality Leaderboard"
        subtitle={subtitle}
      />

      <div className="card p-4 flex flex-wrap items-end gap-4">
        <div className="flex bg-gray-100 rounded-lg p-0.5">
          <button type="button" onClick={() => changePeriod('day')} className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${period === 'day' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'}`}>Today</button>
          <button type="button" onClick={() => changePeriod('week')} className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${period === 'week' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'}`}>This Week</button>
          <button type="button" onClick={() => changePeriod('month')} className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${period === 'month' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'}`}>This Month</button>
        </div>

        {period === 'day' && (
          <>
            <div>
              <label className="label">Date</label>
              <div className="flex items-center rounded-lg border border-gray-200 bg-white overflow-hidden">
                <button type="button" onClick={() => setDate(addDays(date, -1))} title="Previous day" aria-label="Previous day" className="px-2.5 py-1.5 text-gray-500 hover:bg-gray-100 transition-colors">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                </button>
                {isBs ? (
                  <BsDatePicker value={date ? adToBs(date) : ''} onChange={(bs) => setDate(bsToAd(bs))} className="w-32" />
                ) : (
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-32 px-2 py-1.5 text-xs focus:outline-none" />
                )}
                <button type="button" onClick={() => setDate(addDays(date, 1))} title="Next day" aria-label="Next day" className="px-2.5 py-1.5 text-gray-500 hover:bg-gray-100 border-l border-gray-200 transition-colors">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                </button>
              </div>
            </div>
            <button type="button" onClick={() => setDate(todayLocal())} className="px-3 py-2 text-xs font-medium text-gray-600 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg transition-colors">
              Today
            </button>
          </>
        )}

        <div className="w-48">
          <label className="label">Department</label>
          <select value={filterDept} onChange={(e) => setFilterDept(e.target.value)} className="select">
            <option value="">All departments</option>
            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        {shiftRef && <p className="ml-auto text-[11px] font-mono text-gray-400 pb-2">{shiftRef}</p>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label={period === 'day' ? 'Early Birds' : 'Early Bird Days'} value={totals.early_bird || 0} accent="green" sub="Arrived early, left on time" />
        <StatCard label={period === 'day' ? 'On Time' : 'On Time Days'} value={totals.on_time || 0} accent="blue" sub="Arrived and left on time" />
        <StatCard label="Long Days" value={(totals.turtle || 0) + (totals.extended_day || 0)} accent="indigo" sub={period === 'day' ? 'Turtles & extended days' : 'Turtle / extended-day totals'} />
        <StatCard label="Needs Attention" value={(totals.late || 0) + (totals.late_early_leave || 0)} accent="red" sub={period === 'day' ? 'Late arrivals' : 'Late days'} />
      </div>

      {loading ? (
        <LoadingScreen message="Loading leaderboard..." />
      ) : rows.length === 0 ? (
        <EmptyState title="No punctuality data" message="No punches recorded for this period" />
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <LeaderCard
              title="Earliest Arrivals"
              accent="bg-emerald-500"
              rows={earlyBirds}
              emptyMsg="Nobody arrived early in this period"
              detail={(emp) => `${emp.total_early_minutes}m early in total`}
            />
            <LeaderCard
              title="Turtles & Extended Days"
              accent="bg-sky-500"
              rows={turtles}
              emptyMsg="No long-day employees in this period"
              detail={(emp) => `${(emp.counts.turtle || 0) + (emp.counts.extended_day || 0)} long day${(emp.counts.turtle || 0) + (emp.counts.extended_day || 0) === 1 ? '' : 's'} · ${emp.total_working_hours.toFixed(1)}h`}
            />
          </div>

          <div className="card overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-gray-800 mr-2">Full Ranking</h3>
              <div className="flex flex-wrap gap-1.5">
                {filterChips.map((k) => {
                  const active = filter === k;
                  const meta = k === 'all' ? null : PUNCTUALITY_META[k];
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setFilter(k)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                        active
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                      }`}
                    >
                      {k === 'all' ? `All (${rows.length})` : `${meta.label} (${totals[k]})`}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th className="th">#</th>
                    <th className="th">Employee</th>
                    <th className="th">Department</th>
                    <th className="th">Punctuality</th>
                    <th className="th text-center">{period === 'day' ? 'Check-in' : 'Avg Check-in'}</th>
                    <th className="th text-center">{period === 'day' ? 'Check-out' : 'Avg Check-out'}</th>
                    <th className="th text-center">Hours</th>
                    <th className="th text-center">Days</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.length === 0 ? (
                    <tr><td colSpan="8"><EmptyState title="No employees" message="No employees match this filter" /></td></tr>
                  ) : visible.map((emp, i) => {
                    const meta = PUNCTUALITY_META[emp.key] || PUNCTUALITY_META.on_time;
                    return (
                      <tr key={emp.employee_id} className="tr-hover">
                        <td className="td">
                          <span className={`shrink-0 w-6 h-6 rounded-full text-[11px] font-bold flex items-center justify-center ${rankBadge(i)}`}>{i + 1}</span>
                        </td>
                        <td className="td">
                          <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 text-xs font-bold">
                              {(emp.emp_name || '?')[0]}
                            </div>
                            <div className="min-w-0">
                              <p className="font-medium text-gray-800 truncate">{emp.emp_name}</p>
                              <p className="text-[11px] text-gray-400 font-mono">{emp.emp_code}</p>
                            </div>
                          </div>
                        </td>
                        <td className="td text-gray-600 text-xs">{emp.department_name || '—'}</td>
                        <td className="td">
                          <span className={`badge !text-[10px] ${meta.badge}`} title={meta.desc}>
                            {meta.label}{emp.days_tracked > 1 ? ` (${emp.counts[emp.key] || 0})` : ''}
                          </span>
                        </td>
                        <td className="td text-center text-xs font-mono">
                          {emp.avg_check_in_diff != null ? (
                            <span className="text-gray-700">{fmtPunctDiff(emp.avg_check_in_diff)}</span>
                          ) : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="td text-center text-xs font-mono">
                          {emp.avg_check_out_diff != null ? (
                            <span className="text-gray-700">{fmtPunctDiff(emp.avg_check_out_diff)}</span>
                          ) : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="td text-center text-xs font-mono font-semibold text-gray-800">
                          {emp.total_working_hours != null ? `${emp.total_working_hours.toFixed(1)}h` : '—'}
                        </td>
                        <td className="td text-center text-xs font-mono text-gray-500">{emp.days_tracked}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
