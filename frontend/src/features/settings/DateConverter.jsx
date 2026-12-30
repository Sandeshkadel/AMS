import { useState } from 'react';
import Card from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import BsDatePicker from '../../components/ui/BsDatePicker';
import {
  AD_MIN, AD_MAX, convertDate, todayInNepal, toNepaliDigits,
} from '../../utils/dateConverter';

export default function DateConverter() {
  const [entry, setEntry] = useState(() => ({ source: 'AD', value: todayInNepal() }));
  const [feedback, setFeedback] = useState('');
  let result = null;
  let error = '';
  if (entry.value.trim()) {
    try {
      result = convertDate(entry.source, entry.value);
    } catch {
      error = entry.source === 'BS'
        ? 'Enter a valid BS date (YYYY-MM-DD), within the supported calendar.'
        : 'Select a valid AD date within the supported calendar.';
    }
  }

  function update(source, value) {
    setEntry({ source, value });
    setFeedback('');
  }

  async function copy(value, label) {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(label + ' copied: ' + value);
    } catch {
      setFeedback('Clipboard unavailable. Select and copy the displayed date manually.');
    }
  }

  return (
    <Card title="AD / BS date converter" subtitle="Convert in either direction. This utility does not change saved settings or attendance.">
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Input
            label="English date (AD)"
            type="date"
            min={AD_MIN}
            max={AD_MAX}
            value={entry.source === 'AD' ? entry.value : result?.ad || ''}
            error={entry.source === 'AD' ? error : ''}
            onChange={(event) => update('AD', event.target.value)}
          />
          <div className="space-y-2">
            <Input
              label="Nepali date (BS)"
              type="text"
              placeholder="2083-08-08"
              value={entry.source === 'BS' ? entry.value : result?.bs || ''}
              hint="YYYY-MM-DD · accepts 2083 or २०८३ numerals."
              error={entry.source === 'BS' ? error : ''}
              onChange={(event) => update('BS', event.target.value)}
            />
            <BsDatePicker
              className="w-full"
              value={result?.bs || ''}
              onChange={(value) => update('BS', value)}
              placeholder="Choose Nepali date"
              ariaLabel="Choose Nepali date from calendar"
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => update('AD', todayInNepal())}>Today in Nepal</Button>
          <Button variant="ghost" size="sm" onClick={() => update('AD', '')}>Clear</Button>
        </div>
        <div aria-live="polite" aria-atomic="true" className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          {result ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-medium text-slate-500">English (AD)</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{result.ad}</p>
                  <Button variant="ghost" size="sm" onClick={() => copy(result.ad, 'AD date')}>Copy AD</Button>
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">Nepali (BS)</p>
                  <p className="mt-1 text-xl font-semibold text-slate-900" lang="ne">{result.bsLabelNe}</p>
                  <p className="text-sm text-slate-600">{result.bs} · {result.bsMonth}</p>
                  <p className="text-sm text-slate-600" lang="ne">{toNepaliDigits(result.bs)}</p>
                  <div className="flex flex-wrap gap-1">
                    <Button variant="ghost" size="sm" onClick={() => copy(result.bs, 'BS date')}>Copy BS</Button>
                    <Button variant="ghost" size="sm" onClick={() => copy(toNepaliDigits(result.bs), 'Nepali numerals')}>Copy नेपाली</Button>
                  </div>
                </div>
              </div>
              <p className="mt-3 border-t border-slate-200 pt-3 text-sm font-medium text-slate-700">
                {result.weekday} · <span lang="ne">{result.weekdayNe}</span>
              </p>
              {!result.verifiedYear && (
                <p className="mt-2 text-xs leading-5 text-amber-800">
                  This year's calendar data has not been independently verified. Confirm against a published Nepali calendar before payroll use.
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-600">Enter either date to see the equivalent date and weekday.</p>
          )}
        </div>
        <p role="status" className="min-h-5 text-xs text-slate-600">{feedback}</p>
      </div>
    </Card>
  );
}
