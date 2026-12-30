import { useEffect, useState } from 'react';
import api from '../services/api';
import { useDateSystem } from '../context/DateSystemContext';
import PageHeader from '../components/ui/PageHeader';
import StatCard from '../components/ui/StatCard';
import Badge from '../components/ui/Badge';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';

// The system is attendance-driven: leave is never requested or approved. This
// page is a read-only log of the leave the system derives from attendance:
//   - Unpaid leave (absence): working days the employee was away.
//   - Sandwich unpaid: non-working (holiday/weekend) blocks bracketed by away
//     days, converted to unpaid leave by the sandwich policy.
// Historical manual leave rows are kept for continuity and shown as Leave.
export default function Leaves() {
  const [leaves, setLeaves] = useState([]);
  const [loading, setLoading] = useState(true);
  const { fmtDateShortDisp } = useDateSystem();

  async function load() {
    try {
      setLoading(true);
      const res = await api.get('/leaves');
      setLeaves(Array.isArray(res.data?.leaves) ? res.data.leaves : []);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  }

  useEffect(() => { load(); }, []);

  function formatDate(d) {
    if (!d) return '---';
    return fmtDateShortDisp(d);
  }

  function dayCount(l) {
    if (!l.start_date || !l.end_date) return 0;
    const start = new Date(l.start_date);
    const end = new Date(l.end_date);
    return Math.max(0, Math.round((end - start) / 86400000) + 1);
  }

  const totalDays = leaves.reduce((sum, l) => sum + dayCount(l), 0);
  const sandwichDays = leaves.filter(l => l.is_sandwich).reduce((sum, l) => sum + dayCount(l), 0);

  function rowType(l) {
    if (l.is_sandwich) return { label: 'Sandwich Unpaid', badge: 'orange' };
    if (l.auto_generated) return { label: 'Unpaid Leave (Absence)', badge: 'purple' };
    return { label: 'Leave', badge: 'blue' };
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Leave (Auto-Derived)"
        subtitle="Unpaid and sandwich leave generated from attendance. No leave requests are created or approved."
      />

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="Total Leave Days" value={totalDays} accent="blue"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>} />
        <StatCard label="Unpaid Days (Absence)" value={totalDays - sandwichDays} accent="purple"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>} />
        <StatCard label="Sandwich Unpaid Days" value={sandwichDays} accent="orange"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>} />
        <StatCard label="Records" value={leaves.length} accent="gray"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg>} />
      </div>

      <div className="card overflow-hidden">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="th">Employee</th>
                <th className="th">Type</th>
                <th className="th">From</th>
                <th className="th">To</th>
                <th className="th">Days</th>
                <th className="th">Reason</th>
                <th className="th">Source</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="7"><LoadingScreen message="Loading leave log..." /></td></tr>
              ) : leaves.length === 0 ? (
                <tr><td colSpan="7">
                  <EmptyState
                    icon={<svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>}
                    title="No leave days yet"
                    message="Leave is derived automatically from attendance. Absent days and sandwiched holiday/weekend blocks will appear here." />
                </td></tr>
              ) : (
                leaves.map(l => {
                  const type = rowType(l);
                  return (
                    <tr key={l.id} className="tr-hover">
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 text-xs font-bold">{(l.emp_name || '?')[0]}</div>
                          <span className="font-medium text-gray-800 text-sm">{l.emp_name}</span>
                        </div>
                      </td>
                      <td className="td">
                        <span className={`badge-${type.badge} !text-[10px]`}>{type.label}</span>
                      </td>
                      <td className="td text-gray-600 text-xs">{formatDate(l.start_date)}</td>
                      <td className="td text-gray-600 text-xs">{formatDate(l.end_date)}</td>
                      <td className="td"><span className="badge-gray">{dayCount(l)}d</span></td>
                      <td className="td text-gray-500 text-xs max-w-[200px] truncate">{l.reason || '—'}</td>
                      <td className="td">
                        <Badge variant={l.auto_generated ? 'purple' : 'blue'}>{l.auto_generated ? 'Auto' : 'Manual'}</Badge>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
