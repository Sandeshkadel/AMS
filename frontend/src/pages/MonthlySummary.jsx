import { useEffect, useState } from 'react';
import api from '../services/api';
import { downloadExcelResponse, excelExportError } from '../utils/downloadExcel';
import { useDateSystem } from '../context/DateSystemContext';
import { adToBs } from '../utils/bikramSambat';
import { todayLocal } from '../utils/date';
import { attendanceRangeError } from '../utils/recordsPresentation';
import Alert from '../components/ui/Alert';
import { calendarMonthOf, calendarMonthRange, fullMonthContaining } from '../utils/calendarPreference';
import DateRangeSelector from '../components/ui/DateRangeSelector';
import PageHeader from '../components/ui/PageHeader';
import Button from '../components/ui/Button';
import StatCard from '../components/ui/StatCard';
import { Select } from '../components/ui/Input';
import Badge from '../components/ui/Badge';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';
import { useToast } from '../context/ToastContext';

const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];


function reviewDateLabel(date, isBs) {
  if (!isBs) return date;
  try { return adToBs(date); } catch { return `${date} (AD)`; }
}

export default function MonthlySummary() {
  const { isBs, dateSystem, yearOptions, bsMonthNames } = useDateSystem();
  const toast = useToast();
  const [report, setReport] = useState(null);
  const [reportError, setReportError] = useState(null);
  const [departments, setDepartments] = useState([]);
  const [settings, setSettings] = useState(null);

  const [exporting, setExporting] = useState(false);
  const [filterDept, setFilterDept] = useState('');
  // The selected report interval is always AD, independent of the display
  // calendar. Mount only after the provider resolves the initial preference.
  const [range, setRange] = useState(() => fullMonthContaining(todayLocal(), dateSystem));
  const exportDateFrom = range.from;
  const exportDateTo = range.to;
  const rangeError = attendanceRangeError(exportDateFrom, exportDateTo);
  const scope = JSON.stringify([exportDateFrom, exportDateTo, filterDept]);
  const summary = report?.scope === scope && !rangeError ? report.data : null;
  const error = rangeError || (reportError?.scope === scope ? reportError.message : '');
  const loading = !summary && !error;
  let monthAnchor;
  try { monthAnchor = calendarMonthOf(exportDateFrom, dateSystem); }
  catch { monthAnchor = calendarMonthOf(todayLocal(), dateSystem); }
  const { year, month } = monthAnchor;
  const [exportData, setExportData] = useState('both');
  const [showRawLog, setShowRawLog] = useState(false);

  useEffect(() => {
    api.get('/settings').then(res => {
      const value = res.data?.settings;
      setSettings(value && typeof value === 'object' && !Array.isArray(value) ? value : null);
    }).catch(() => {});
  }, []);

  function handleRangeStart(d) {
    setRange(current => ({ from: d, to: d && current.to && d > current.to ? d : current.to }));
  }

  function handleRangeEnd(d) {
    setRange(current => ({ from: d && current.from && d < current.from ? d : current.from, to: d }));
  }

  function selectMonth(y, m) {
    setRange(calendarMonthRange(y, m, dateSystem));
  }


  async function loadDepts() {
    try { const res = await api.get('/departments'); setDepartments(Array.isArray(res.data?.departments) ? res.data.departments : []); }
    catch (err) { console.error(err); }
  }

  useEffect(() => { loadDepts(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setReport(null);
    setReportError(null);
    if (!rangeError) {
      const params = { startDate: exportDateFrom, endDate: exportDateTo };
      if (filterDept) params.department_id = filterDept;
      api.get('/reports/monthly-summary', { params, signal: controller.signal })
        .then(res => {
          if (!active) return;
          const value = res.data && typeof res.data === 'object' ? res.data : {};
          const coverage = value.coverage && typeof value.coverage === 'object' ? value.coverage : {};
          setReport({
            scope,
            data: {
              ...value,
              summary: Array.isArray(value.summary) ? value.summary : [],
              coverage: { ...coverage, days: Array.isArray(coverage.days) ? coverage.days : [] },
              review_details: Array.isArray(value.review_details) ? value.review_details : [],
              raw_punch_log: Array.isArray(value.raw_punch_log) ? value.raw_punch_log : [],
            },
          });
        })
        .catch(err => { if (active) setReportError({ scope, message: err.response?.data?.error || 'Unable to load the selected report. Change the range or reload and retry.' }); });
    }
    return () => { active = false; controller.abort(); };
  }, [exportDateFrom, exportDateTo, filterDept, scope, rangeError]);

  async function handleExport() {
    if (!summary || error || loading) return;
    setExporting(true);
    try {
      const params = { year, month, format: 'xlsx', data: exportData };
      if (exportDateFrom) params.startDate = exportDateFrom;
      if (exportDateTo) params.endDate = exportDateTo;
      if (filterDept) params.department_id = filterDept;
      const response = await api.get('/reports/export-monthly', { params, responseType: 'blob' });
      const filename = exportDateFrom && exportDateTo
        ? `attendance_${exportDateFrom}_to_${exportDateTo}.xlsx`
        : `monthly_summary_${year}_${month}.xlsx`;
      await downloadExcelResponse(response, filename);
      toast.success('Excel monthly summary downloaded.');
    } catch (error) {
      console.error('Monthly Excel export failed', error);
      toast.error(await excelExportError(error, 'Monthly summary Excel export failed.'));
    } finally { setExporting(false); }
  }

  const monthList = isBs ? bsMonthNames : monthNames;
  const subtitleRange = isBs
    ? `${reviewDateLabel(exportDateFrom, true)} to ${reviewDateLabel(exportDateTo, true)}`
    : `${exportDateFrom} to ${exportDateTo}`;

  function rateBadge(rate) {
    if (settings && rate >= parseFloat(settings.attendance_rate_excellent || 90)) return 'green';
    if (settings && rate >= parseFloat(settings.attendance_rate_good || 75)) return 'yellow';
    return 'red';
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Monthly Summary"
        subtitle={`${subtitleRange} attendance overview`}
        actions={
          <>
            <DateRangeSelector
              startDate={exportDateFrom}
              endDate={exportDateTo}
              onStartChange={handleRangeStart}
              onEndChange={handleRangeEnd}
            />
            <label className="flex items-center gap-1.5 bg-white border border-gray-200 rounded-lg p-1.5">
              <span className="text-[10px] font-medium text-gray-400 uppercase pl-1">Data</span>
              <select value={exportData} onChange={(e) => setExportData(e.target.value)}
                className="text-xs border border-gray-200 rounded-md px-2 py-1.5 bg-white text-gray-700 focus:outline-none focus:ring-1 focus:ring-blue-500">
                <option value="both">Organized + Raw</option>
                <option value="organized">Organized</option>
                <option value="raw">Raw</option>
              </select>
            </label>
            <Button variant="success" onClick={handleExport} loading={exporting} disabled={!summary || !!error || loading}>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
              Export Excel
            </Button>

          </>
        }
      />

      <div className="card p-4 flex flex-wrap gap-4 items-end">
        <div className="w-36">
          <Select label={`Year (${dateSystem})`} value={year} onChange={e => selectMonth(Number(e.target.value), month)}>
            {[...new Set([...yearOptions(), year])].sort((a,b) => a-b).map(y => <option key={y} value={y}>{y}</option>)}
          </Select>
        </div>
        <div className="w-44">
          <Select label="Month of From date" value={month} onChange={e => selectMonth(year, Number(e.target.value))}>
            {monthList.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
          </Select>
        </div>
        <Button variant="secondary" size="sm" onClick={() => selectMonth(year, month)}>Full month</Button>
        <p className="max-w-64 text-xs text-slate-500">AD/BS changes the display, not the selected period. Choose a month to replace the range.</p>
        <div className="w-48">
          <Select label="Department" value={filterDept} onChange={(e) => setFilterDept(e.target.value)}>
            <option value="">All</option>
            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </div>
      </div>

      {error && <Alert variant="danger" title="Report unavailable">{error} No previous report is shown for this selection.</Alert>}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <StatCard label="Working Days" value={summary.total_working_days} accent="blue"
            icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>} />
          <StatCard label="Elapsed Days" value={summary.days_in_month} accent="gray" sub={summary.coverage ? `${summary.coverage.requested_days} selected days` : "Through report date"}
            icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>} />
          <StatCard label="Holidays" value={summary.holiday_count} accent="purple"
            icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>} />
          <StatCard label="Employees" value={summary.summary.length} accent="green"
            icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" /></svg>} />
        </div>
      )}

      {summary?.coverage && (
        <div className="card !p-4 text-sm text-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-900">Attendance coverage</h2>
            <span className="text-xs text-slate-500">{summary.coverage.through ? `Through ${reviewDateLabel(summary.coverage.through, isBs)}` : 'No elapsed dates'}</span>
          </div>
          <p className="mt-2">{summary.coverage.requested_days} selected days · {summary.total_working_days} elapsed working · {summary.holiday_count} holidays · {summary.coverage.weekend_only_days} other weekend days · {summary.coverage.future_days} future days</p>
          <p className="mt-1 text-slate-600"><strong>{summary.coverage.missing_regular_employee_days}</strong> past working employee-days without regular punches or a saved correction / approved manual leave. This is an evidence count, not an additional absence or deduction.</p>
          <details className="mt-3 border-t border-slate-100 pt-2">
            <summary className="cursor-pointer font-medium">Show daily coverage</summary>
            <p className="my-2 text-xs text-slate-500">Current active employees, from hire date. Holidays that overlap weekends are counted once. Overtime-only records do not count as regular punches. Today's evidence is still open.</p>
            <div className="max-h-80 overflow-auto">
              <table className="table">
                <thead><tr><th className="th">Date</th><th className="th">Day type</th><th className="th">Eligible</th><th className="th">Regular punches</th><th className="th">No regular / explained</th><th className="th">No regular / unexplained</th><th className="th">Unavailable</th></tr></thead>
                <tbody>{summary.coverage.days.map(day => (
                  <tr key={day.date}>
                    <td className="td whitespace-nowrap">{reviewDateLabel(day.date, isBs)}</td>
                    <td className="td capitalize">{day.kind}{day.is_today ? ' · Today' : ''}</td>
                    <td className="td">{day.eligible_employees}</td>
                    <td className="td">{day.with_regular_punches}</td>
                    <td className="td">{day.without_regular_explained}</td>
                    <td className={`td ${day.kind === 'working' && !day.is_today && day.without_regular_unexplained ? 'text-amber-700 font-medium' : ''}`}>{day.without_regular_unexplained}</td>
                    <td className="td">{day.unavailable}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        </div>
      )}

      {!loading && summary?.review_details?.length > 0 && (
        <div className="card !p-4 border-amber-200 bg-amber-50 text-sm text-amber-900">
          <p className="font-semibold">{summary.review_details.length} employee-days need evidence or classification review before payroll.</p>
          <p className="mt-1">These are review flags, not extra absences or deductions. Reconcile the original punches and approved corrections in Records.</p>
          <details className="mt-2">
            <summary className="cursor-pointer font-medium underline">Show review dates and reasons</summary>
            <ul className="mt-2 max-h-64 overflow-y-auto space-y-2">
              {summary.review_details.slice(0, 50).map(entry => (
                <li key={entry.employee_id + '|' + entry.date}>
                  <strong>{reviewDateLabel(entry.date, isBs)} · {entry.emp_code} · {entry.emp_name}</strong>
                  <p>{Array.isArray(entry.reasons) ? entry.reasons.join(' ') : String(entry.reasons || 'No reason supplied.')}</p>
                </li>
              ))}
            </ul>
            {summary.review_details.length > 50 && <p className="mt-2">Showing the first 50 review days. The organized Excel export includes all review reasons.</p>}
          </details>
        </div>
      )}

      {summary && summary.sandwich?.enabled && (
        <div className="card !p-4 flex items-center gap-3 bg-amber-50 border-amber-200">
          <svg className="w-5 h-5 text-amber-600 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>
          <p className="text-sm text-amber-800">
            Sandwich policy active — a holiday/weekend block becomes <strong>Sandwich Unpaid</strong> when the
            employee has no attendance (or is corrected as away) on the working days before and after it.
            Uncorrected absences are reported as <strong>Unpaid Leave (Absence)</strong> and both count toward
            <strong> Total Absent</strong>.
            {summary.sandwich.max_block_days > 0 ? (
              <> Blocks longer than <strong>{summary.sandwich.max_block_days} days</strong> are protected and stay paid.</>
            ) : (
              <> Applies to holiday blocks of <strong>any length</strong>, including long festivals.</>
            )}
          </p>
        </div>
      )}

      {summary && summary.raw_punch_log && (() => {
        const n = summary.raw_punch_log.filter(p => p.fixed).length;
        if (!n) return null;
        return (
          <div className="card !p-3 flex items-center gap-3 border-amber-200 bg-amber-50">
            <svg className="w-5 h-5 text-amber-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            <p className="text-amber-700 text-sm flex-1">
              {n} punch event{n === 1 ? '' : 's'} flagged for review or overtime exclusion. No Check In/Out types were automatically changed. Open the <button onClick={() => setShowRawLog(true)} className="underline font-semibold">Raw Punch Log</button> tab to see each original entry and why it was flagged.
            </p>
          </div>
        );
      })()}

      <div className="card p-3 flex flex-wrap items-center gap-3">
        <div className="flex bg-gray-100 rounded-lg p-0.5">
          <button onClick={() => setShowRawLog(false)} className={`${!showRawLog ? 'tab tab-active' : 'tab'}`}>Monthly Summary</button>
          <button onClick={() => setShowRawLog(true)} className={`${showRawLog ? 'tab tab-active' : 'tab'}`}>Raw Punch Log</button>
        </div>
        <p className="text-[11px] text-gray-400 leading-snug max-w-md">
          {showRawLog
            ? 'Raw view — original recorded punch types; uncertain sequences are marked Review and overtime exclusions are shown.'
            : 'Organized view — reports use original Check In/Out types. Unmatched or repeated punches require operator review; no checkout is invented.'}
        </p>
      </div>

      {error ? null : showRawLog ? (
        <div className="card overflow-hidden">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="th">Date</th>
                  <th className="th">ID</th>
                  <th className="th">Name</th>
                  <th className="th">Department</th>
                  <th className="th">Punch Time</th>
                  <th className="th">Type</th>
                  <th className="th">Review / Exclusion</th>
                  <th className="th">Source</th>
                  <th className="th">Device IP</th>
                  <th className="th">Notes</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan="10"><LoadingScreen message="Loading punch log..." /></td></tr>
                ) : !summary || summary.raw_punch_log.length === 0 ? (
                  <tr><td colSpan="10">
                    <EmptyState title="No raw punches" message="No device punches were recorded in this period" />
                  </td></tr>
                ) : summary.raw_punch_log.map((p, i) => (
                  <tr key={i} className={`tr-hover ${p.fixed ? '!bg-amber-50' : ''}`}>
                    <td className="td text-gray-500 text-xs font-mono">{reviewDateLabel(p.date, isBs)}</td>
                    <td className="td text-gray-500 font-mono text-xs">{p.emp_code}</td>
                    <td className="td">
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 text-xs font-bold">
                          {(p.emp_name || '?')[0]}
                        </div>
                        <span className="font-medium text-gray-800">{p.emp_name}</span>
                      </div>
                    </td>
                    <td className="td text-gray-600 text-xs">{p.department_name || '—'}</td>
                    <td className="td font-mono text-xs text-gray-600">{new Date(p.punch_time).toLocaleString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}</td>
                    <td className="td">
                      <span className={`badge !text-[10px] ${
                        p.check_type === 'check_in'
                          ? (p.is_overtime ? 'badge-orange' : 'badge-green')
                          : (p.is_overtime ? 'badge-orange' : 'badge-blue')
                      }`}>
                        {p.check_type === 'check_in' ? (p.is_overtime ? 'OT In' : 'Check In') : (p.is_overtime ? 'OT Out' : 'Check Out')}
                      </span>
                    </td>
                    <td className="td">
                      {p.fixed === 'excluded' ? (
                        <span title={p.fixed_reason || ''} className="badge-red !text-[10px] cursor-help">Excluded (not OT)</span>
                      ) : p.fixed ? (
                        <span title={p.fixed_reason || ''} className="badge-yellow !text-[10px] cursor-help">
                          {p.fixed === 'review' ? 'Review punch type' : 'Check event'}
                        </span>
                      ) : (
                        <span className="text-gray-300 text-xs">—</span>
                      )}
                    </td>
                    <td className="td text-xs font-medium text-purple-600">{p.source}</td>
                    <td className="td text-gray-400 text-xs font-mono">{p.device_ip || '—'}</td>
                    <td className="td text-gray-400 text-xs">{p.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="card overflow-hidden">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="th">ID</th>
                <th className="th">Name</th>
                <th className="th">Department</th>
                <th className="th text-center">Present</th>
                <th className="th text-center">Late</th>
                <th className="th text-center">Unpaid (Absence)</th>
                <th className="th text-center">Sandwich</th>
                <th className="th text-center">Total Absent</th>
                <th className="th text-center">Late Hrs</th>
                <th className="th text-center">Owed Hrs</th>
                <th className="th text-center">Regular Hrs</th>
                <th className="th text-center">OT Hrs</th>
                <th className="th text-center">Total Hrs</th>
                <th className="th text-center">Rate</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="14"><LoadingScreen message="Loading monthly summary..." /></td></tr>
              ) : !summary || summary.summary.length === 0 ? (
                <tr><td colSpan="14">
                  <EmptyState title="No data for this period" message="Try a different month or department filter" />
                </td></tr>
              ) : summary.summary.map(row => (
                <tr key={row.employee_id} className="tr-hover">
                  <td className="td text-gray-500 font-mono text-xs">{row.emp_code}</td>
                  <td className="td">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 text-xs font-bold">
                        {(row.emp_name || '?')[0]}
                      </div>
                      <div>
                        <span className="font-medium text-gray-800">{row.emp_name}</span>
                        {row.review_days > 0 && <p className="text-xs text-amber-700">{row.review_days} review day{row.review_days === 1 ? '' : 's'}</p>}
                      </div>
                    </div>
                  </td>
                  <td className="td text-gray-600 text-xs">{row.department_name || '—'}</td>
                  <td className="td text-center"><span className="badge-green">{row.days_present}</span></td>
                  <td className="td text-center"><span className="badge-yellow">{row.late_count}</span></td>
                  <td className="td text-center">{row.unpaid_leave_days > 0 ? <span className="badge-red">{row.unpaid_leave_days}</span> : <span className="text-gray-300 text-sm">0</span>}</td>
                  <td className="td text-center">{row.sandwich_unpaid_days > 0 ? <span className="badge-orange">{row.sandwich_unpaid_days}</span> : <span className="text-gray-300 text-sm">0</span>}</td>
                  <td className="td text-center"><span className="badge-red font-semibold">{row.total_absent_days}</span></td>
                  <td className="td text-center text-xs font-mono">{row.late_hours > 0 ? <span className="text-amber-600">{row.late_hours.toFixed(2)}h</span> : <span className="text-gray-300">0.00h</span>}</td>
                  <td className="td text-center text-xs font-mono">{row.owed_hours > 0 ? <span className="badge-red font-semibold">{row.owed_hours.toFixed(2)}h</span> : <span className="text-gray-300 text-sm">0.00h</span>}</td>
                  <td className="td text-center text-xs font-mono text-gray-700">{row.regular_hours != null ? row.regular_hours.toFixed(2) + 'h' : '—'}</td>
                  <td className="td text-center text-xs font-mono font-semibold">{row.ot_hours > 0 ? <span className="text-orange-600">{row.ot_hours.toFixed(2)}h</span> : <span className="text-gray-300">0.00h</span>}</td>
                  <td className="td text-center text-xs font-mono font-semibold text-gray-800">{row.total_hours != null ? row.total_hours.toFixed(2) + 'h' : '—'}</td>
                  <td className="td text-center"><Badge variant={rateBadge(row.attendance_rate)}>{row.attendance_rate}%</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}
    </div>
  );
}
