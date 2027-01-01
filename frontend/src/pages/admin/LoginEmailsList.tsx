import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, Mail, Search, XCircle } from 'lucide-react';
import { api } from '../../services/api';
import { Card, EmptyRow, Spinner, inputClass, secondaryBtn } from './tracking/shared';

// Student Login → "Login emails": every login email (ID + password) sent to a student, or tried and failed.

interface Row {
  _id: string;
  studentCode: string;
  studentName: string;
  to: string;
  status: 'SENT' | 'FAILED';
  error: string;
  via: string;
  sentByName: string;
  backfilled: boolean;
  createdAt: string;
}
interface Summary {
  sent: number;
  failed: number;
  students: number;
  sentToday: number;
}

const VIA: Record<string, string> = {
  STUDENT_LOGINS_PAGE: 'This page (Send email)',
  SCHOLAR_ASSISTANT: 'Scholar Assistant',
  ID_CARD_FORM: 'ID card form (admin verified)',
  ID_CARD_AUTO: 'ID card form (automatic)',
  BULK_NEW_SCLR: 'New SCLR numbers (bulk)',
  ESSL_MACHINE_SAME_NAME: 'Linked to eSSL card (bulk)',
  MANUAL: 'Sent by hand',
};
const fmt = (d: string) =>
  new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export const LoginEmailsList: React.FC = () => {
  const [days, setDays] = useState('all');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ summary: Summary; rows: Row[] } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      setError('');
      api
        .get(`/admin/student-logins/email-log?days=${days}&status=${status}&q=${encodeURIComponent(q.trim())}`)
        .then((r: any) => setData(r.data))
        .catch((e: any) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [days, status, q]);

  const download = () => {
    if (!data) return;
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      ['Date', 'Student', 'Login ID', 'Email', 'Result', 'How', 'Sent by', 'Reason'].map(esc).join(','),
      ...data.rows.map((r) => [fmt(r.createdAt), r.studentName, r.studentCode, r.to, r.status === 'SENT' ? 'Sent' : 'Failed', VIA[r.via] || r.via, r.sentByName, r.error].map(esc).join(',')),
    ];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `login-emails-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  const s = data?.summary;
  const tiles = [
    { label: 'Login emails sent', value: s?.sent, tone: 'text-emerald-700 dark:text-emerald-300' },
    { label: 'Students who got one', value: s?.students, tone: 'text-brand-700 dark:text-brand-300' },
    { label: 'Failed', value: s?.failed, tone: 'text-rose-600 dark:text-rose-300' },
    { label: 'Sent today', value: s?.sentToday, tone: 'text-slate-800 dark:text-slate-100' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.label} className="p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t.label}</p>
            <p className={`mt-1 text-2xl font-black ${t.tone}`}>{t.value ?? '…'}</p>
          </Card>
        ))}
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative block min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className={`${inputClass} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, SCLR or email…" />
          </label>
          <select className={`${inputClass} w-auto`} value={days} onChange={(e) => setDays(e.target.value)} aria-label="When">
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="all">All time</option>
          </select>
          <select className={`${inputClass} w-auto`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Result">
            <option value="">Sent and failed</option>
            <option value="SENT">Only sent</option>
            <option value="FAILED">Only failed</option>
          </select>
          <button type="button" className={secondaryBtn} onClick={download} disabled={!data?.rows.length}>
            <Download className="h-4 w-4" /> Download
          </button>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {error ? (
          <p className="p-5 text-sm font-semibold text-rose-600">{error}</p>
        ) : !data ? (
          <div className="p-8">
            <Spinner />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-800/60">
                <tr>
                  {['When', 'Student', 'Login ID', 'Sent to', 'Result', 'How', 'Sent by'].map((h) => (
                    <th key={h} className="px-3 py-3 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.rows.length === 0 ? (
                  <EmptyRow colSpan={7} text="No login emails here yet." />
                ) : (
                  data.rows.map((r) => (
                    <tr key={r._id} className={r.status === 'FAILED' ? 'bg-rose-50/60 dark:bg-rose-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600 dark:text-slate-300">{fmt(r.createdAt)}</td>
                      <td className="px-3 py-2.5 font-semibold text-slate-800 dark:text-slate-100">{r.studentName || '—'}</td>
                      <td className="px-3 py-2.5 font-mono font-bold text-brand-700 dark:text-brand-300">{r.studentCode}</td>
                      <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">
                        <Mail className="mr-1 inline h-3 w-3 text-slate-400" />
                        {r.to || '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        {r.status === 'SENT' ? (
                          <span className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Sent
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-bold text-rose-600" title={r.error}>
                            <XCircle className="h-3.5 w-3.5" /> Failed
                            <span className="font-normal text-rose-500">{r.error ? `: ${r.error.slice(0, 60)}` : ''}</span>
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">
                        {VIA[r.via] || r.via || '—'}
                        {r.backfilled && <span className="ml-1 text-[10px] text-slate-400">(from history)</span>}
                      </td>
                      <td className="px-3 py-2.5 text-slate-500">{r.sentByName || 'System'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            {data.rows.length >= 1000 && <p className="p-3 text-[11px] text-slate-400">Showing the newest 1000. Use the search or the date to see older ones.</p>}
          </div>
        )}
      </Card>
    </div>
  );
};
