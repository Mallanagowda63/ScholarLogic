import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, X, Users, Layers, BookOpen, UserCog, HelpCircle, Loader2 } from 'lucide-react';
import { api, assetUrl } from '../services/api';

/** One student as the Helper shows it everywhere: photo, SCLR code, name, course, batch, status, login */
export interface HelperStudent {
  _id: string;
  code: string;
  studentId: string;
  fullName: string;
  phone: string;
  email: string;
  course: string;
  status: string;
  mode: string;
  batches: { code: string; timing: string }[];
  photoUrl: string;
  login: { key: string; text: string };
  matchedBy?: string[];
}

export interface HelperSearchResult {
  q: string;
  how: string;
  students: HelperStudent[];
  totalStudents: number;
  batches: { _id: string; batchCode: string; subject: string; trainer: string; timing: string; mode: string; status: string }[];
  courses: { _id: string; name: string; code: string; subjects: number; isActive: boolean }[];
  staff: { _id: string; fullName: string; email: string; role: string; isActive: boolean }[];
  help: { id: string; title: string; steps: string[]; path: string; button: string }[];
}

export const STATUS_TEXT: Record<string, { text: string; cls: string }> = {
  ACTIVE: { text: 'Active', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
  REJOINED: { text: 'Rejoined', cls: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300' },
  ON_HOLD: { text: 'On hold', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  DROPPED: { text: 'Dropped', cls: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300' },
};

const LOGIN_CLS: Record<string, string> = {
  USED: 'text-emerald-700 dark:text-emerald-400',
  SENT: 'text-amber-700 dark:text-amber-400',
  NEVER: 'text-slate-500',
  OFF: 'text-red-700 dark:text-red-400',
  NO_LOGIN: 'text-red-700 dark:text-red-400',
};

export const CodeBadge: React.FC<{ code: string; big?: boolean }> = ({ code, big }) => (
  <span className={`inline-block rounded-lg bg-slate-900 font-mono font-bold text-white dark:bg-slate-700 ${big ? 'px-3 py-1 text-lg' : 'px-2 py-0.5 text-sm'}`}>{code || 'No code'}</span>
);

export const StudentPhoto: React.FC<{ s: Pick<HelperStudent, 'photoUrl' | 'fullName'>; size?: string }> = ({ s, size = 'h-14 w-14' }) =>
  s.photoUrl ? (
    <img src={assetUrl(s.photoUrl)} alt="" className={`${size} shrink-0 rounded-xl object-cover`} />
  ) : (
    <div className={`${size} flex shrink-0 items-center justify-center rounded-xl bg-slate-200 text-xl font-bold text-slate-600 dark:bg-slate-700 dark:text-slate-200`}>
      {(s.fullName || '?').trim().charAt(0).toUpperCase()}
    </div>
  );

/** A student row: everything the admin needs to know it is the right person */
export const StudentRow: React.FC<{ s: HelperStudent; onOpen: () => void; extra?: React.ReactNode }> = ({ s, onOpen, extra }) => {
  const st = STATUS_TEXT[s.status] || STATUS_TEXT.ACTIVE;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <StudentPhoto s={s} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CodeBadge code={s.code} />
            <span className="text-lg font-bold text-slate-900 dark:text-white">{s.fullName}</span>
            <span className={`rounded-full px-2 py-0.5 text-sm font-semibold ${st.cls}`}>{st.text}</span>
          </div>
          <div className="mt-1 text-base text-slate-600 dark:text-slate-300">
            {s.course || <span className="font-semibold text-amber-700 dark:text-amber-400">No course</span>}
            {s.batches.length > 0 && <span> · Batch {s.batches.map((b) => b.code).join(', ')}</span>}
            {s.phone && <span> · {s.phone}</span>}
          </div>
          <div className={`text-sm font-semibold ${LOGIN_CLS[s.login.key] || ''}`}>{s.login.text}</div>
          {s.matchedBy && s.matchedBy.length > 0 && <div className="text-sm text-slate-500">Found by: {s.matchedBy.join(', ')}</div>}
        </div>
      </button>
      {extra}
    </div>
  );
};

const Group: React.FC<{ icon: React.ElementType; title: string; children: React.ReactNode }> = ({ icon: Icon, title, children }) => (
  <div className="mb-3">
    <p className="mb-1.5 flex items-center gap-2 px-1 text-sm font-bold uppercase tracking-wide text-slate-500">
      <Icon className="h-4 w-4" />
      {title}
    </p>
    <div className="space-y-2">{children}</div>
  </div>
);

const Line: React.FC<{ onClick: () => void; children: React.ReactNode }> = ({ onClick, children }) => (
  <button type="button" onClick={onClick} className="block w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left text-base hover:border-brand-400 hover:bg-brand-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800">
    {children}
  </button>
);

/** Results grouped: Students / Batches / Courses / Staff / How do I */
export const HelperResults: React.FC<{ data: HelperSearchResult; onPick?: () => void }> = ({ data, onPick }) => {
  const navigate = useNavigate();
  const go = (path: string) => {
    onPick?.();
    navigate(path);
  };
  const nothing = !data.students.length && !data.batches.length && !data.courses.length && !data.staff.length && !data.help.length;
  if (nothing) {
    return (
      <div className="rounded-2xl bg-amber-50 p-4 text-base text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        Nothing found for <b>“{data.q}”</b>{data.how ? ` (looked for ${data.how})` : ''}. Check the spelling, or try the SCLR code or phone number.
      </div>
    );
  }
  return (
    <div>
      {data.students.length > 0 && (
        <Group icon={Users} title={`Students${data.totalStudents > data.students.length ? ` (first ${data.students.length} of ${data.totalStudents})` : ''} · by ${data.how}`}>
          {data.students.length > 1 && data.students.every((s) => s.fullName.toLowerCase() === data.students[0].fullName.toLowerCase()) && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-base text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">More than one student has this name. Check the SCLR code before you pick.</p>
          )}
          {data.students.map((s) => (
            <StudentRow key={s._id} s={s} onOpen={() => go(`/admin/helper/student/${s._id}`)} />
          ))}
        </Group>
      )}
      {data.batches.length > 0 && (
        <Group icon={Layers} title="Batches">
          {data.batches.map((b) => (
            <Line key={b._id} onClick={() => go(`/admin/batches/${b._id}`)}>
              <b className="font-mono">{b.batchCode}</b> · {b.subject} · {b.timing} · {b.trainer || 'No trainer'} · <span className="text-slate-500">{b.status.toLowerCase()}</span>
            </Line>
          ))}
        </Group>
      )}
      {data.courses.length > 0 && (
        <Group icon={BookOpen} title="Courses">
          {data.courses.map((c) => (
            <Line key={c._id} onClick={() => go('/admin/courses')}>
              <b>{c.name}</b> <span className="font-mono text-slate-500">{c.code}</span> · {c.subjects} subjects
            </Line>
          ))}
        </Group>
      )}
      {data.staff.length > 0 && (
        <Group icon={UserCog} title="Staff & trainers">
          {data.staff.map((u) => (
            <Line key={u._id} onClick={() => go(u.role === 'TRAINER' ? '/admin/trainers' : '/admin/staff')}>
              <b>{u.fullName}</b> · {u.role.replace(/_/g, ' ').toLowerCase()} · <span className="text-slate-500">{u.email}</span>
            </Line>
          ))}
        </Group>
      )}
      {data.help.length > 0 && (
        <Group icon={HelpCircle} title="How do I…?">
          {data.help.map((h) => (
            <Line key={h.id} onClick={() => go(`/admin/helper?tab=help&topic=${h.id}`)}>
              <b>{h.title}</b>
              <span className="block text-sm text-slate-500">{h.steps[0]}</span>
            </Line>
          ))}
        </Group>
      )}
    </div>
  );
};

export const searchHelper = (q: string) => api.get(`/admin/helper/search?q=${encodeURIComponent(q)}`).then((r: any) => r.data as HelperSearchResult);

/** The big search box at the top of every admin page. Ctrl+K jumps to it. */
export const HelperSearchBox: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<HelperSearchResult | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
        setOpen(true);
      }
    };
    const onClick = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, []);

  // Close when the page changes
  useEffect(() => setOpen(false), [location.pathname]);

  useEffect(() => {
    const text = q.trim();
    if (!text) {
      setData(null);
      return;
    }
    setLoading(true);
    const t = setTimeout(() => {
      searchHelper(text)
        .then((d) => setData(d))
        .catch(() => setData(null))
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = q.trim();
    if (!text) return;
    setOpen(false);
    if (data && data.q === text && data.students.length === 1 && !data.batches.length && !data.staff.length) navigate(`/admin/helper/student/${data.students[0]._id}`);
    else navigate(`/admin/helper?q=${encodeURIComponent(text)}`);
  };

  return (
    <div ref={box} className="relative mb-6">
      <form onSubmit={submit} className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-6 w-6 -translate-y-1/2 text-slate-400" />
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
          placeholder="Find a student: SCLR code, name, phone or email"
          className="w-full rounded-2xl border-2 border-slate-300 bg-white py-4 pl-14 pr-24 text-lg text-slate-900 shadow-sm outline-none focus:border-brand-500 dark:border-slate-600 dark:bg-slate-900 dark:text-white"
          aria-label="Find a student"
        />
        <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-2">
          {loading && <Loader2 className="h-5 w-5 animate-spin text-slate-400" />}
          {q ? (
            <button type="button" onClick={() => setQ('')} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Clear">
              <X className="h-5 w-5" />
            </button>
          ) : (
            <kbd className="hidden rounded-md border border-slate-300 px-2 py-0.5 text-xs text-slate-500 sm:inline dark:border-slate-600">Ctrl K</kbd>
          )}
        </div>
      </form>
      {open && q.trim() && data && data.q === q.trim() && (
        <div className="absolute left-0 right-0 top-full z-40 mt-2 max-h-[70vh] overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-3 shadow-2xl dark:border-slate-700 dark:bg-slate-950">
          <HelperResults data={data} onPick={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
};
