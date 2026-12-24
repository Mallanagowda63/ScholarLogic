import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Search,
  ClipboardPaste,
  ListChecks,
  HelpCircle,
  History,
  Mail,
  Phone,
  AtSign,
  BookOpen,
  Layers,
  UserCheck,
  IdCard,
  CalendarCheck,
  FileCheck,
  Award,
  Briefcase,
  ArrowLeft,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ExternalLink,
  PlusCircle,
  MinusCircle,
  Shuffle,
  Activity,
} from 'lucide-react';
import { api } from '../../services/api';
import { CodeBadge, HelperResults, HelperSearchResult, HelperStudent, StudentPhoto, StudentRow, STATUS_TEXT, searchHelper } from '../../components/HelperSearchBox';

// ------------------------------------------------------------------------------------------------
// Shared bits: big buttons, the "Are you sure?" box, a message bar
// ------------------------------------------------------------------------------------------------

const BTN = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-base font-semibold transition disabled:opacity-50';
const BTN_MAIN = `${BTN} bg-brand-600 text-white hover:bg-brand-700`;
const BTN_SOFT = `${BTN} border-2 border-slate-300 bg-white text-slate-800 hover:border-brand-400 hover:bg-brand-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800`;
const INPUT = 'w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-lg outline-none focus:border-brand-500 dark:border-slate-600 dark:bg-slate-900';

const when = (d?: string | null) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const day = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const words = (s?: string) => String(s || '').replace(/_/g, ' ').toLowerCase();

type FieldDef =
  | { key: string; label: string; type: 'text' | 'tel' | 'email' | 'textarea'; placeholder?: string; initial?: string; required?: boolean }
  | { key: string; label: string; type: 'select'; options: { value: string; label: string }[]; initial?: string; required?: boolean };

export interface HelperAction {
  title: string;
  fields?: FieldDef[];
  /** The plain sentence in the "Are you sure?" box */
  confirm: (v: Record<string, string>) => string;
  run: (v: Record<string, string>) => Promise<string>;
}

/** Step 1: fill in (if needed). Step 2: "Are you sure? Yes / No". Nothing changes before Yes. */
const ActionDialog: React.FC<{ action: HelperAction; onClose: () => void; onDone: (msg: string) => void }> = ({ action, onClose, onDone }) => {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((action.fields || []).map((f) => [f.key, f.initial || ''])));
  const [step, setStep] = useState<'FILL' | 'CONFIRM'>(action.fields?.length ? 'FILL' : 'CONFIRM');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const missing = (action.fields || []).filter((f) => f.required !== false && !String(values[f.key] || '').trim());

  const yes = async () => {
    setBusy(true);
    setError('');
    try {
      onDone(await action.run(values));
    } catch (e: any) {
      setError(e?.message || 'That did not work');
      setStep(action.fields?.length ? 'FILL' : 'CONFIRM');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center" onClick={onClose}>
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <h3 className="mb-4 text-2xl font-bold">{action.title}</h3>
        {error && <p className="mb-4 rounded-xl bg-red-50 p-3 text-base font-semibold text-red-800 dark:bg-red-950/50 dark:text-red-300">{error}</p>}
        {step === 'FILL' ? (
          <>
            <div className="space-y-4">
              {(action.fields || []).map((f) => (
                <label key={f.key} className="block">
                  <span className="mb-1 block text-base font-semibold">{f.label}</span>
                  {f.type === 'select' ? (
                    <select className={INPUT} value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                      <option value="">Choose…</option>
                      {f.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : f.type === 'textarea' ? (
                    <textarea className={INPUT} rows={3} value={values[f.key]} placeholder={f.placeholder} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                  ) : (
                    <input className={INPUT} type={f.type} value={values[f.key]} placeholder={f.placeholder} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} autoFocus />
                  )}
                </label>
              ))}
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button type="button" className={BTN_SOFT} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className={BTN_MAIN} disabled={missing.length > 0} onClick={() => setStep('CONFIRM')}>
                Next
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex gap-3 rounded-xl bg-amber-50 p-4 text-lg text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
              <AlertTriangle className="mt-1 h-6 w-6 shrink-0" />
              <div>
                <p className="font-bold">Are you sure?</p>
                <p>{action.confirm(values)}</p>
              </div>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button type="button" className={BTN_SOFT} onClick={action.fields?.length ? () => setStep('FILL') : onClose} disabled={busy}>
                No
              </button>
              <button type="button" className={BTN_MAIN} onClick={yes} disabled={busy}>
                {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
                Yes
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

const Notice: React.FC<{ msg: { ok: boolean; text: string } | null; onClose: () => void }> = ({ msg, onClose }) =>
  msg ? (
    <div className={`mb-4 flex items-start gap-3 rounded-2xl p-4 text-lg ${msg.ok ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' : 'bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200'}`}>
      {msg.ok ? <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0" /> : <XCircle className="mt-0.5 h-6 w-6 shrink-0" />}
      <p className="flex-1">{msg.text}</p>
      <button type="button" onClick={onClose} className="text-base font-semibold underline">
        OK
      </button>
    </div>
  ) : null;

const Box: React.FC<{ id?: string; icon: React.ElementType; title: string; children: React.ReactNode; actions?: React.ReactNode }> = ({ id, icon: Icon, title, children, actions }) => (
  <section id={id} className="scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-xl font-bold">
        <Icon className="h-6 w-6 text-brand-600" />
        {title}
      </h2>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
    <div className="text-base">{children}</div>
  </section>
);

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-wrap gap-x-3 border-b border-slate-100 py-2 last:border-0 dark:border-slate-800">
    <span className="w-40 shrink-0 text-slate-500">{label}</span>
    <span className="min-w-0 flex-1 break-words font-medium">{children || <span className="text-slate-400">—</span>}</span>
  </div>
);

// ------------------------------------------------------------------------------------------------
// Student "everything" card: /admin/helper/student/:id
// ------------------------------------------------------------------------------------------------

interface Options {
  courses: { _id: string; name: string; code: string }[];
  batches: { _id: string; batchCode: string; subject: string; subjectId: string; trainer: string; timing: string; mode: string; status: string; seatsLeft: number }[];
}

let optionsCache: Promise<Options> | null = null;
const loadOptions = () => (optionsCache ||= api.get('/admin/helper/options').then((r: any) => r.data as Options).catch((e) => ((optionsCache = null), Promise.reject(e))));

export const AdminHelperStudent: React.FC = () => {
  const { id } = useParams();
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [action, setAction] = useState<HelperAction | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [opts, setOpts] = useState<Options | null>(null);

  const load = useCallback(() => {
    if (!id) return;
    api
      .get(`/admin/helper/students/${id}`)
      .then((r: any) => setD(r.data))
      .catch((e) => setError(e.message));
    api
      .get(`/admin/helper/history?studentId=${id}`)
      .then((r: any) => setLogs(r.data?.logs || []))
      .catch(() => {});
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => {
    loadOptions().then(setOpts).catch(() => {});
  }, []);
  useEffect(() => {
    // Opened from a paste suggestion (#attendance, #idcard…): go to that box
    if (d && window.location.hash) document.querySelector(window.location.hash)?.scrollIntoView({ behavior: 'smooth' });
  }, [d]);

  if (error) return <Notice msg={{ ok: false, text: error }} onClose={() => setError('')} />;
  if (!d) return <Loader2 className="mx-auto mt-10 h-10 w-10 animate-spin text-brand-600" />;

  const s = d.student;
  const who = `${s.fullName} (${s.code})`;
  const st = STATUS_TEXT[s.status] || STATUS_TEXT.ACTIVE;
  const post = (path: string, body: any = {}) => api.post(`/admin/helper/students/${s._id}/${path}`, body).then((r: any) => r.message as string);
  const done = (text: string) => {
    setAction(null);
    setMsg({ ok: true, text });
    load();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const batchLabel = (b: Options['batches'][number]) => `${b.batchCode} · ${b.subject} · ${b.timing} · ${b.trainer || 'no trainer'} · ${b.seatsLeft} seats left`;

  const sendLogin = () =>
    setAction({
      title: 'Send login email',
      confirm: () =>
        d.login.emailOk
          ? `Email the Login ID ${d.login.loginId} and password to ${s.email} for ${who}.${d.login.hasPassword ? '' : ' No password is on record, so a NEW password will be made.'}`
          : `${who} has no email yet. Add the email first.`,
      run: () => post('send-login'),
    });
  const changePhone = () =>
    setAction({
      title: 'Change phone',
      fields: [{ key: 'phone', label: 'New phone number', type: 'tel', placeholder: '98765 43210', initial: '' }],
      confirm: (v) => `Change the phone of ${who} from ${s.phone || '(none)'} to ${v.phone}.`,
      run: (v) => post('phone', { phone: v.phone }),
    });
  const changeEmail = () =>
    setAction({
      title: 'Change email',
      fields: [{ key: 'email', label: 'New email', type: 'email', placeholder: 'name@gmail.com', initial: '' }],
      confirm: (v) => `Change the email of ${who} from ${s.email || '(none)'} to ${v.email.trim().toLowerCase()}.`,
      run: (v) => post('email', { email: v.email }),
    });
  const changeCourse = () =>
    setAction({
      title: 'Change course',
      fields: [{ key: 'courseId', label: 'Course', type: 'select', options: (opts?.courses || []).map((c) => ({ value: c._id, label: c.name })), initial: s.courseId }],
      confirm: (v) => `Change the course of ${who} from ${s.course || '(no course)'} to ${opts?.courses.find((c) => c._id === v.courseId)?.name}.`,
      run: (v) => post('course', { courseId: v.courseId }),
    });
  const changeStatus = () =>
    setAction({
      title: 'Change status',
      fields: [
        {
          key: 'status',
          label: 'New status',
          type: 'select',
          options: [
            { value: 'ACTIVE', label: 'Active' },
            { value: 'ON_HOLD', label: 'On hold' },
            { value: 'DROPPED', label: 'Dropped' },
            { value: 'REJOINED', label: 'Rejoined (coming back)' },
          ],
        },
        { key: 'reason', label: 'Reason', type: 'textarea', placeholder: 'e.g. College exams till 15 Jan' },
      ],
      confirm: (v) => `Change the status of ${who} from ${st.text} to ${STATUS_TEXT[v.status]?.text || v.status}. Reason: ${v.reason}`,
      run: (v) => post('status', { status: v.status, reason: v.reason }),
    });
  const addBatch = () =>
    setAction({
      title: 'Add to batch',
      fields: [{ key: 'batchId', label: 'Batch', type: 'select', options: (opts?.batches || []).map((b) => ({ value: b._id, label: batchLabel(b) })) }],
      confirm: (v) => `Put ${who} in batch ${opts?.batches.find((b) => b._id === v.batchId)?.batchCode}.`,
      run: (v) => post('add-batch', { batchId: v.batchId }),
    });
  const changeBatch = (a: any) =>
    setAction({
      title: `Change batch ${a.batchCode}`,
      fields: [
        {
          key: 'newBatchId',
          label: 'New batch',
          type: 'select',
          // Same subject first: a batch change keeps the subject
          options: (opts?.batches || [])
            .filter((b) => b._id !== a.batchId)
            .sort((x, y) => Number(y.subject === a.subject) - Number(x.subject === a.subject))
            .map((b) => ({ value: b._id, label: batchLabel(b) })),
        },
        { key: 'reason', label: 'Reason', type: 'textarea', placeholder: 'e.g. Wants evening timing' },
      ],
      confirm: (v) => `Move ${who} from ${a.batchCode} to ${opts?.batches.find((b) => b._id === v.newBatchId)?.batchCode}. Reason: ${v.reason}`,
      run: (v) => post('change-batch', { allocationId: a._id, newBatchId: v.newBatchId, reason: v.reason }),
    });
  const removeBatch = (a: any) =>
    setAction({
      title: `Take out of ${a.batchCode}`,
      fields: [
        {
          key: 'status',
          label: 'Why?',
          type: 'select',
          options: [
            { value: 'REALLOCATION_REQUIRED', label: 'Needs another batch later' },
            { value: 'MISSED', label: 'Stopped coming (missed)' },
            { value: 'COMPLETED', label: 'Finished this subject' },
          ],
        },
        { key: 'reason', label: 'Note (optional)', type: 'text', required: false },
      ],
      confirm: (v) => `Take ${who} out of ${a.batchCode} (${words(v.status)}). The history is kept; nothing is deleted.`,
      run: (v) => post('remove-batch', { allocationId: a._id, status: v.status, reason: v.reason }),
    });
  const verifyRegistration = (r: any) =>
    setAction({
      title: 'Verify registration',
      confirm: () => `Verify the registration of ${r.fullName} (sent ${day(r.submittedAt)}). If it is the same person as ${who}, it is linked to them, not made twice.`,
      run: () => post('verify-registration', { registrationId: r._id }),
    });
  const verifyIdCard = (f: any) =>
    setAction({
      title: f.form === 'NEW_STUDENT' ? 'Verify & give ID card' : 'Check ID card & send login',
      confirm: () =>
        f.form === 'NEW_STUDENT'
          ? `Give the next SCLR ID card number to ${f.name} and email the login to ${f.email}.`
          : `The ID card ${f.idCardCode || '(none typed)'} belongs to ${who}. Email the login to ${f.email}.`,
      run: () => post('id-card', { submissionId: f._id }),
    });

  const activeBatches = d.batches.filter((b: any) => b.active);
  const oldBatches = d.batches.filter((b: any) => !b.active);

  return (
    <div className="space-y-5 pb-10">
      <Link to="/admin/helper" className="inline-flex items-center gap-2 text-base font-semibold text-brand-700 dark:text-brand-300">
        <ArrowLeft className="h-5 w-5" /> Back to Helper
      </Link>
      <Notice msg={msg} onClose={() => setMsg(null)} />

      {/* Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row dark:border-slate-700 dark:bg-slate-900">
        <StudentPhoto s={s} size="h-28 w-24" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <CodeBadge code={s.code} big />
            <span className={`rounded-full px-3 py-1 text-base font-semibold ${st.cls}`}>{st.text}</span>
          </div>
          <h1 className="mt-2 text-3xl font-bold">{s.fullName}</h1>
          <p className="mt-1 text-lg text-slate-600 dark:text-slate-300">
            {s.course || <b className="text-amber-700">No course yet</b>}
            {activeBatches.length > 0 && ` · Batch ${activeBatches.map((b: any) => b.batchCode).join(', ')}`}
          </p>
          <p className="text-lg font-semibold">{d.login.status.text}</p>
        </div>
      </div>

      {/* Quick buttons */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <button type="button" className={BTN_MAIN} onClick={sendLogin}>
          <Mail className="h-5 w-5" /> {d.login.loginSharedAt ? 'Resend login email' : 'Send login email'}
        </button>
        <button type="button" className={BTN_SOFT} onClick={changePhone}>
          <Phone className="h-5 w-5" /> Change phone
        </button>
        <button type="button" className={BTN_SOFT} onClick={changeEmail}>
          <AtSign className="h-5 w-5" /> Change email
        </button>
        <button type="button" className={BTN_SOFT} onClick={changeCourse} disabled={!opts}>
          <BookOpen className="h-5 w-5" /> Change course
        </button>
        <button type="button" className={BTN_SOFT} onClick={changeStatus}>
          <Activity className="h-5 w-5" /> Change status
        </button>
        <button type="button" className={BTN_SOFT} onClick={addBatch} disabled={!opts}>
          <PlusCircle className="h-5 w-5" /> Add to batch
        </button>
        <Link to="/admin/attendance" className={BTN_SOFT}>
          <CalendarCheck className="h-5 w-5" /> Open attendance
        </Link>
        <Link to="/admin/exams" className={BTN_SOFT}>
          <FileCheck className="h-5 w-5" /> Open exams
        </Link>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Box icon={UserCheck} title="Profile" actions={<Link to={`/admin/students/${s._id}`} className="text-base font-semibold text-brand-700 underline dark:text-brand-300">Full journey page</Link>}>
          <Row label="SCLR code">{s.code}</Row>
          <Row label="Student ID">{s.studentId}</Row>
          <Row label="Phone">{s.phone}</Row>
          <Row label="Email">{s.email || <span className="font-semibold text-red-700">No email</span>}</Row>
          <Row label="Joined">{day(s.joiningDate)}</Row>
          <Row label="Mode">{words(s.mode)}</Row>
          <Row label="Preferred timing">{s.preferredTiming}</Row>
          <Row label="College">{[s.college, s.degree, s.branch].filter(Boolean).join(' · ')}</Row>
          <Row label="Address">{s.address}</Row>
          {s.lastStatusChange && (
            <Row label="Last status change">
              {STATUS_TEXT[s.lastStatusChange.status]?.text} on {day(s.lastStatusChange.date)}
              {s.lastStatusChange.reason ? ` · ${s.lastStatusChange.reason}` : ''}
            </Row>
          )}
        </Box>

        <Box id="login" icon={Mail} title="Login">
          <Row label="Login ID">
            <span className="font-mono">{d.login.loginId}</span>
          </Row>
          <Row label="Login">{d.login.active ? 'Switched on' : <b className="text-red-700">Switched off</b>}</Row>
          <Row label="Password on record">{d.login.hasPassword ? 'Yes' : 'No (sending makes a new one)'}</Row>
          <Row label="Last login">{d.login.lastLoginAt ? when(d.login.lastLoginAt) : 'Never (since login tracking started)'}</Row>
          <Row label="Login sent">{d.login.loginSharedAt ? when(d.login.loginSharedAt) : 'Not yet'}</Row>
        </Box>

        <Box id="batch" icon={Layers} title="Course & batches" actions={<button type="button" className={BTN_SOFT} onClick={addBatch} disabled={!opts}><PlusCircle className="h-5 w-5" /> Add to batch</button>}>
          <Row label="Course">{s.course || <b className="text-amber-700">No course</b>}</Row>
          {activeBatches.length === 0 && <p className="py-2 text-slate-500">Not in any batch right now.</p>}
          {activeBatches.map((a: any) => (
            <div key={a._id} className="my-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <p className="text-lg font-bold">
                <span className="font-mono">{a.batchCode}</span> · {a.subject}
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                {a.timing} · {words(a.mode)} · {a.trainer || 'No trainer'} · batch {words(a.batchStatus)} · {words(a.status)} since {day(a.startDate)}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={BTN_SOFT} onClick={() => changeBatch(a)} disabled={!opts}>
                  <Shuffle className="h-5 w-5" /> Change batch
                </button>
                <button type="button" className={BTN_SOFT} onClick={() => removeBatch(a)}>
                  <MinusCircle className="h-5 w-5" /> Remove from batch
                </button>
              </div>
            </div>
          ))}
          {oldBatches.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer font-semibold text-slate-600">Earlier batches ({oldBatches.length})</summary>
              {oldBatches.map((a: any) => (
                <p key={a._id} className="py-1 text-slate-600 dark:text-slate-300">
                  <span className="font-mono">{a.batchCode}</span> · {a.subject} · {words(a.status)} {a.endDate ? `on ${day(a.endDate)}` : ''}
                </p>
              ))}
            </details>
          )}
        </Box>

        <Box id="attendance" icon={CalendarCheck} title="Attendance" actions={<Link to="/admin/attendance" className={BTN_SOFT}>Open attendance</Link>}>
          <Row label="Today">{d.attendance.presentToday ? <b className="text-emerald-700">Present</b> : <b className="text-amber-700">No punch or check-in yet</b>}</Row>
          <Row label="eSSL days (30 days)">{d.attendance.esslDays30}</Row>
          <Row label="Online days (30 days)">{d.attendance.onlineDays30}</Row>
          <Row label="Last eSSL punch">{d.attendance.lastPunch ? `${d.attendance.lastPunch.date} at ${d.attendance.lastPunch.time}` : 'None'}</Row>
          <Row label="Last online check-in">{d.attendance.lastOnline ? `${d.attendance.lastOnline.date} · ${d.attendance.lastOnline.topic}` : 'None'}</Row>
          <Row label="Machine code">{d.attendance.machineCode || <span className="text-amber-700">Not on the eSSL machine</span>}</Row>
        </Box>

        <Box id="exams" icon={FileCheck} title="Exams & marks" actions={<Link to="/admin/exams" className={BTN_SOFT}>Open exams</Link>}>
          {d.exams.length === 0 && <p className="text-slate-500">No exams yet.</p>}
          {d.exams.map((e: any, i: number) => (
            <Row key={i} label={day(e.date)}>
              {e.title} ({e.kind === 'OFFLINE' ? 'written' : 'online'}) · {e.score ?? '—'}
              {e.percentage != null ? ` · ${Math.round(e.percentage)}%` : ''}
              {e.passed === true ? ' · passed' : e.passed === false ? ' · not passed' : ''}
            </Row>
          ))}
        </Box>

        <Box id="registration" icon={ListChecks} title="Registration form">
          {d.registrations.length === 0 && <p className="text-slate-500">No registration form found for this phone or email.</p>}
          {d.registrations.map((r: any) => (
            <div key={r._id} className="my-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <p className="font-bold">
                {r.fullName} · {words(r.status)}
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                Sent {day(r.submittedAt)} · {r.phone} · {r.email} · {r.course || 'no course picked'}
              </p>
              {r.otherStudent && <p className="font-semibold text-amber-700">Linked to another student. Check before using it.</p>}
              {r.status === 'PENDING' && !r.otherStudent && (
                <button type="button" className={`${BTN_MAIN} mt-2`} onClick={() => verifyRegistration(r)}>
                  <UserCheck className="h-5 w-5" /> Verify registration
                </button>
              )}
            </div>
          ))}
        </Box>

        <Box id="idcard" icon={IdCard} title="ID card form">
          {s.idCardPending && (
            <p className="mb-2 rounded-xl bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              ID card {s.idCardPending.code} given on {day(s.idCardPending.assignedAt)}. Login is emailed once the card is on the eSSL machine.
            </p>
          )}
          {d.idCardForms.length === 0 && <p className="text-slate-500">No ID card form answer found for this student.</p>}
          {d.idCardForms.map((f: any) => (
            <div key={f._id} className="my-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <p className="font-bold">
                {f.form === 'NEW_STUDENT' ? 'New-student form' : 'Student info form'} · {words(f.status)}
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                {f.name} · {f.phone} · {f.email} · card {f.idCardCode || '—'} · sent {day(f.submittedAt)}
              </p>
              {f.note && <p className="text-sm text-slate-500">{f.note}</p>}
              {f.otherStudent && <p className="font-semibold text-amber-700">Belongs to another student.</p>}
              {!f.otherStudent && ['NEEDS_REVIEW', 'EMAIL_FAILED', 'DUPLICATE'].includes(f.status) && (
                <button type="button" className={`${BTN_MAIN} mt-2`} onClick={() => verifyIdCard(f)}>
                  <IdCard className="h-5 w-5" /> {f.form === 'NEW_STUDENT' ? 'Verify & give ID card' : 'Check ID card & send login'}
                </button>
              )}
            </div>
          ))}
        </Box>

        <Box id="certificate" icon={Award} title="Certificates">
          {d.certificates.length === 0 && <p className="text-slate-500">No certificates yet.</p>}
          {d.certificates.map((c: any) => (
            <Row key={c.certificateId} label={day(c.issueDate)}>
              {c.course || 'Certificate'} ·{' '}
              <a href={c.url} target="_blank" rel="noopener" className="text-brand-700 underline">
                {c.certificateId}
              </a>
            </Row>
          ))}
        </Box>

        <Box icon={Briefcase} title="Placement & resume">
          <Row label="Job applications">
            {d.placement.applications}
            {Object.keys(d.placement.byStatus).length > 0 && ` (${Object.entries(d.placement.byStatus).map(([k, v]) => `${words(k)}: ${v}`).join(', ')})`}
          </Row>
          <Row label="Resumes">{d.resumes.length ? d.resumes.map((r: any) => `${r.title}${r.isDefault ? ' (main)' : ''}`).join(', ') : 'None'}</Row>
        </Box>

        <Box icon={History} title="Changes made from the Helper">
          {logs.length === 0 && <p className="text-slate-500">None yet.</p>}
          {logs.slice(0, 15).map((l) => (
            <LogLine key={l._id} l={l} />
          ))}
        </Box>
      </div>

      {action && <ActionDialog action={action} onClose={() => setAction(null)} onDone={done} />}
    </div>
  );
};

// ------------------------------------------------------------------------------------------------
// History
// ------------------------------------------------------------------------------------------------

const LogLine: React.FC<{ l: any; showStudent?: boolean }> = ({ l, showStudent }) => {
  const keys = Object.keys(l.after || {});
  return (
    <div className="border-b border-slate-100 py-2 last:border-0 dark:border-slate-800">
      <p className="flex flex-wrap items-center gap-2">
        {l.ok ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <XCircle className="h-5 w-5 text-red-600" />}
        <b>{l.label || words(l.action)}</b>
        {showStudent && (
          <span>
            · <CodeBadge code={l.studentCode} /> {l.studentName}
          </span>
        )}
        <span className="text-sm text-slate-500">
          · {when(l.createdAt)} · by {l.userName || l.userEmail}
        </span>
      </p>
      {keys.map((k) => (
        <p key={k} className="ml-7 text-slate-700 dark:text-slate-300">
          {k}: <span className="line-through opacity-70">{String(l.before?.[k] || '(empty)')}</span> → <b>{String(l.after[k] || '(empty)')}</b>
        </p>
      ))}
      <p className={`ml-7 text-sm ${l.ok ? 'text-slate-500' : 'font-semibold text-red-700'}`}>{l.message}</p>
    </div>
  );
};

const HistoryTab: React.FC = () => {
  const [logs, setLogs] = useState<any[] | null>(null);
  useEffect(() => {
    api.get('/admin/helper/history').then((r: any) => setLogs(r.data?.logs || [])).catch(() => setLogs([]));
  }, []);
  if (!logs) return <Loader2 className="mx-auto h-8 w-8 animate-spin" />;
  return (
    <Box icon={History} title="Every change made from the Helper">
      {logs.length === 0 && <p className="text-slate-500">No changes yet.</p>}
      {logs.map((l) => (
        <LogLine key={l._id} l={l} showStudent />
      ))}
    </Box>
  );
};

// ------------------------------------------------------------------------------------------------
// Paste a message
// ------------------------------------------------------------------------------------------------

const INTENT_ANCHOR: Record<string, string> = { LOGIN: 'login', ID_CARD: 'idcard', ATTENDANCE: 'attendance', CERTIFICATE: 'certificate', BATCH: 'batch' };

const PasteTab: React.FC = () => {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [error, setError] = useState('');
  const [action, setAction] = useState<HelperAction | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const read = async () => {
    setBusy(true);
    setError('');
    try {
      setRes((await api.post('/admin/helper/parse', { text }) as any).data);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const wantsLogin = res?.facts?.intents?.some((i: any) => i.intent === 'LOGIN');

  return (
    <div className="space-y-4">
      <Box icon={ClipboardPaste} title="Paste a WhatsApp message or email">
        <textarea className={INPUT} rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the whole message here. The SCLR code, phone number, email and name are picked out for you." />
        <div className="mt-3 flex flex-wrap gap-3">
          <button type="button" className={BTN_MAIN} onClick={read} disabled={busy || !text.trim()}>
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Search className="h-5 w-5" />} Find students in this message
          </button>
          {text && (
            <button type="button" className={BTN_SOFT} onClick={() => (setText(''), setRes(null))}>
              Clear
            </button>
          )}
        </div>
      </Box>
      {error && <Notice msg={{ ok: false, text: error }} onClose={() => setError('')} />}
      <Notice msg={msg} onClose={() => setMsg(null)} />
      {res && (
        <>
          <Box icon={ListChecks} title="What the message has">
            {res.lookups.length === 0 && <p className="text-amber-800">No SCLR code, phone, email or name found. Search by hand in the box at the top.</p>}
            {res.lookups.map((l: any, i: number) => (
              <Row key={i} label={{ CODE: 'SCLR code', PHONE: 'Phone', EMAIL: 'Email', NAME: 'Name' }[l.kind as string] || l.kind}>
                {l.value} · {l.ids.length === 0 ? <b className="text-red-700">no student found</b> : l.ids.length === 1 ? '1 student' : <b className="text-amber-700">{l.ids.length} students: pick the right one</b>}
              </Row>
            ))}
            {res.facts.intents.length > 0 && (
              <p className="mt-3 text-lg">
                The message is about: <b>{res.facts.intents.map((i: any) => i.label).join(', ')}</b>
              </p>
            )}
          </Box>
          {res.needsPick && (
            <p className="rounded-2xl bg-amber-50 p-4 text-lg font-semibold text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              More than one student matches. Check the SCLR code and phone, then pick the right one. Nothing is chosen for you.
            </p>
          )}
          <div className="space-y-3">
            {res.students.map((s: HelperStudent) => (
              <StudentRow
                key={s._id}
                s={s}
                onOpen={() => navigate(`/admin/helper/student/${s._id}`)}
                extra={
                  <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    {wantsLogin && (
                      <button
                        type="button"
                        className={BTN_MAIN}
                        onClick={() =>
                          setAction({
                            title: 'Send login email',
                            confirm: () => (s.email ? `Email the login to ${s.email} for ${s.fullName} (${s.code}).` : `${s.fullName} (${s.code}) has no email. Open the student and add it first.`),
                            run: () => api.post(`/admin/helper/students/${s._id}/send-login`, {}).then((r: any) => r.message),
                          })
                        }
                      >
                        <Mail className="h-5 w-5" /> Send login email
                      </button>
                    )}
                    {res.facts.intents
                      .filter((i: any) => i.intent !== 'LOGIN')
                      .map((i: any) => (
                        <Link key={i.intent} to={`/admin/helper/student/${s._id}#${INTENT_ANCHOR[i.intent]}`} className={BTN_SOFT}>
                          {i.label}
                        </Link>
                      ))}
                    <Link to={`/admin/helper/student/${s._id}`} className={BTN_SOFT}>
                      Open student
                    </Link>
                  </div>
                }
              />
            ))}
          </div>
        </>
      )}
      {action && (
        <ActionDialog
          action={action}
          onClose={() => setAction(null)}
          onDone={(t) => {
            setAction(null);
            setMsg({ ok: true, text: t });
            read();
          }}
        />
      )}
    </div>
  );
};

// ------------------------------------------------------------------------------------------------
// Today's work
// ------------------------------------------------------------------------------------------------

const TodayTab: React.FC = () => {
  const navigate = useNavigate();
  const [t, setT] = useState<any>(null);
  const [list, setList] = useState<{ kind: 'DUP' | 'ABSENT'; data: any } | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  useEffect(() => {
    api.get('/admin/helper/today').then((r: any) => setT(r.data)).catch(() => setT({ error: true }));
  }, []);
  const show = (kind: 'DUP' | 'ABSENT') => {
    setLoadingList(true);
    api
      .get(kind === 'DUP' ? '/admin/helper/today/duplicates' : '/admin/helper/today/absent')
      .then((r: any) => setList({ kind, data: r.data }))
      .finally(() => setLoadingList(false));
  };
  if (!t) return <Loader2 className="mx-auto h-8 w-8 animate-spin" />;
  if (t.error) return <Notice msg={{ ok: false, text: "Could not load today's work" }} onClose={() => {}} />;

  const tiles: { label: string; count: number | string; hint: string; button: string; onClick: () => void; red?: boolean }[] = [
    { label: 'Registrations waiting for verify', count: t.pendingRegistrations, hint: 'New registration forms to check', button: 'Open registrations', onClick: () => navigate('/admin/registrations') },
    { label: 'ID card forms waiting', count: t.idCardWaiting, hint: 'Answers that need a check', button: 'Open ID card forms', onClick: () => navigate('/admin/id-card-form') },
    { label: 'Students with no course', count: t.noCourse, hint: 'Give them a course', button: 'Open the list', onClick: () => navigate('/admin/students?course=none') },
    { label: 'Possible duplicate students', count: t.duplicates, hint: 'Same name, phone or email', button: 'Show them', onClick: () => show('DUP') },
    { label: 'Students absent today', count: t.absentToday, hint: t.sunday ? 'Today is Sunday' : 'In a running batch, no punch or check-in yet', button: 'Show them', onClick: () => show('ABSENT') },
    {
      label: 'eSSL sync',
      count: t.essl.lastSyncAt ? when(t.essl.lastSyncAt) : 'Never',
      hint: t.essl.stale ? 'No sync for over a day. Check the office laptop helper.' : 'Syncing fine',
      button: 'Open eSSL',
      onClick: () => navigate('/admin/essl'),
      red: t.essl.stale,
    },
  ];

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map((x) => (
          <div key={x.label} className={`flex flex-col rounded-2xl border-2 p-5 ${x.red ? 'border-red-400 bg-red-50 dark:border-red-700 dark:bg-red-950/40' : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'}`}>
            <p className="text-lg font-semibold">{x.label}</p>
            <p className={`my-2 font-bold ${typeof x.count === 'number' ? 'text-5xl' : 'text-2xl'} ${x.red ? 'text-red-700 dark:text-red-300' : ''}`}>{x.count}</p>
            <p className="mb-3 flex-1 text-base text-slate-600 dark:text-slate-300">{x.hint}</p>
            <button type="button" className={BTN_SOFT} onClick={x.onClick}>
              {x.button}
            </button>
          </div>
        ))}
      </div>
      {loadingList && <Loader2 className="mx-auto h-8 w-8 animate-spin" />}
      {list?.kind === 'DUP' && (
        <Box icon={Search} title={`Possible duplicates (${list.data.groups.length})`}>
          <p className="mb-3 text-slate-600 dark:text-slate-300">These students share a name, phone or email. Open each to check. Merging is done on the Students page; nothing is changed here.</p>
          {list.data.groups.map((g: any) => (
            <div key={`${g.reason}${g.value}`} className="mb-4">
              <p className="mb-1 font-bold">
                Same {g.reason.toLowerCase()}: {g.value}
              </p>
              <div className="space-y-2">
                {g.students.map((s: HelperStudent) => (
                  <StudentRow key={s._id} s={s} onOpen={() => navigate(`/admin/helper/student/${s._id}`)} />
                ))}
              </div>
            </div>
          ))}
        </Box>
      )}
      {list?.kind === 'ABSENT' && (
        <Box icon={CalendarCheck} title={`Absent today (${list.data.students.length})`}>
          {list.data.students.length === 0 && <p>Everyone in a running batch has a punch or check-in today.</p>}
          <div className="space-y-2">
            {list.data.students.map((s: HelperStudent) => (
              <StudentRow key={s._id} s={s} onOpen={() => navigate(`/admin/helper/student/${s._id}#attendance`)} />
            ))}
          </div>
        </Box>
      )}
    </div>
  );
};

// ------------------------------------------------------------------------------------------------
// How do I...?
// ------------------------------------------------------------------------------------------------

const HelpTab: React.FC<{ topic?: string }> = ({ topic }) => {
  const navigate = useNavigate();
  const [topics, setTopics] = useState<any[]>([]);
  const [q, setQ] = useState('');
  useEffect(() => {
    api.get('/admin/helper/how-to').then((r: any) => setTopics(r.data?.topics || [])).catch(() => {});
  }, []);
  useEffect(() => {
    if (topic && topics.length) document.getElementById(`help-${topic}`)?.scrollIntoView({ behavior: 'smooth' });
  }, [topic, topics]);
  const shown = useMemo(() => {
    const w = q.toLowerCase().trim();
    return w ? topics.filter((t) => `${t.title} ${t.keywords.join(' ')}`.toLowerCase().includes(w)) : topics;
  }, [q, topics]);
  return (
    <div className="space-y-4">
      <input className={INPUT} value={q} onChange={(e) => setQ(e.target.value)} placeholder="What do you want to do? e.g. change batch" />
      <div className="grid gap-4 md:grid-cols-2">
        {shown.map((t) => (
          <div key={t.id} id={`help-${t.id}`} className={`scroll-mt-24 rounded-2xl border-2 bg-white p-5 dark:bg-slate-900 ${t.id === topic ? 'border-brand-500' : 'border-slate-200 dark:border-slate-700'}`}>
            <h3 className="mb-2 text-xl font-bold">{t.title}</h3>
            <ol className="mb-4 list-decimal space-y-1 pl-6 text-lg">
              {t.steps.map((s: string, i: number) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
            <button type="button" className={BTN_MAIN} onClick={() => navigate(t.path)}>
              <ExternalLink className="h-5 w-5" /> {t.button}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

// ------------------------------------------------------------------------------------------------
// Find
// ------------------------------------------------------------------------------------------------

const FindTab: React.FC<{ q: string; setQ: (q: string) => void }> = ({ q, setQ }) => {
  const [text, setText] = useState(q);
  const [data, setData] = useState<HelperSearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (!q.trim()) return setData(null);
    setBusy(true);
    searchHelper(q)
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setBusy(false));
  }, [q]);
  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setQ(text.trim());
        }}
        className="flex flex-col gap-3 sm:flex-row"
      >
        <input className={INPUT} value={text} onChange={(e) => setText(e.target.value)} placeholder="SCLR code, name, phone, email, batch or course" />
        <button type="submit" className={BTN_MAIN}>
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Search className="h-5 w-5" />} Find
        </button>
      </form>
      {!q && (
        <div className="rounded-2xl bg-white p-5 text-lg text-slate-700 dark:bg-slate-900 dark:text-slate-300">
          <p className="mb-2 font-bold">You can type any of these:</p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              SCLR code: <b>SCLR045</b>, <b>sclr 45</b> or just <b>45</b>
            </li>
            <li>
              Name, even with a spelling mistake: <b>varun</b>, <b>sakshm</b>
            </li>
            <li>
              Phone, with or without +91: <b>+91 98765 43210</b>
            </li>
            <li>Email, batch code, course or trainer name</li>
            <li>
              A question: <b>how do I change batch</b>
            </li>
          </ul>
        </div>
      )}
      {data && <HelperResults data={data} />}
    </div>
  );
};

// ------------------------------------------------------------------------------------------------
// The Helper page
// ------------------------------------------------------------------------------------------------

const TABS = [
  { key: 'find', label: 'Find a student', icon: Search },
  { key: 'paste', label: 'Paste a message', icon: ClipboardPaste },
  { key: 'today', label: "Today's work", icon: ListChecks },
  { key: 'help', label: 'How do I…?', icon: HelpCircle },
  { key: 'history', label: 'History', icon: History },
];

export const AdminHelper: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const tab = params.get('tab') || (q ? 'find' : 'today');
  const setTab = (t: string) => setParams(t === 'find' && q ? { tab: t, q } : { tab: t });

  return (
    <div className="space-y-5 pb-10">
      <div>
        <h1 className="text-3xl font-bold">Helper</h1>
        <p className="text-lg text-slate-600 dark:text-slate-300">Find any student, see everything about them, and do the common jobs from one place.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`${BTN} ${tab === t.key ? 'bg-brand-600 text-white' : 'border-2 border-slate-300 bg-white text-slate-800 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'}`}
            >
              <Icon className="h-5 w-5" /> {t.label}
            </button>
          );
        })}
      </div>
      {tab === 'find' && <FindTab q={q} setQ={(v) => setParams(v ? { tab: 'find', q: v } : { tab: 'find' })} />}
      {tab === 'paste' && <PasteTab />}
      {tab === 'today' && <TodayTab />}
      {tab === 'help' && <HelpTab topic={params.get('topic') || undefined} />}
      {tab === 'history' && <HistoryTab />}
    </div>
  );
};

export default AdminHelper;
