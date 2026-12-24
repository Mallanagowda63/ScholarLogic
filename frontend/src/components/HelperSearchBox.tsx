import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, X, Users, Layers, BookOpen, UserCog, HelpCircle, Loader2, Sparkles, ChevronRight, ExternalLink } from 'lucide-react';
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

export interface HelperAnswer {
  id: string;
  title: string;
  text: string;
  count: number | null;
  lines?: string[];
  link?: { path: string; label: string };
  hasList?: boolean;
}

export interface HelperSearchResult {
  q: string;
  how: string;
  answer?: HelperAnswer | null;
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
  ASSIGNED_NOT_ATTENDING: { text: 'Assigned, not attending', cls: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300' },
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
  <span className={`inline-block rounded-md bg-slate-900 font-mono font-semibold tracking-wide text-white dark:bg-slate-700 ${big ? 'px-2.5 py-1 text-sm' : 'px-2 py-0.5 text-xs'}`}>{code || 'No code'}</span>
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
    <div className="group flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <StudentPhoto s={s} size="h-12 w-12" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-bold text-slate-900 dark:text-white">{s.fullName}</span>
            <CodeBadge code={s.code} />
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${st.cls}`}>{st.text}</span>
          </div>
          <div className="mt-0.5 text-sm text-slate-600 dark:text-slate-300">
            {s.course || <span className="font-semibold text-amber-700 dark:text-amber-400">No course</span>}
            {s.batches.length > 0 && <span> · Batch {s.batches.map((b) => b.code).join(', ')}</span>}
            {s.phone && <span> · {s.phone}</span>}
          </div>
          <div className={`text-xs font-semibold ${LOGIN_CLS[s.login.key] || ''}`}>{s.login.text}</div>
          {s.matchedBy && s.matchedBy.length > 0 && <div className="text-xs text-slate-500">Found by: {s.matchedBy.join(', ')}</div>}
        </div>
        {!extra && <ChevronRight className="ml-auto h-5 w-5 shrink-0 text-slate-300 transition group-hover:text-brand-500" />}
      </button>
      {extra}
    </div>
  );
};

const Group: React.FC<{ icon: React.ElementType; title: string; children: React.ReactNode }> = ({ icon: Icon, title, children }) => (
  <div className="mb-3">
    <p className="mb-1.5 flex items-center gap-2 px-1 text-xs font-bold uppercase tracking-wider text-slate-400">
      <Icon className="h-4 w-4" />
      {title}
    </p>
    <div className="space-y-2">{children}</div>
  </div>
);

const Line: React.FC<{ onClick: () => void; children: React.ReactNode }> = ({ onClick, children }) => (
  <button type="button" onClick={onClick} className="block w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left text-sm shadow-sm transition hover:border-brand-300 hover:bg-brand-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800">
    {children}
  </button>
);

/** The answer to a question ("how many did login yet"): number, sentence, and the list on request */
export const AnswerCard: React.FC<{ q: string; answer: HelperAnswer; onPick?: () => void }> = ({ q, answer, onPick }) => {
  const navigate = useNavigate();
  const [list, setList] = useState<{ students: HelperStudent[]; rows: { title: string; sub: string; path?: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setList(null), [q]);
  const go = (path: string) => {
    onPick?.();
    navigate(path);
  };
  const showList = () => {
    setBusy(true);
    api
      .get(`/admin/helper/answer?q=${encodeURIComponent(q)}`)
      .then((r: any) => setList({ students: r.data?.students || [], rows: r.data?.rows || [] }))
      .finally(() => setBusy(false));
  };
  const unknown = answer.id === 'UNKNOWN';
  return (
    <div className={`mb-3 overflow-hidden rounded-2xl border shadow-sm ${unknown ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30' : 'border-brand-200 bg-white dark:border-brand-900 dark:bg-slate-900'}`}>
      <div className="flex items-start gap-4 p-4">
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${unknown ? 'bg-amber-100 text-amber-700' : 'bg-gradient-to-br from-brand-500 to-indigo-500 text-white'}`}>
          <Sparkles className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{answer.title}</p>
          <div className="flex flex-wrap items-baseline gap-x-3">
            {answer.count != null && <span className="text-4xl font-bold text-slate-900 dark:text-white">{answer.count}</span>}
            <p className="text-base text-slate-700 dark:text-slate-200">{answer.text}</p>
          </div>
          {answer.lines && answer.lines.length > 0 && (
            <ul className="mt-2 grid gap-1 text-sm text-slate-700 sm:grid-cols-2 dark:text-slate-300">
              {answer.lines.map((l) => (
                <li key={l} className="flex items-start gap-2">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                  {unknown ? <b>“{l}”</b> : l}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {answer.hasList && !list && (
              <button type="button" onClick={showList} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Show the list
              </button>
            )}
            {answer.link && (
              <button type="button" onClick={() => go(answer.link!.path)} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:border-brand-300 hover:text-brand-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                <ExternalLink className="h-4 w-4" /> {answer.link.label}
              </button>
            )}
          </div>
        </div>
      </div>
      {list && (
        <div className="max-h-[50vh] space-y-2 overflow-y-auto border-t border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
          {list.students.length === 0 && list.rows.length === 0 && <p className="text-sm text-slate-500">Nobody in this list.</p>}
          {list.students.map((s) => (
            <StudentRow key={s._id} s={s} onOpen={() => go(`/admin/helper/student/${s._id}`)} />
          ))}
          {list.rows.map((r, i) => (
            <Line key={i} onClick={() => r.path && go(r.path)}>
              <b>{r.title}</b>
              <span className="block text-xs text-slate-500">{r.sub}</span>
            </Line>
          ))}
        </div>
      )}
    </div>
  );
};

/** Results grouped: Students / Batches / Courses / Staff / How do I */
export const HelperResults: React.FC<{ data: HelperSearchResult; onPick?: () => void }> = ({ data, onPick }) => {
  const navigate = useNavigate();
  const go = (path: string) => {
    onPick?.();
    navigate(path);
  };
  const nothing = !data.answer && !data.students.length && !data.batches.length && !data.courses.length && !data.staff.length && !data.help.length;
  if (nothing) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        Nothing found for <b>“{data.q}”</b>{data.how ? ` (looked for ${data.how})` : ''}. Check the spelling, or try the SCLR code or phone number.
      </div>
    );
  }
  return (
    <div>
      {data.answer && <AnswerCard q={data.q} answer={data.answer} onPick={onPick} />}
      {data.students.length > 0 && (
        <Group icon={Users} title={`Students${data.totalStudents > data.students.length ? ` (first ${data.students.length} of ${data.totalStudents})` : ''} · by ${data.how}`}>
          {data.students.length > 1 && data.students.every((s) => s.fullName.toLowerCase() === data.students[0].fullName.toLowerCase()) && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">More than one student has this name. Check the SCLR code before you pick.</p>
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

  // Start loading the student list on the server now, so the first search is quick
  useEffect(() => {
    api.get('/admin/helper/warm').catch(() => {});
  }, []);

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
        .then((d) => {
          // Only the answer for what is typed now: a slower, older answer never replaces it
          if (!stale) setData(d);
        })
        .catch(() => undefined)
        .finally(() => !stale && setLoading(false));
    }, 200);
    let stale = false;
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = q.trim();
    if (!text) return;
    setOpen(false);
    if (data && data.q === text && !data.answer && data.students.length === 1 && !data.batches.length && !data.staff.length) navigate(`/admin/helper/student/${data.students[0]._id}`);
    else navigate(`/admin/helper?q=${encodeURIComponent(text)}`);
  };

  return (
    <div ref={box} className="relative mb-6">
      <form onSubmit={submit} className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
          placeholder="Ask Scholar Assistant: SCLR code, name, phone, or a question like “how many did login yet”"
          className="w-full rounded-2xl border border-slate-200 bg-white py-3 pl-12 pr-24 text-base text-slate-900 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-4 focus:ring-brand-100 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:focus:ring-brand-900/40"
          aria-label="Ask Scholar Assistant"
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
      {open && q.trim() && data && (
        <div className="absolute left-0 right-0 top-full z-40 mt-2 max-h-[70vh] overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-3 shadow-2xl dark:border-slate-700 dark:bg-slate-950">
          <HelperResults data={data} onPick={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
};
