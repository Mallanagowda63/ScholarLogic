import { Router, Response } from 'express';
import { sendLoginEmail } from '../services/loginEmail';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { authenticateUser, authorizeRoles, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../middleware/errorHandler';
import { env } from '../config/env';
import { Student } from '../models/Student';
import { User } from '../models/User';
import { AuditLog } from '../models/AuditLog';
import { HelperLog } from '../models/HelperLog';
import { ProfilePhoto } from '../models/ProfilePhoto';
import { TrackCourse } from '../models/tracking/TrackCourse';
import { Batch } from '../models/tracking/Batch';
import { Subject } from '../models/tracking/Subject';
import { StudentBatchAllocation, ACTIVE_ALLOCATION_STATUSES } from '../models/tracking/StudentBatchAllocation';
import { StudentRegistration } from '../models/StudentRegistration';
import { IdCardSubmission } from '../models/IdCardSubmission';
import { BiometricPunch, BiometricDevice } from '../models/BiometricPunch';
import { OnlineAttendance } from '../models/OnlineAttendance';
import { ExamAttempt } from '../models/ExamAttempt';
import { OfflineTest } from '../models/OfflineTest';
import { Certificate } from '../models/Certificate';
import { Application } from '../models/Application';
import { Resume } from '../models/Resume';
import { Exam } from '../models/Exam';
import { Job } from '../models/Job';
import '../models/Course';
import { openPassword, sealPassword } from '../utils/credentialVault';
import { isPlaceholderEmail, effectiveBatchStatus, loadJourneyContext, buildJourney } from '../services/trackingService';
import { emailService } from '../services/emailService';
import { sendIdCardFormEmail } from '../services/studentUpdateEmail';
import { createStudentFrom, sendLoginFor } from '../services/idCardFormService';
import { applyPhotoToStudent } from '../services/formPhotoService';
import { allocateStudent, changeTrainingStatus, reallocate, setAllocationStatus, setSubjectStatus, updateTrackedStudent } from '../controllers/trackingController';
import { verifyRegistration } from '../controllers/registrationController';
import {
  factsFromMessage,
  howToFor,
  HOW_TO,
  looksLikeEmail,
  looksLikeQuestion,
  questionFrom,
  QuestionId,
  nameScore,
  nameWords,
  phoneDigits,
  phoneFrom,
  sclrCodeFrom,
  sclrNumber,
} from '../services/helperText';

/**
 * Admin Helper: one search box for everything, a student "everything" card with quick buttons, a paste box
 * for WhatsApp messages, and today's work. Plain search and fixed rules only: no AI, no outside service.
 * Changes go through the same controllers and services the other admin pages use, and every change is
 * written to HelperLog (before → after). Nothing can be deleted from here.
 */
const router = Router();
// Every route, reads and changes alike, checks for an admin login on the server
router.use(authenticateUser, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

const isSclr = (c?: string | null) => /^SCLR\d+$/i.test(String(c || ''));
const codeOf = (s: any) => [s.biometricId, s.studentId].find(isSclr) || s.studentId || '';
const realEmail = (e?: string) => (e && !isPlaceholderEmail(e) ? e : '');
const siteUrl = () => (/localhost|127\.0\.0\.1/.test(env.FRONTEND_URL) ? 'https://scholarlogiclms.in' : env.FRONTEND_URL);
const todayIST = () => new Date(Date.now() + env.BIOMETRIC_TZ_OFFSET_MINUTES * 60000).toISOString().slice(0, 10);
const daysAgoIST = (n: number) => new Date(Date.now() + env.BIOMETRIC_TZ_OFFSET_MINUTES * 60000 - n * 86400000).toISOString().slice(0, 10);
const oid = (v: unknown, what: string) => {
  if (!mongoose.isValidObjectId(String(v || ''))) throw new AppError(`Choose a ${what}`, 400, 'INVALID_ID');
  return new mongoose.Types.ObjectId(String(v));
};

// ------------------------------------------------------------------------------------------------
// Loading students
// ------------------------------------------------------------------------------------------------

const STUDENT_FIELDS = 'studentId biometricId phone enrollment userId loginSharedAt createdAt';

/** Every student with the few fields search needs (a few hundred, so matching is done here, not in Mongo).
 * No avatarUrl here: some are large pictures stored as text, so they are fetched only for the students shown. */
const fetchAll = (): Promise<any[]> =>
  Student.find({})
    .select(STUDENT_FIELDS)
    .populate('userId', 'fullName email isActive lastLoginAt refreshToken')
    .populate('enrollment.courseId', 'name')
    .lean()
    .exec(); // a real Promise: the kept list is awaited many times

// The list is kept for a short while so each search answers at once. Older than FRESH_MS: answered from the
// kept list while a new one loads in the background. Older than MAX_MS (or after a change here): loaded again first.
const FRESH_MS = 30_000;
const MAX_MS = 5 * 60_000;
let allCache: { at: number; data: Promise<any[]> } | null = null;
let refreshing = false;
const loadAll = (): Promise<any[]> => {
  const age = allCache ? Date.now() - allCache.at : Infinity;
  if (allCache && age < FRESH_MS) return allCache.data;
  if (allCache && age < MAX_MS) {
    if (!refreshing) {
      refreshing = true;
      const next = fetchAll();
      next
        .then(() => (allCache = { at: Date.now(), data: next }))
        .catch(() => undefined)
        .finally(() => (refreshing = false));
    }
    return allCache.data;
  }
  const data = fetchAll();
  allCache = { at: Date.now(), data };
  data.catch(() => (allCache = null));
  return data;
};
/** A change made here must show at once: drop the kept lists */
const forgetLists = () => {
  allCache = null;
  todayCache = null;
  needsBatchCache = null;
};

/**
 * "Needs a batch": the class sheet said attending, the subject's planned days are over, and there is no real
 * batch seat (same rule as the course journey). Kept 60 s. Map: student id → the subject that is over.
 */
type PlanOver = { subjectId: string; subject: string; plannedEnd: Date | null; note: string };
let needsBatchCache: { at: number; data: Promise<Map<string, PlanOver>> } | null = null;
async function loadNeedsBatch(): Promise<Map<string, PlanOver>> {
  const students: any[] = await Student.find({ 'sheetStatuses.status': { $in: ['ATTENDING', 'RE_ATTENDING'] }, 'enrollment.status': { $ne: 'DROPPED' } })
    .select('enrollment sheetStatuses createdAt')
    .lean();
  const out = new Map<string, PlanOver>();
  if (!students.length) return out;
  const ctx = await loadJourneyContext(students.map((s) => s._id));
  for (const st of students) {
    const cur: any = buildJourney(st, ctx).current;
    if (cur?.sheetNote?.planOver) out.set(String(st._id), { subjectId: String(cur.subjectId), subject: cur.name, plannedEnd: cur.sheetNote.plannedEnd || null, note: String(cur.sheetNote.raw || '').split(/\r?\n/)[0] });
  }
  return out;
}
function needsBatch(): Promise<Map<string, PlanOver>> {
  if (!needsBatchCache || Date.now() - needsBatchCache.at > 60_000) {
    const data = loadNeedsBatch();
    needsBatchCache = { at: Date.now(), data };
    data.catch(() => (needsBatchCache = null));
  }
  return needsBatchCache.data;
}
let todayCache: { at: number; data: Promise<any> } | null = null;

const loginStatus = (s: any) => {
  const u = s.userId || {};
  if (!u._id) return { key: 'NO_LOGIN', text: 'No login account' };
  if (u.isActive === false) return { key: 'OFF', text: 'Login switched off' };
  if (u.lastLoginAt || u.refreshToken) return { key: 'USED', text: 'Has logged in' };
  if (s.loginSharedAt) return { key: 'SENT', text: 'Login sent, not used yet' };
  return { key: 'NEVER', text: 'Never logged in' };
};

/** One student as a result card: photo, SCLR code, name, course, batches, status and login status */
async function summaries(students: any[]) {
  if (!students.length) return [];
  const ids = students.map((s) => s._id);
  const userIds = students.map((s) => s.userId?._id).filter(Boolean);
  const [photos, avatars, allocations] = await Promise.all([
    ProfilePhoto.find({ userId: { $in: userIds } }).select('userId').lean(),
    User.find({ _id: { $in: userIds }, avatarUrl: { $nin: ['', null] } }).select('avatarUrl').lean(),
    StudentBatchAllocation.find({ studentId: { $in: ids }, status: { $in: ACTIVE_ALLOCATION_STATUSES } })
      .select('studentId batchId')
      .populate('batchId', 'batchCode timing')
      .lean(),
  ]);
  const hasPhoto = new Set(photos.map((p) => String(p.userId)));
  const avatarOf = new Map((avatars as any[]).map((u) => [String(u._id), String(u.avatarUrl || '')]));
  return students.map((s) => {
    const u = s.userId || {};
    const url = u.avatarUrl || avatarOf.get(String(u._id)) || '';
    const avatar = url && !/unsplash/.test(url) ? url : '';
    return {
      _id: String(s._id),
      code: codeOf(s),
      studentId: s.studentId,
      fullName: u.fullName || '(no name)',
      phone: s.phone || '',
      email: realEmail(u.email),
      course: s.enrollment?.courseId?.name || '',
      status: s.enrollment?.status || 'ACTIVE',
      mode: s.enrollment?.mode || '',
      batches: allocations
        .filter((a: any) => String(a.studentId) === String(s._id) && a.batchId)
        .map((a: any) => ({ code: a.batchId.batchCode, timing: a.batchId.timing || '' })),
      photoUrl: u._id && hasPhoto.has(String(u._id)) ? `/api/auth/photo/${u._id}` : avatar,
      login: loginStatus(s),
    };
  });
}

const byCode = (all: any[], code: string) => {
  const n = sclrNumber(code);
  return all.filter((s) => [s.biometricId, s.studentId].some((c) => (n !== null ? sclrNumber(c) === n : String(c || '').toUpperCase() === code)));
};
const byPhone = (all: any[], digits: string) => all.filter((s) => digits.length >= 5 && phoneDigits(s.phone).includes(digits));
const byEmail = (all: any[], q: string) => {
  const e = q.trim().toLowerCase();
  return all.filter((s) => realEmail(s.userId?.email).toLowerCase().includes(e));
};
/** Closest names first; only reasonable matches */
const byName = (all: any[], q: string, limit = 20) =>
  all
    .map((s) => ({ s, score: nameScore(q, s.userId?.fullName || '') }))
    .filter((x) => x.score < Infinity)
    .sort((a, b) => a.score - b.score || String(a.s.userId?.fullName).localeCompare(String(b.s.userId?.fullName)))
    .slice(0, limit)
    .map((x) => x.s);

/** Students for what was typed in the box: code, phone, email or (misspelled) name */
export function findStudentsFor(all: any[], q: string): { how: string; students: any[] } {
  const text = q.trim();
  const code = sclrCodeFrom(text);
  if (code) {
    const hit = byCode(all, code);
    if (hit.length) return { how: `SCLR code ${code}`, students: hit };
  }
  // Student ID in another format (SL-2026-00001)
  const exact = all.filter((s) => [s.studentId, s.biometricId].some((c) => c && String(c).toUpperCase() === text.toUpperCase().replace(/\s+/g, '')));
  if (exact.length) return { how: 'Student ID', students: exact };
  const phone = phoneFrom(text);
  if (phone) return { how: `phone ${phone}`, students: byPhone(all, phone) };
  const digits = text.replace(/[\s\-+()]/g, '');
  if (/^\d{5,}$/.test(digits)) return { how: 'part of a phone number', students: byPhone(all, digits.length > 10 ? digits.slice(-10) : digits) };
  if (looksLikeEmail(text) || text.includes('@')) return { how: 'email', students: byEmail(all, text) };
  if (code) return { how: `SCLR code ${code}`, students: [] };
  return { how: 'name', students: byName(all, text) };
}

// ------------------------------------------------------------------------------------------------
// 1. One search box finds everything
// ------------------------------------------------------------------------------------------------

const squashCode = (s: string) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const textScore = (q: string, text: string) => {
  const t = String(text || '').toLowerCase();
  const query = q.toLowerCase().trim();
  if (!query || !t) return Infinity;
  if (t === query) return 0;
  if (t.startsWith(query)) return 0.3;
  if (t.includes(query)) return 0.6;
  return nameScore(query, t);
};

router.get(
  '/search',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (!q) return res.json({ success: true, data: { q, how: '', students: [], batches: [], courses: [], staff: [], help: [] } });

    const all = await loadAll();
    // A question ("how many did login yet") gets an answer instead of a name search
    const ans = await answerQuestion(q, all);
    if (ans || looksLikeQuestion(q)) {
      const found = ans ? { how: '', students: [] as any[] } : findStudentsFor(all, q);
      const a = ans || (found.students.length ? null : UNKNOWN_ANSWER);
      const { students: _s, rows, ...rest } = (a || {}) as Answer;
      return res.json({
        success: true,
        data: {
          q,
          how: found.how,
          answer: a ? { ...rest, hasList: !!_s || !!rows?.length } : null,
          students: await summaries(found.students.slice(0, 20)),
          totalStudents: found.students.length,
          batches: [],
          courses: [],
          staff: [],
          help: howToFor(q),
        },
      });
    }
    const found = findStudentsFor(all, q);
    const looksLikeId = !!sclrCodeFrom(q) || /\d{5,}/.test(q) || q.includes('@');

    let batches: any[] = [];
    let courses: any[] = [];
    let staff: any[] = [];
    if (!looksLikeId && q.length >= 2) {
      const [allBatches, allCourses, allStaff] = await Promise.all([
        Batch.find({}).select('batchCode subjectId trainerId timing mode status startDate expectedEndDate capacity').populate('subjectId', 'name').populate('trainerId', 'fullName').lean(),
        TrackCourse.find({}).select('name code isActive subjects').lean(),
        User.find({ role: { $ne: 'STUDENT' } }).select('fullName email role isActive').lean(),
      ]);
      const qc = squashCode(q);
      batches = allBatches
        .map((b: any) => ({
          b,
          score: Math.min(
            qc.length >= 2 && squashCode(b.batchCode).includes(qc) ? (squashCode(b.batchCode) === qc ? 0 : 0.2) : Infinity,
            textScore(q, b.subjectId?.name || ''),
            textScore(q, b.trainerId?.fullName || '') + 0.5
          ),
        }))
        .filter((x) => x.score < Infinity)
        .sort((a, b) => a.score - b.score)
        .slice(0, 10)
        .map(({ b }) => ({
          _id: String(b._id),
          batchCode: b.batchCode,
          subject: b.subjectId?.name || '',
          trainer: b.trainerId?.fullName || '',
          timing: b.timing,
          mode: b.mode,
          status: effectiveBatchStatus(b),
        }));
      courses = allCourses
        .map((c: any) => ({ c, score: Math.min(textScore(q, c.name), squashCode(c.code) === qc ? 0 : Infinity) }))
        .filter((x) => x.score < Infinity)
        .sort((a, b) => a.score - b.score)
        .slice(0, 10)
        .map(({ c }) => ({ _id: String(c._id), name: c.name, code: c.code, subjects: (c.subjects || []).length, isActive: c.isActive !== false }));
      staff = allStaff
        .map((u: any) => ({ u, score: Math.min(nameScore(q, u.fullName), u.email?.toLowerCase().startsWith(q.toLowerCase()) ? 0.5 : Infinity) }))
        .filter((x) => x.score < Infinity)
        .sort((a, b) => a.score - b.score)
        .slice(0, 10)
        .map(({ u }) => ({ _id: String(u._id), fullName: u.fullName, email: u.email, role: u.role, isActive: u.isActive !== false }));
    }

    res.json({
      success: true,
      data: {
        q,
        how: found.how,
        students: await summaries(found.students.slice(0, 20)),
        totalStudents: found.students.length,
        batches,
        courses,
        staff,
        help: howToFor(q),
      },
    });
  })
);

router.get('/how-to', (_req, res) => {
  res.json({ success: true, data: { topics: HOW_TO } });
});

// ------------------------------------------------------------------------------------------------
// Questions about the LMS: "how many did login yet", "running batches", "full details of the LMS".
// Fixed rules (helperText.questionFrom) answered from the database. Anything else: ScholarLogic only.
// ------------------------------------------------------------------------------------------------

interface AnswerRow {
  title: string;
  sub: string;
  path?: string;
}
interface Answer {
  id: QuestionId | 'UNKNOWN';
  title: string;
  text: string;
  count: number | null;
  lines?: string[];
  link?: { path: string; label: string };
  students?: any[]; // raw student docs; turned into cards only for the list
  rows?: AnswerRow[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmtDay = (d?: Date | string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

async function activeAllocationsByStudent() {
  const allocs: any[] = await StudentBatchAllocation.find({ status: { $in: ACTIVE_ALLOCATION_STATUSES } }).select('studentId batchId').lean();
  return allocs;
}

async function batchRows(filter: (status: string) => boolean) {
  const [batches, seats] = await Promise.all([
    Batch.find({}).select('batchCode subjectId trainerId timing mode capacity status startDate expectedEndDate').populate('subjectId', 'name').populate('trainerId', 'fullName').sort({ startDate: -1 }).lean(),
    StudentBatchAllocation.aggregate([{ $match: { status: { $in: ACTIVE_ALLOCATION_STATUSES } } }, { $group: { _id: '$batchId', n: { $sum: 1 } } }]),
  ]);
  const taken = new Map(seats.map((x: any) => [String(x._id), x.n]));
  return (batches as any[])
    .map((b) => ({ b, st: effectiveBatchStatus(b) as string }))
    .filter((x) => filter(x.st))
    .map(({ b, st }) => ({
      title: `${b.batchCode} · ${b.subjectId?.name || ''}`,
      sub: `${b.timing} · ${String(b.mode).toLowerCase()} · ${b.trainerId?.fullName || 'no trainer'} · ${taken.get(String(b._id)) || 0}/${b.capacity} students · ${st.toLowerCase()} · from ${fmtDay(b.startDate)}`,
      path: `/admin/batches/${b._id}`,
    }));
}

async function presentTodayIds() {
  const today = todayIST();
  const [p, o] = await Promise.all([BiometricPunch.distinct('studentId', { localDate: today, studentId: { $ne: null } }), OnlineAttendance.distinct('studentId', { localDate: today })]);
  return new Set([...p, ...o].map(String));
}

export async function answerQuestion(text: string, all: any[]): Promise<Answer | null> {
  const qq = questionFrom(text);
  if (!qq) return null;
  const total = all.length;
  const keyOf = (s: any) => loginStatus(s).key;
  const pick = (id: QuestionId, title: string, students: any[], sentence: (n: number) => string, extra: Partial<Answer> = {}): Answer => ({ id, title, count: students.length, text: sentence(students.length), students, ...extra });
  const statusIs = (st: string) => all.filter((s) => (s.enrollment?.status || 'ACTIVE') === st);

  switch (qq.id) {
    case 'LOGGED_IN': {
      const used = all.filter((s) => keyOf(s) === 'USED');
      return pick('LOGGED_IN', 'Students who have logged in', used, (n) => `${n} of ${total} students have logged in. ${total - n} have not logged in yet.`, {
        lines: [`Logged in: ${n2(used.length)}`, `Login sent, not used yet: ${n2(all.filter((s) => keyOf(s) === 'SENT').length)}`, `Login never sent: ${n2(all.filter((s) => keyOf(s) === 'NEVER').length)}`, `Login switched off: ${n2(all.filter((s) => keyOf(s) === 'OFF').length)}`],
      });
    }
    case 'NOT_LOGGED_IN': {
      const not = all.filter((s) => ['NEVER', 'SENT'].includes(keyOf(s)));
      const sent = not.filter((s) => keyOf(s) === 'SENT').length;
      return pick('NOT_LOGGED_IN', 'Students who have not logged in yet', not, (n) => `${n} of ${total} students have not logged in yet. ${sent} of them were sent the login; ${n - sent} were never sent it.`, {
        link: { path: '/admin/student-logins', label: 'Open Student Login & ID Card' },
      });
    }
    case 'LOGIN_SENT_NOT_USED':
      return pick('LOGIN_SENT_NOT_USED', 'Login sent, but not used yet', all.filter((s) => keyOf(s) === 'SENT'), (n) => `${plural(n, 'student')} got the login but have not logged in yet.`);
    case 'LOGIN_NOT_SENT':
      return pick('LOGIN_NOT_SENT', 'Login never sent', all.filter((s) => keyOf(s) === 'NEVER'), (n) => `${plural(n, 'student')} have never been sent their login and have not logged in.`, {
        link: { path: '/admin/student-logins', label: 'Open Student Login & ID Card' },
      });
    case 'LOGIN_OFF':
      return pick('LOGIN_OFF', 'Login switched off', all.filter((s) => keyOf(s) === 'OFF'), (n) => `${plural(n, 'student')} have their login switched off.`);
    case 'ABSENT_TODAY': {
      const absent = await absentToday();
      return pick('ABSENT_TODAY', 'Absent today', absent, (n) => `${plural(n, 'student')} in a running batch have no eSSL punch or online check-in today (${todayIST()}).`);
    }
    case 'PRESENT_TODAY': {
      const ids = await presentTodayIds();
      return pick('PRESENT_TODAY', 'Present today', all.filter((s) => ids.has(String(s._id))), (n) => `${plural(n, 'student')} have an eSSL punch or online check-in today (${todayIST()}).`);
    }
    case 'NO_COURSE':
      return pick('NO_COURSE', 'Students with no course', all.filter((s) => !s.enrollment?.courseId), (n) => `${plural(n, 'student')} have no course yet.`, { link: { path: '/admin/students?course=none', label: 'Open on Students page' } });
    case 'NO_EMAIL':
      return pick('NO_EMAIL', 'Students with no email', all.filter((s) => !realEmail(s.userId?.email)), (n) => `${plural(n, 'student')} have no email, so their login cannot be emailed.`);
    case 'NO_PHONE':
      return pick('NO_PHONE', 'Students with no phone', all.filter((s) => phoneDigits(s.phone).length < 10), (n) => `${plural(n, 'student')} have no proper phone number.`);
    case 'NO_ID_CARD':
      return pick('NO_ID_CARD', 'Students without an SCLR ID card', all.filter((s) => !isSclr(codeOf(s))), (n) => `${plural(n, 'student')} have no SCLR ID card code yet.`, { link: { path: '/admin/id-card-form', label: 'Open ID Card Form' } });
    case 'NEEDS_BATCH': {
      const over = await needsBatch();
      const list = all.filter((s) => over.has(String(s._id)));
      const bySubject: Record<string, number> = {};
      list.forEach((s) => {
        const k = over.get(String(s._id))!.subject;
        bySubject[k] = (bySubject[k] || 0) + 1;
      });
      return pick('NEEDS_BATCH', 'Needs a batch (class sheet, planned time over)', list, (n) => `${plural(n, 'student')} were attending a subject by the class sheet, its planned time is over, and they are not in a real batch. Put them in a batch, or mark the subject completed.`, {
        lines: Object.entries(bySubject).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n2(n)}`),
        link: { path: '/admin/students?needs=batch', label: 'Open on Students page' },
      });
    }
    case 'NO_BATCH': {
      const inBatch = new Set((await activeAllocationsByStudent()).map((a) => String(a.studentId)));
      const list = all.filter((s) => !inBatch.has(String(s._id)) && ['ACTIVE', 'REJOINED'].includes(s.enrollment?.status || 'ACTIVE'));
      return pick('NO_BATCH', 'Active students not in any batch', list, (n) => `${plural(n, 'active student')} are not in any batch right now.`, { link: { path: '/admin/next-allocations', label: 'Open Next Allocations' } });
    }
    case 'ASSIGNED_NOT_ATTENDING':
      return pick('ASSIGNED_NOT_ATTENDING', 'Assigned, not attending', statusIs('ASSIGNED_NOT_ATTENDING'), (n) => `${plural(n, 'student')} have a course or batch but are not attending.`, {
        link: { path: '/admin/students?status=ASSIGNED_NOT_ATTENDING', label: 'Open on Students page' },
      });
    case 'ON_HOLD':
      return pick('ON_HOLD', 'On hold', statusIs('ON_HOLD'), (n) => `${plural(n, 'student')} are on hold.`, { link: { path: '/admin/students?status=ON_HOLD', label: 'Open on Students page' } });
    case 'DROPPED':
      return pick('DROPPED', 'Dropped', statusIs('DROPPED'), (n) => `${plural(n, 'student')} have dropped.`, { link: { path: '/admin/students?status=DROPPED', label: 'Open on Students page' } });
    case 'REJOINED':
      return pick('REJOINED', 'Rejoined', statusIs('REJOINED'), (n) => `${plural(n, 'student')} have rejoined.`);
    case 'ACTIVE':
      return pick('ACTIVE', 'Active students', statusIs('ACTIVE'), (n) => `${n} of ${total} students are active.`);
    case 'ONLINE':
      return pick('ONLINE', 'Online students', all.filter((s) => s.enrollment?.mode === 'ONLINE'), (n) => `${plural(n, 'student')} study online.`);
    case 'OFFLINE':
      return pick('OFFLINE', 'Offline (classroom) students', all.filter((s) => (s.enrollment?.mode || 'OFFLINE') === 'OFFLINE'), (n) => `${plural(n, 'student')} come to the classroom.`);
    case 'TOTAL': {
      const c = (st: string) => statusIs(st).length;
      return pick('TOTAL', 'All students', all, (n) => `There are ${n} students in ScholarLogic.`, {
        lines: [`Active: ${c('ACTIVE')}`, `Rejoined: ${c('REJOINED')}`, `Assigned, not attending: ${c('ASSIGNED_NOT_ATTENDING')}`, `On hold: ${c('ON_HOLD')}`, `Dropped: ${c('DROPPED')}`, `No course yet: ${all.filter((s) => !s.enrollment?.courseId).length}`],
      });
    }
    case 'IN_COURSE_OR_BATCH': {
      const arg = qq.arg || '';
      const qc = squashCode(arg);
      const batches: any[] = await Batch.find({}).select('batchCode').lean();
      const batch = batches.find((b) => squashCode(b.batchCode) === qc) || (qc.length >= 3 ? batches.find((b) => squashCode(b.batchCode).includes(qc)) : null);
      if (batch) {
        const ids = new Set((await StudentBatchAllocation.find({ batchId: batch._id, status: { $in: ACTIVE_ALLOCATION_STATUSES } }).select('studentId').lean()).map((a: any) => String(a.studentId)));
        return pick('IN_COURSE_OR_BATCH', `Students in batch ${batch.batchCode}`, all.filter((s) => ids.has(String(s._id))), (n) => `${plural(n, 'student')} are in batch ${batch.batchCode} now.`, { link: { path: `/admin/batches/${batch._id}`, label: `Open batch ${batch.batchCode}` } });
      }
      const courses: any[] = await TrackCourse.find({}).select('name code').lean();
      const best = courses
        .map((c) => ({ c, score: Math.min(textScore(arg, c.name), squashCode(c.code) === qc ? 0 : Infinity) }))
        .filter((x) => x.score < Infinity)
        .sort((a, b) => a.score - b.score)[0];
      if (best) {
        const list = all.filter((s) => String(s.enrollment?.courseId?._id || '') === String(best.c._id));
        const c = (st: string) => list.filter((s) => (s.enrollment?.status || 'ACTIVE') === st).length;
        return pick('IN_COURSE_OR_BATCH', `Students in ${best.c.name}`, list, (n) => `${plural(n, 'student')} are in ${best.c.name}.`, {
          lines: [`Active: ${c('ACTIVE') + c('REJOINED')}`, `Assigned, not attending: ${c('ASSIGNED_NOT_ATTENDING')}`, `On hold: ${c('ON_HOLD')}`, `Dropped: ${c('DROPPED')}`],
        });
      }
      return { id: 'IN_COURSE_OR_BATCH', title: 'Not found', count: null, text: `I could not find a course or batch called "${arg}". Try the batch code (like PY-B01) or the course name.` };
    }
    case 'REG_PENDING': {
      const regs: any[] = await StudentRegistration.find({ verificationStatus: 'PENDING' }).select('fullName phone email submittedAt').sort({ submittedAt: -1 }).lean();
      return { id: 'REG_PENDING', title: 'Registrations waiting for verify', count: regs.length, text: `${plural(regs.length, 'registration')} are waiting to be verified.`, rows: regs.map((r) => ({ title: r.fullName, sub: `${r.phone} · ${r.email} · sent ${fmtDay(r.submittedAt)}`, path: '/admin/registrations' })), link: { path: '/admin/registrations', label: 'Open New Registrations' } };
    }
    case 'ID_CARD_WAITING': {
      const subs: any[] = await IdCardSubmission.find({ status: { $in: ['NEEDS_REVIEW', 'EMAIL_FAILED'] } }).select('name phone idCardCode form submittedAt status').sort({ submittedAt: -1 }).lean();
      return { id: 'ID_CARD_WAITING', title: 'ID card forms waiting', count: subs.length, text: `${plural(subs.length, 'ID card form answer')} need a check.`, rows: subs.map((x) => ({ title: x.name || '(no name)', sub: `${x.form === 'NEW_STUDENT' ? 'New student' : 'Student info'} · ${x.phone} · card ${x.idCardCode || '—'} · ${String(x.status).replace(/_/g, ' ').toLowerCase()} · ${fmtDay(x.submittedAt)}`, path: '/admin/id-card-form' })), link: { path: '/admin/id-card-form', label: 'Open ID Card Form' } };
    }
    case 'COURSES': {
      const courses: any[] = await TrackCourse.find({}).select('name code isActive subjects').sort({ name: 1 }).lean();
      const count = (id: string) => all.filter((s) => String(s.enrollment?.courseId?._id || '') === id).length;
      return { id: 'COURSES', title: 'Courses', count: courses.length, text: `ScholarLogic has ${plural(courses.length, 'course')}.`, rows: courses.map((c) => ({ title: `${c.name}${c.isActive === false ? ' (not active)' : ''}`, sub: `${c.code} · ${plural((c.subjects || []).length, 'subject')} · ${plural(count(String(c._id)), 'student')}`, path: '/admin/courses' })), link: { path: '/admin/courses', label: 'Open Courses' } };
    }
    case 'BATCHES_RUNNING': {
      const rows = await batchRows((st) => ['RUNNING', 'DELAYED'].includes(st));
      return { id: 'BATCHES_RUNNING', title: 'Running batches', count: rows.length, text: `${plural(rows.length, 'batch', 'batches')} are running now.`, rows, link: { path: '/admin/batches', label: 'Open Batches' } };
    }
    case 'BATCHES_UPCOMING': {
      const rows = await batchRows((st) => st === 'UPCOMING');
      return { id: 'BATCHES_UPCOMING', title: 'Upcoming batches', count: rows.length, text: `${plural(rows.length, 'batch', 'batches')} are starting soon.`, rows, link: { path: '/admin/batches', label: 'Open Batches' } };
    }
    case 'BATCHES': {
      const rows = await batchRows(() => true);
      return { id: 'BATCHES', title: 'All batches', count: rows.length, text: `There are ${plural(rows.length, 'batch', 'batches')} in total.`, rows, link: { path: '/admin/batches', label: 'Open Batches' } };
    }
    case 'TRAINERS': {
      const [trainers, batches] = await Promise.all([User.find({ role: 'TRAINER' }).select('fullName email isActive').sort({ fullName: 1 }).lean(), Batch.find({}).select('trainerId status expectedEndDate').lean()]);
      const running = (id: string) => (batches as any[]).filter((b) => String(b.trainerId || '') === id && ['RUNNING', 'DELAYED'].includes(effectiveBatchStatus(b))).length;
      return { id: 'TRAINERS', title: 'Trainers', count: trainers.length, text: `There are ${plural(trainers.length, 'trainer')}.`, rows: (trainers as any[]).map((t) => ({ title: `${t.fullName}${t.isActive === false ? ' (access off)' : ''}`, sub: `${t.email} · ${plural(running(String(t._id)), 'running batch', 'running batches')}`, path: '/admin/trainers' })), link: { path: '/admin/trainers', label: 'Open Trainers' } };
    }
    case 'STAFF': {
      const staff: any[] = await User.find({ role: { $in: ['ADMIN', 'SUPER_ADMIN', 'PLACEMENT_MANAGER'] } }).select('fullName email role isActive').sort({ fullName: 1 }).lean();
      return { id: 'STAFF', title: 'Staff', count: staff.length, text: `There are ${plural(staff.length, 'staff account')} (admins and placement team).`, rows: staff.map((u) => ({ title: `${u.fullName}${u.isActive === false ? ' (access off)' : ''}`, sub: `${String(u.role).replace(/_/g, ' ').toLowerCase()} · ${u.email}`, path: '/admin/staff' })), link: { path: '/admin/staff', label: 'Open Staff Access' } };
    }
    case 'EXAMS': {
      const [exams, attempts] = await Promise.all([
        Exam.find({}).select('title status isPublished startTime').sort({ createdAt: -1 }).lean(),
        ExamAttempt.aggregate([{ $match: { status: { $ne: 'IN_PROGRESS' } } }, { $group: { _id: '$examId', n: { $sum: 1 }, avg: { $avg: '$percentage' } } }]),
      ]);
      const by = new Map(attempts.map((a: any) => [String(a._id), a]));
      return {
        id: 'EXAMS',
        title: 'Exams',
        count: exams.length,
        text: `There are ${plural(exams.length, 'exam')}.`,
        rows: (exams as any[]).map((e) => {
          const a: any = by.get(String(e._id));
          return { title: e.title, sub: `${String(e.status).toLowerCase()}${e.isPublished === false ? ' · not published' : ''} · ${plural(a?.n || 0, 'attempt')}${a?.avg != null ? ` · average ${Math.round(a.avg)}%` : ''}`, path: '/admin/exams' };
        }),
        link: { path: '/admin/exams', label: 'Open Exams' },
      };
    }
    case 'JOBS': {
      const jobs: any[] = await Job.find({ status: 'OPEN' }).select('title location deadline companyId').populate('companyId', 'name').sort({ deadline: 1 }).lean();
      return { id: 'JOBS', title: 'Open jobs', count: jobs.length, text: `${plural(jobs.length, 'job')} are open now.`, rows: jobs.map((j) => ({ title: `${j.title}${j.companyId?.name ? ` · ${j.companyId.name}` : ''}`, sub: `${j.location} · apply by ${fmtDay(j.deadline)}` })) };
    }
    case 'PLACED': {
      const ids = new Set((await Application.find({ status: { $in: ['SELECTED', 'OFFERED', 'JOINED'] } }).select('studentId').lean()).map((a: any) => String(a.studentId)));
      return pick('PLACED', 'Placed / selected students', all.filter((s) => ids.has(String(s._id))), (n) => `${plural(n, 'student')} have been selected, offered or joined a job.`);
    }
    case 'CERTIFICATES': {
      const ids = new Set((await Certificate.find({}).select('studentId').lean()).map((c: any) => String(c.studentId)));
      return pick('CERTIFICATES', 'Students with a certificate', all.filter((s) => ids.has(String(s._id))), (n) => `${plural(n, 'student')} have been given a certificate.`);
    }
    case 'OVERVIEW': {
      const [courses, batches, trainers, regs, idCards, absent, essl, jobs, placed] = await Promise.all([
        TrackCourse.countDocuments({ isActive: { $ne: false } }),
        Batch.find({}).select('status expectedEndDate').lean(),
        User.countDocuments({ role: 'TRAINER', isActive: { $ne: false } }),
        StudentRegistration.countDocuments({ verificationStatus: 'PENDING' }),
        IdCardSubmission.countDocuments({ status: { $in: ['NEEDS_REVIEW', 'EMAIL_FAILED'] } }),
        absentToday(),
        esslStatus(),
        Job.countDocuments({ status: 'OPEN' }),
        Application.distinct('studentId', { status: { $in: ['SELECTED', 'OFFERED', 'JOINED'] } }),
      ]);
      const bs = (batches as any[]).map((b) => effectiveBatchStatus(b) as string);
      const c = (st: string) => statusIs(st).length;
      const used = all.filter((s) => keyOf(s) === 'USED').length;
      return {
        id: 'OVERVIEW',
        title: 'ScholarLogic today',
        count: null,
        text: `Here is the full picture for ${todayIST()}.`,
        lines: [
          `Students: ${total} (active ${c('ACTIVE') + c('REJOINED')}, assigned but not attending ${c('ASSIGNED_NOT_ATTENDING')}, on hold ${c('ON_HOLD')}, dropped ${c('DROPPED')})`,
          `No course yet: ${all.filter((s) => !s.enrollment?.courseId).length}`,
          `Logged in: ${used} · not logged in yet: ${all.filter((s) => ['NEVER', 'SENT'].includes(keyOf(s))).length}`,
          `Courses: ${courses} · trainers: ${trainers}`,
          `Batches: ${bs.filter((x) => ['RUNNING', 'DELAYED'].includes(x)).length} running, ${bs.filter((x) => x === 'UPCOMING').length} upcoming`,
          `Absent today: ${absent.length}`,
          `Waiting: ${regs} registrations, ${idCards} ID card forms`,
          `Placement: ${jobs} open jobs, ${placed.length} students selected or placed`,
          `eSSL last sync: ${essl.lastSyncAt ? new Date(essl.lastSyncAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'never'}${essl.stale ? ' (more than a day ago!)' : ''}`,
        ],
        link: { path: '/admin/dashboard', label: 'Open Dashboard' },
      };
    }
  }
  return null;
}
const n2 = (n: number) => String(n);

const UNKNOWN_ANSWER: Answer = {
  id: 'UNKNOWN',
  title: 'I can help with ScholarLogic only',
  count: null,
  text: 'I did not understand that question. I answer questions about ScholarLogic students, batches, courses, trainers, exams and placements. Try one of these:',
  lines: ['how many did login yet', 'who has not logged in', 'how many absent today', 'who has no course', 'running batches', 'how many students in Cloud Computing', 'list trainers', 'full details of the LMS'],
};

/** The question's answer with its full list (student cards or rows) */
router.get(
  '/answer',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 200);
    const ans = await answerQuestion(q, await loadAll());
    if (!ans) return res.json({ success: true, data: { answer: UNKNOWN_ANSWER } });
    const { students, ...rest } = ans;
    res.json({ success: true, data: { answer: { ...rest, hasList: !!students || !!rest.rows?.length }, students: students ? await summaries(students.slice(0, 500)) : [], rows: rest.rows || [] } });
  })
);

// ------------------------------------------------------------------------------------------------
// 2. Student "everything" card
// ------------------------------------------------------------------------------------------------

/** Registration and ID card form answers that belong to this student: linked to them, or same phone / email */
async function formsFor(student: any) {
  const phone = phoneDigits(student.phone);
  const email = realEmail(student.userId?.email).toLowerCase();
  const regOr: any[] = [{ studentId: student._id }];
  if (student.registrationId) regOr.push({ _id: student.registrationId });
  if (phone.length === 10) regOr.push({ phoneNormalized: phone });
  if (email) regOr.push({ email });
  const [registrations, idCardSubs] = await Promise.all([
    StudentRegistration.find({ $or: regOr }).select('fullName email phone verificationStatus submittedAt courseId studentId').populate('courseId', 'name').sort({ submittedAt: -1 }).limit(10).lean(),
    IdCardSubmission.find({ status: { $ne: 'DELETED' }, $or: [{ studentId: student._id }, ...(email ? [{ email }] : []), ...(phone.length === 10 ? [{ phone: new RegExp(`${phone.split('').join('\\D*')}$`) }] : [])] })
      .select('form name phone email idCardCode status note submittedAt emailedAt loginId studentId')
      .sort({ submittedAt: -1 })
      .limit(10)
      .lean(),
  ]);
  return {
    registrations: registrations.map((r: any) => ({
      _id: String(r._id),
      fullName: r.fullName,
      email: r.email,
      phone: r.phone,
      status: r.verificationStatus,
      submittedAt: r.submittedAt,
      course: r.courseId?.name || '',
      linked: String(r.studentId || '') === String(student._id),
      // Same person by phone/email but linked to someone else: not this student's to verify
      otherStudent: !!r.studentId && String(r.studentId) !== String(student._id),
    })),
    idCardForms: idCardSubs.map((s: any) => ({
      _id: String(s._id),
      form: s.form || 'STUDENT_INFO',
      name: s.name,
      phone: s.phone,
      email: s.email,
      idCardCode: s.idCardCode,
      status: s.status,
      note: s.note,
      submittedAt: s.submittedAt,
      emailedAt: s.emailedAt,
      linked: String(s.studentId || '') === String(student._id),
      otherStudent: !!s.studentId && String(s.studentId) !== String(student._id),
    })),
  };
}

router.get(
  '/students/:id',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const id = oid(req.params.id, 'student');
    const s: any = await Student.findById(id)
      .select(`${STUDENT_FIELDS} cardNumber college degree branch address dateOfBirth gender idCardPending idCardOnMachineAt idCardFormSentAt registrationId registrationSource statusHistory sheetStatuses +loginPassword`)
      .populate('userId', 'fullName email isActive lastLoginAt loginCount refreshToken avatarUrl')
      .populate('enrollment.courseId', 'name code')
      .lean();
    if (!s) throw new AppError('Student not found', 404, 'NOT_FOUND');

    const today = todayIST();
    const from30 = daysAgoIST(30);
    const [summary] = await summaries([s]);
    const [allocations, punchDays, lastPunch, onlineDays, lastOnline, attempts, offline, certificates, applications, resumes, forms] = await Promise.all([
      StudentBatchAllocation.find({ studentId: id })
        .populate({ path: 'batchId', select: 'batchCode timing mode status expectedEndDate trainerId', populate: { path: 'trainerId', select: 'fullName' } })
        .populate('subjectId', 'name')
        .sort({ allocationDate: -1 })
        .lean(),
      BiometricPunch.distinct('localDate', { studentId: id, localDate: { $gte: from30, $lte: today } }),
      BiometricPunch.findOne({ studentId: id }).sort({ punchTime: -1 }).select('punchTime localDate localTime').lean(),
      OnlineAttendance.distinct('localDate', { studentId: id, localDate: { $gte: from30, $lte: today } }),
      OnlineAttendance.findOne({ studentId: id }).sort({ checkedInAt: -1 }).select('checkedInAt localDate topic').lean(),
      ExamAttempt.find({ studentId: id, status: { $ne: 'IN_PROGRESS' } }).populate('examId', 'title').sort({ submitTime: -1 }).limit(10).lean(),
      OfflineTest.find({ 'entries.studentId': id }).select('name date outOf entries').sort({ date: -1 }).limit(10).lean(),
      Certificate.find({ studentId: id }).populate('courseId', 'title').sort({ issueDate: -1 }).lean(),
      Application.find({ studentId: id }).select('status appliedAt').lean(),
      Resume.find({ studentId: id }).select('title isDefault updatedAt pdfUrl').lean(),
      formsFor(s),
    ]);
    const u = s.userId || {};
    const appCounts: Record<string, number> = {};
    for (const a of applications as any[]) appCounts[a.status || 'APPLIED'] = (appCounts[a.status || 'APPLIED'] || 0) + 1;

    res.json({
      success: true,
      data: {
        student: {
          ...summary,
          biometricId: s.biometricId || '',
          cardNumber: s.cardNumber || '',
          college: s.college || '',
          degree: s.degree || '',
          branch: s.branch || '',
          address: s.address || '',
          dateOfBirth: s.dateOfBirth || '',
          gender: s.gender || '',
          joiningDate: s.enrollment?.joiningDate || s.createdAt,
          preferredTiming: s.enrollment?.preferredTiming || '',
          courseId: s.enrollment?.courseId?._id ? String(s.enrollment.courseId._id) : '',
          registrationSource: s.registrationSource || '',
          idCardPending: s.idCardPending?.code ? s.idCardPending : null,
          idCardOnMachineAt: s.idCardOnMachineAt || null,
          idCardFormSentAt: s.idCardFormSentAt || null,
          hasIdCard: [s.studentId, s.biometricId].some((c: any) => /^SCLR\d+$/i.test(String(c || ''))),
          lastStatusChange: (s.statusHistory || []).slice(-1)[0] || null,
        },
        login: {
          loginId: s.biometricId || s.studentId,
          active: u.isActive !== false,
          hasPassword: !!openPassword(s.loginPassword),
          emailOk: !!realEmail(u.email),
          lastLoginAt: u.lastLoginAt || null,
          loginCount: u.loginCount || 0,
          loginSharedAt: s.loginSharedAt || null,
          status: loginStatus(s),
        },
        planOver: await (async () => {
          const cur: any = buildJourney(s, await loadJourneyContext([s._id])).current;
          return cur?.sheetNote?.planOver ? { subjectId: String(cur.subjectId), subject: cur.name, plannedEnd: cur.sheetNote.plannedEnd || null, note: String(cur.sheetNote.raw || '').split(/\r?\n/)[0] } : null;
        })(),
        batches: (allocations as any[]).map((a) => ({
          _id: String(a._id),
          batchId: a.batchId?._id ? String(a.batchId._id) : '',
          batchCode: a.batchId?.batchCode || '(batch removed)',
          subject: a.subjectId?.name || '',
          timing: a.batchId?.timing || '',
          mode: a.batchId?.mode || a.mode,
          trainer: a.batchId?.trainerId?.fullName || '',
          batchStatus: a.batchId ? effectiveBatchStatus(a.batchId) : '',
          status: a.status,
          active: ACTIVE_ALLOCATION_STATUSES.includes(a.status),
          startDate: a.startDate,
          endDate: a.endDate || null,
        })),
        attendance: {
          esslDays30: punchDays.length,
          onlineDays30: onlineDays.length,
          presentToday: punchDays.includes(today) || onlineDays.includes(today),
          lastPunch: lastPunch ? { date: (lastPunch as any).localDate, time: (lastPunch as any).localTime } : null,
          lastOnline: lastOnline ? { date: (lastOnline as any).localDate, topic: (lastOnline as any).topic } : null,
          machineCode: s.biometricId || '',
        },
        exams: [
          ...(attempts as any[]).map((a) => ({ kind: 'ONLINE', title: a.examId?.title || 'Exam', date: a.submitTime || a.startTime, score: a.score ?? null, percentage: a.percentage ?? null, passed: a.passed ?? null })),
          ...(offline as any[]).map((t) => {
            const e = (t.entries || []).find((x: any) => String(x.studentId) === String(id));
            const outOf = e?.outOf || t.outOf;
            return { kind: 'OFFLINE', title: t.name, date: t.date, score: e?.marks ?? null, percentage: outOf ? Math.round(((e?.marks || 0) / outOf) * 100) : null, passed: null };
          }),
        ].sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()),
        certificates: (certificates as any[]).map((c) => ({ certificateId: c.certificateId, course: c.courseId?.title || '', issueDate: c.issueDate, url: c.certificatePdfUrl || c.verificationUrl })),
        placement: { applications: applications.length, byStatus: appCounts },
        resumes: (resumes as any[]).map((r) => ({ title: r.title, isDefault: !!r.isDefault, updatedAt: r.updatedAt })),
        ...forms,
      },
    });
  })
);

/** Courses and open batches for the "change course" and "add to batch" pickers */
router.get(
  '/options',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const [courses, batches, seats] = await Promise.all([
      TrackCourse.find({ isActive: { $ne: false } }).select('name code').sort({ name: 1 }).lean(),
      Batch.find({ status: { $in: ['UPCOMING', 'RUNNING', 'DELAYED'] } })
        .select('batchCode subjectId trainerId timing mode capacity status expectedEndDate startDate')
        .populate('subjectId', 'name')
        .populate('trainerId', 'fullName')
        .sort({ batchCode: 1 })
        .lean(),
      StudentBatchAllocation.aggregate([{ $match: { status: { $in: ACTIVE_ALLOCATION_STATUSES } } }, { $group: { _id: '$batchId', n: { $sum: 1 } } }]),
    ]);
    const taken = new Map(seats.map((x: any) => [String(x._id), x.n]));
    res.json({
      success: true,
      data: {
        courses: courses.map((c: any) => ({ _id: String(c._id), name: c.name, code: c.code })),
        batches: batches.map((b: any) => ({
          _id: String(b._id),
          batchCode: b.batchCode,
          subject: b.subjectId?.name || '',
          subjectId: b.subjectId?._id ? String(b.subjectId._id) : '',
          trainer: b.trainerId?.fullName || '',
          timing: b.timing,
          mode: b.mode,
          status: effectiveBatchStatus(b),
          seatsLeft: Math.max(0, (b.capacity || 0) - (taken.get(String(b._id)) || 0)),
        })),
      },
    });
  })
);

// ------------------------------------------------------------------------------------------------
// 3. Paste a message
// ------------------------------------------------------------------------------------------------

router.post(
  '/parse',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const text = String(req.body?.text || '').slice(0, 5000);
    if (!text.trim()) throw new AppError('Paste the message first', 400, 'MISSING_FIELDS');
    const facts = factsFromMessage(text);
    const all = await loadAll();
    const lookups: { kind: 'CODE' | 'PHONE' | 'EMAIL' | 'NAME'; value: string; ids: string[] }[] = [];
    for (const c of facts.codes) lookups.push({ kind: 'CODE', value: c, ids: byCode(all, c).map((s) => String(s._id)) });
    for (const p of facts.phones) lookups.push({ kind: 'PHONE', value: p, ids: byPhone(all, p).map((s) => String(s._id)) });
    for (const e of facts.emails) lookups.push({ kind: 'EMAIL', value: e, ids: all.filter((s) => realEmail(s.userId?.email).toLowerCase() === e).map((s) => String(s._id)) });
    for (const n of facts.names) {
      // Only close names: the best match and anyone just as close (so two Varuns both show)
      const scored = all.map((s) => ({ s, score: nameScore(n, s.userId?.fullName || '') })).filter((x) => x.score < Infinity).sort((a, b) => a.score - b.score);
      const best = scored[0]?.score ?? Infinity;
      lookups.push({ kind: 'NAME', value: n, ids: scored.filter((x) => x.score <= best + 1).slice(0, 6).map((x) => String(x.s._id)) });
    }
    const ids = [...new Set(lookups.flatMap((l) => l.ids))];
    const students = await summaries(all.filter((s) => ids.includes(String(s._id))));
    // Found by more of the message (code + phone + name) = more likely the right one; never chosen for the admin
    const hits = (id: string) => lookups.filter((l) => l.ids.includes(id)).length;
    students.sort((a, b) => hits(b._id) - hits(a._id));
    res.json({
      success: true,
      data: {
        facts,
        lookups,
        students: students.map((s) => ({ ...s, matchedBy: lookups.filter((l) => l.ids.includes(s._id)).map((l) => `${l.kind.toLowerCase()} ${l.value}`) })),
        needsPick: students.length > 1,
      },
    });
  })
);

// ------------------------------------------------------------------------------------------------
// 4. Today's work
// ------------------------------------------------------------------------------------------------

/** Students who share a name, phone or email: likely the same person twice */
function duplicateGroups(all: any[]) {
  const groups = new Map<string, { reason: string; value: string; ids: Set<string> }>();
  const add = (reason: string, value: string, id: string) => {
    if (!value) return;
    const key = `${reason}:${value}`;
    if (!groups.has(key)) groups.set(key, { reason, value, ids: new Set() });
    groups.get(key)!.ids.add(id);
  };
  for (const s of all) {
    const id = String(s._id);
    const name = nameWords(s.userId?.fullName || '').join(' ');
    if (name.replace(/\s/g, '').length >= 4) add('NAME', name, id);
    const p = phoneDigits(s.phone);
    if (p.length === 10 && !/^(\d)\1+$/.test(p)) add('PHONE', p, id);
    const e = realEmail(s.userId?.email).toLowerCase();
    if (e) add('EMAIL', e, id);
  }
  return [...groups.values()].filter((g) => g.ids.size > 1);
}

async function absentToday() {
  const today = todayIST();
  const active = await StudentBatchAllocation.find({ status: { $in: ACTIVE_ALLOCATION_STATUSES } })
    .select('studentId batchId')
    .populate('batchId', 'status expectedEndDate startDate batchCode')
    .lean();
  const running = new Set(
    (active as any[])
      .filter((a) => a.batchId && ['RUNNING', 'DELAYED'].includes(effectiveBatchStatus(a.batchId)) && new Date(a.batchId.startDate) <= new Date())
      .map((a) => String(a.studentId))
  );
  if (!running.size) return [];
  const ids = [...running].map((x) => new mongoose.Types.ObjectId(x));
  const [punched, online] = await Promise.all([
    BiometricPunch.distinct('studentId', { localDate: today, studentId: { $in: ids } }),
    OnlineAttendance.distinct('studentId', { localDate: today, studentId: { $in: ids } }),
  ]);
  const present = new Set([...punched, ...online].map(String));
  const students = await Student.find({ _id: { $in: ids.filter((x) => !present.has(String(x))) }, 'enrollment.status': { $in: ['ACTIVE', 'REJOINED', 'ASSIGNED_NOT_ATTENDING', null] } })
    .select(STUDENT_FIELDS)
    .populate('userId', 'fullName email isActive lastLoginAt refreshToken')
    .populate('enrollment.courseId', 'name')
    .lean();
  return students;
}

async function esslStatus() {
  const devices: any[] = await BiometricDevice.find({}).select('serialNumber lastSeenAt lastPunchAt lastSyncAt').lean();
  const times = devices.flatMap((d) => [d.lastSyncAt, d.lastPunchAt].filter(Boolean)).map((d) => new Date(d).getTime());
  const last = times.length ? new Date(Math.max(...times)) : null;
  return { lastSyncAt: last, devices: devices.length, stale: !last || Date.now() - last.getTime() > 24 * 3600 * 1000 };
}

router.get(
  '/today',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    if (!todayCache || Date.now() - todayCache.at > 60_000) {
      const data = todayCounts();
      todayCache = { at: Date.now(), data };
      data.catch(() => (todayCache = null));
    }
    res.json({ success: true, data: await todayCache.data });
  })
);

async function todayCounts() {
  {
    const all = await loadAll();
    const [pendingRegistrations, idCardWaiting, absent, essl, over] = await Promise.all([
      StudentRegistration.countDocuments({ verificationStatus: 'PENDING' }),
      IdCardSubmission.countDocuments({ status: { $in: ['NEEDS_REVIEW', 'EMAIL_FAILED'] } }),
      absentToday(),
      esslStatus(),
      needsBatch(),
    ]);
    const noCourse = all.filter((s: any) => !s.enrollment?.courseId).length;
    const dups = duplicateGroups(all);
    return {
      date: todayIST(),
      sunday: new Date(`${todayIST()}T12:00:00Z`).getUTCDay() === 0,
      pendingRegistrations,
      idCardWaiting,
      noCourse,
      duplicates: dups.length,
      absentToday: absent.length,
      needsBatch: over.size,
      essl,
    };
  }
}

// Opened the admin panel: load the student list now, so the first search is quick
router.get('/warm', (_req, res) => {
  void loadAll().catch(() => undefined);
  res.json({ success: true });
});

router.get(
  '/today/duplicates',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const all = await loadAll();
    const groups = duplicateGroups(all);
    const byId = new Map(all.map((s) => [String(s._id), s]));
    const cards = new Map((await summaries(all.filter((s) => groups.some((g) => g.ids.has(String(s._id)))))).map((c) => [c._id, c]));
    res.json({
      success: true,
      data: {
        groups: groups
          .map((g) => ({ reason: g.reason, value: g.value, students: [...g.ids].filter((id) => byId.has(id)).map((id) => cards.get(id)) }))
          .sort((a, b) => a.reason.localeCompare(b.reason) || a.value.localeCompare(b.value)),
      },
    });
  })
);

router.get(
  '/today/absent',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    res.json({ success: true, data: { date: todayIST(), students: await summaries(await absentToday()) } });
  })
);

// ------------------------------------------------------------------------------------------------
// History
// ------------------------------------------------------------------------------------------------

router.get(
  '/history',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const filter: Record<string, unknown> = {};
    if (req.query.studentId && mongoose.isValidObjectId(String(req.query.studentId))) filter.studentId = new mongoose.Types.ObjectId(String(req.query.studentId));
    const logs = await HelperLog.find(filter).sort({ createdAt: -1 }).limit(300).lean();
    res.json({ success: true, data: { logs } });
  })
);

// ------------------------------------------------------------------------------------------------
// Changes. Each one: snapshot before, run the same code the other admin pages use, snapshot after, log.
// ------------------------------------------------------------------------------------------------

async function snapshot(studentId: mongoose.Types.ObjectId) {
  const s: any = await Student.findById(studentId).select('studentId biometricId phone enrollment loginSharedAt userId college degree branch address dateOfBirth gender').populate('userId', 'fullName email isActive').populate('enrollment.courseId', 'name').lean();
  if (!s) return null;
  const allocs = await StudentBatchAllocation.find({ studentId, status: { $in: ACTIVE_ALLOCATION_STATUSES } }).populate('batchId', 'batchCode').lean();
  return {
    code: codeOf(s),
    name: s.userId?.fullName || '',
    phone: s.phone || '',
    email: realEmail(s.userId?.email),
    course: s.enrollment?.courseId?.name || '',
    status: s.enrollment?.status || 'ACTIVE',
    batches: (allocs as any[]).map((a) => a.batchId?.batchCode).filter(Boolean).sort().join(', '),
    loginSentAt: s.loginSharedAt ? new Date(s.loginSharedAt).toISOString() : '',
    timing: s.enrollment?.preferredTiming || '',
    college: s.college || '',
    degree: s.degree || '',
    branch: s.branch || '',
    address: s.address || '',
    dateOfBirth: s.dateOfBirth || '',
    gender: s.gender || '',
  };
}

/** Only what changed, so History reads "phone: 98… → 97…" */
const diff = (before: any, after: any) => {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys({ ...(before || {}), ...(after || {}) })) {
    if (k === 'code') continue;
    if (String(before?.[k] ?? '') !== String(after?.[k] ?? '')) {
      b[k] = before?.[k] ?? '';
      a[k] = after?.[k] ?? '';
    }
  }
  return { b, a };
};

/** Call an existing admin controller (the same one its page uses) with these params and body */
async function runController(handler: (req: AuthRequest, res: Response) => Promise<unknown>, req: AuthRequest, params: Record<string, string>, body: Record<string, unknown>) {
  let payload: any = null;
  let statusCode = 200;
  const fakeReq = Object.assign(Object.create(req), { params, body, query: {} }) as AuthRequest;
  const fakeRes: any = {
    status(code: number) {
      statusCode = code;
      return fakeRes;
    },
    json(p: any) {
      payload = p;
      return fakeRes;
    },
  };
  await handler(fakeReq, fakeRes as Response);
  if (statusCode >= 400) throw new AppError(payload?.message || 'That did not work', statusCode, payload?.code || 'FAILED');
  return payload;
}

type Change = (ctx: { req: AuthRequest; studentId: mongoose.Types.ObjectId; before: any }) => Promise<{ message: string; data?: unknown; logStudentId?: mongoose.Types.ObjectId }>;

/** One change route: admin-only (router), confirmed in the page, logged here whether it works or not */
const change = (action: string, label: string, fn: Change) =>
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const studentId = oid(req.params.id, 'student');
    const before = await snapshot(studentId);
    if (!before) throw new AppError('Student not found', 404, 'NOT_FOUND');
    const who = { userId: req.user?.userId, userName: req.user?.fullName || '', userEmail: req.user?.email || '' };
    try {
      const out = await fn({ req, studentId, before });
      forgetLists();
      const logId = out.logStudentId || studentId;
      const after = (await snapshot(logId)) || before;
      const { b, a } = diff(logId.equals(studentId) ? before : {}, after);
      await HelperLog.create({ ...who, action, label, studentId: logId, studentCode: after.code, studentName: after.name, before: b, after: a, ok: true, message: out.message });
      res.json({ success: true, message: out.message, data: { student: after, ...(out.data ? { result: out.data } : {}) } });
    } catch (err: any) {
      await HelperLog.create({ ...who, action, label, studentId, studentCode: before.code, studentName: before.name, before: {}, after: {}, ok: false, message: String(err?.message || err).slice(0, 500) }).catch(() => undefined);
      throw err instanceof AppError ? err : new AppError(String(err?.message || err), 400, 'FAILED');
    }
  });

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const generatePassword = () => `${Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')}@${crypto.randomInt(10)}`;

// Send / resend the login email: the password already handed out, or a new one when there is none on record
router.post(
  '/students/:id/send-login',
  change('SEND_LOGIN', 'Sent login email', async ({ req, studentId }) => {
    const s: any = await Student.findById(studentId).select('studentId biometricId userId +loginPassword').populate('userId', 'fullName email isActive');
    if (!s?.userId) throw new AppError('This student has no login account', 404, 'NO_LOGIN');
    if (s.userId.isActive === false) throw new AppError('This student\'s login is switched off. Switch it on first on "Student Login & ID Card".', 409, 'LOGIN_OFF');
    const email = realEmail(s.userId.email);
    if (!email) throw new AppError('This student has no email. Add the email first, then send the login.', 400, 'NO_EMAIL');
    let password = openPassword(s.loginPassword);
    let newPassword = false;
    if (!password) {
      password = generatePassword();
      newPassword = true;
      await User.updateOne({ _id: s.userId._id }, { $set: { passwordHash: await bcrypt.hash(password, 10), passwordChangedAt: new Date() } });
      await Student.updateOne({ _id: s._id }, { $set: { loginPassword: sealPassword(password) } });
    }
    const loginId = s.biometricId || s.studentId;
    await sendLoginEmail({ studentId: s._id, to: email, name: s.userId.fullName, loginId, password, siteUrl: siteUrl(), via: 'SCHOLAR_ASSISTANT', sentById: req.user?.userId, sentByName: req.user?.fullName || req.user?.email || '' });
    await Student.updateOne({ _id: s._id }, { $set: { loginSharedAt: new Date() } });
    await AuditLog.create({
      userId: req.user?.userId,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: 'STUDENT_LOGIN_SHARED',
      resource: 'STUDENT',
      metadata: { via: 'EMAIL', from: 'HELPER', count: 1, studentIds: [s.studentId], newPassword },
      ipAddress: req.ip,
    }).catch(() => undefined);
    return { message: `Login sent to ${email}${newPassword ? ' (with a new password, because none was on record)' : ''}`, data: { loginId, email, newPassword } };
  })
);

// Class-sheet subject whose planned time is over: mark it Completed (or still Attending / Not attending)
const SUBJECT_MARKS: Record<string, string> = { COMPLETED: 'Completed', ATTENDING: 'Attending', NOT_ATTENDING: 'Not attending' };
router.post(
  '/students/:id/subject-status',
  change('SUBJECT_STATUS', 'Marked subject', async ({ req, studentId }) => {
    const subjectId = oid(req.body?.subjectId, 'subject');
    const status = String(req.body?.status || '');
    if (!SUBJECT_MARKS[status]) throw new AppError('Choose Completed, Attending or Not attending', 400, 'BAD_STATUS');
    const subject: any = await Subject.findById(subjectId).select('name').lean();
    await runController(setSubjectStatus, req, { id: String(studentId), subjectId: String(subjectId) }, { status });
    return { message: `${subject?.name || 'Subject'} marked ${SUBJECT_MARKS[status]}` };
  })
);

/**
 * Many students at once (ticked on the Students page), confirmed once by the admin:
 *  - add-batch: put each student in the chosen batch (same rules as one by one; each gets the batch email)
 *  - subject-status: mark each student's CURRENT subject Completed / Attending / Not attending
 * Every student is saved and logged on their own; one failure does not stop the rest.
 */
router.post(
  '/bulk',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const action = String(req.body?.action || '');
    if (!['add-batch', 'subject-status'].includes(action)) throw new AppError('Choose what to do', 400, 'BAD_ACTION');
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))].filter((x) => mongoose.isValidObjectId(x)) as string[];
    if (!ids.length) throw new AppError('Choose at least one student', 400, 'NO_STUDENTS');
    if (ids.length > 500) throw new AppError('Choose 500 students or fewer at a time', 400, 'TOO_MANY');
    const status = String(req.body?.status || '');
    let batch: any = null;
    if (action === 'add-batch') {
      batch = await Batch.findById(oid(req.body?.batchId, 'batch')).select('batchCode').lean();
      if (!batch) throw new AppError('Batch not found', 404, 'NOT_FOUND');
    } else if (!SUBJECT_MARKS[status]) throw new AppError('Choose Completed, Attending or Not attending', 400, 'BAD_STATUS');

    // Current subject of each student (same rule as the course journey), for "mark subject"
    const current = new Map<string, { subjectId: string; name: string }>();
    if (action === 'subject-status') {
      const docs: any[] = await Student.find({ _id: { $in: ids } }).select('enrollment sheetStatuses createdAt').lean();
      const ctx = await loadJourneyContext(docs.map((d) => d._id));
      for (const d of docs) {
        const cur: any = buildJourney(d, ctx).current;
        if (cur?.subjectId) current.set(String(d._id), { subjectId: String(cur.subjectId), name: cur.name });
      }
    }

    const who = { userId: req.user?.userId, userName: req.user?.fullName || '', userEmail: req.user?.email || '' };
    const results: { _id: string; code: string; name: string; ok: boolean; message: string }[] = [];
    for (const id of ids) {
      const studentId = new mongoose.Types.ObjectId(id);
      const before = await snapshot(studentId);
      if (!before) {
        results.push({ _id: id, code: '', name: '', ok: false, message: 'Student not found' });
        continue;
      }
      let message = '';
      let ok = true;
      try {
        if (action === 'add-batch') {
          await runController(allocateStudent, req, { id }, { batchId: String(batch._id), remarks: 'From Students page (many at once)' });
          message = `Added to ${batch.batchCode}`;
        } else {
          const cur = current.get(id);
          if (!cur) throw new AppError('No current subject to mark', 400, 'NO_SUBJECT');
          await runController(setSubjectStatus, req, { id, subjectId: cur.subjectId }, { status });
          message = `${cur.name} marked ${SUBJECT_MARKS[status]}`;
        }
      } catch (err: any) {
        ok = false;
        message = String(err?.message || err).slice(0, 300);
      }
      const after = ok ? (await snapshot(studentId)) || before : before;
      const { b, a } = ok ? diff(before, after) : { b: {}, a: {} };
      await HelperLog.create({
        ...who,
        action: action === 'add-batch' ? 'ADD_BATCH' : 'SUBJECT_STATUS',
        label: action === 'add-batch' ? 'Added to batch (many at once)' : 'Marked subject (many at once)',
        studentId,
        studentCode: before.code,
        studentName: before.name,
        before: b,
        after: a,
        ok,
        message,
      }).catch(() => undefined);
      results.push({ _id: id, code: before.code, name: before.name, ok, message });
    }
    forgetLists();
    const done = results.filter((r) => r.ok).length;
    res.json({ success: true, message: `${done} of ${results.length} done${done < results.length ? `; ${results.length - done} not changed` : ''}`, data: { results } });
  })
);

// Email the mandatory ID card form link (students without an SCLR ID card, e.g. added from the class sheet)
router.post(
  '/students/:id/send-id-card-form',
  change('SEND_ID_CARD_FORM', 'Sent ID card form', async ({ studentId }) => {
    try {
      const r = await sendIdCardFormEmail(studentId);
      return { message: `ID card form link emailed to ${r.to}`, data: r };
    } catch (err: any) {
      throw new AppError(String(err?.message || err), 400, 'NOT_SENT');
    }
  })
);

// Edit details: one form for name, phone, email, timing and profile fields. Only what was typed differently changes.
const EXTRA_FIELDS = ['college', 'degree', 'branch', 'address', 'dateOfBirth', 'gender'] as const;
router.post(
  '/students/:id/details',
  change('EDIT_DETAILS', 'Edited details', async ({ req, studentId, before }) => {
    const b = req.body || {};
    const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
    const fullName = str(b.fullName, 120);
    if (fullName !== undefined && !fullName) throw new AppError('The name cannot be empty', 400, 'MISSING_FIELDS');
    let phone = str(b.phone, 30);
    if (phone) {
      const p = phoneFrom(phone);
      if (!p) throw new AppError('Type a 10-digit mobile number', 400, 'BAD_PHONE');
      phone = p === phoneDigits(before.phone) ? undefined : p;
    }
    const email = str(b.email, 120)?.toLowerCase();
    if (email && !looksLikeEmail(email)) throw new AppError('Type a full email address, like name@gmail.com', 400, 'BAD_EMAIL');
    const main: Record<string, string> = {};
    if (fullName && fullName !== before.name) main.fullName = fullName;
    if (phone) main.phone = phone;
    if (email && email !== before.email) main.email = email;
    const timing = str(b.preferredTiming, 80);
    if (timing !== undefined && timing !== before.timing) main.preferredTiming = timing;
    if (Object.keys(main).length) await runController(updateTrackedStudent, req, { id: String(studentId) }, main);
    const extra: Record<string, string> = {};
    for (const k of EXTRA_FIELDS) {
      const v = str(b[k], k === 'address' ? 400 : 120);
      if (v !== undefined && v !== (before as any)[k]) extra[k] = v;
    }
    if (Object.keys(extra).length) await Student.updateOne({ _id: studentId }, { $set: extra });
    const n = Object.keys(main).length + Object.keys(extra).length;
    if (!n) throw new AppError('Nothing was changed', 400, 'NO_CHANGE');
    return { message: `Saved ${n} change${n > 1 ? 's' : ''}` };
  })
);

router.post(
  '/students/:id/phone',
  change('CHANGE_PHONE', 'Changed phone', async ({ req, studentId }) => {
    const raw = String(req.body?.phone || '').trim();
    const phone = phoneFrom(raw);
    if (!phone) throw new AppError('Type a 10-digit mobile number', 400, 'BAD_PHONE');
    await runController(updateTrackedStudent, req, { id: String(studentId) }, { phone });
    return { message: `Phone changed to ${phone}` };
  })
);

router.post(
  '/students/:id/email',
  change('CHANGE_EMAIL', 'Changed email', async ({ req, studentId }) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!looksLikeEmail(email)) throw new AppError('Type a full email address, like name@gmail.com', 400, 'BAD_EMAIL');
    await runController(updateTrackedStudent, req, { id: String(studentId) }, { email });
    return { message: `Email changed to ${email}` };
  })
);

router.post(
  '/students/:id/course',
  change('CHANGE_COURSE', 'Changed course', async ({ req, studentId }) => {
    const courseId = oid(req.body?.courseId, 'course');
    await runController(updateTrackedStudent, req, { id: String(studentId) }, { courseId: String(courseId) });
    const c: any = await TrackCourse.findById(courseId).select('name').lean();
    return { message: `Course changed to ${c?.name || 'the new course'}` };
  })
);

router.post(
  '/students/:id/status',
  change('CHANGE_STATUS', 'Changed status', async ({ req, studentId }) => {
    const status = String(req.body?.status || '');
    const reason = String(req.body?.reason || '').trim();
    await runController(changeTrainingStatus, req, { id: String(studentId) }, { status, reason, remarks: 'From Admin Helper' });
    return { message: `Status changed to ${status.replace(/_/g, ' ').toLowerCase()}` };
  })
);

router.post(
  '/students/:id/add-batch',
  change('ADD_TO_BATCH', 'Added to batch', async ({ req, studentId }) => {
    const batchId = oid(req.body?.batchId, 'batch');
    await runController(allocateStudent, req, { id: String(studentId) }, { batchId: String(batchId), remarks: 'From Admin Helper' });
    const b: any = await Batch.findById(batchId).select('batchCode').lean();
    return { message: `Added to ${b?.batchCode || 'the batch'}` };
  })
);

/** The allocation must be this student's own, so one student's button can never change another's seat */
async function ownAllocation(studentId: mongoose.Types.ObjectId, allocationId: unknown) {
  const a = await StudentBatchAllocation.findById(oid(allocationId, 'batch seat')).populate('batchId', 'batchCode').lean();
  if (!a || !(a as any).studentId.equals(studentId)) throw new AppError('This batch seat is not this student\'s', 404, 'NOT_FOUND');
  return a as any;
}

router.post(
  '/students/:id/change-batch',
  change('CHANGE_BATCH', 'Changed batch', async ({ req, studentId }) => {
    const a = await ownAllocation(studentId, req.body?.allocationId);
    const newBatchId = oid(req.body?.newBatchId, 'new batch');
    const reason = String(req.body?.reason || '').trim();
    await runController(reallocate, req, { id: String(a._id) }, { newBatchId: String(newBatchId), oldStatus: 'MOVED', reason, remarks: 'From Admin Helper' });
    const b: any = await Batch.findById(newBatchId).select('batchCode').lean();
    return { message: `Moved from ${a.batchId?.batchCode || 'the old batch'} to ${b?.batchCode || 'the new batch'}` };
  })
);

// "Remove from batch" closes the seat (missed / needs another batch / completed). Nothing is deleted.
router.post(
  '/students/:id/remove-batch',
  change('REMOVE_FROM_BATCH', 'Removed from batch', async ({ req, studentId }) => {
    const a = await ownAllocation(studentId, req.body?.allocationId);
    const status = String(req.body?.status || 'REALLOCATION_REQUIRED');
    if (!['MISSED', 'REALLOCATION_REQUIRED', 'COMPLETED'].includes(status)) throw new AppError('Choose why: missed, needs another batch, or completed', 400, 'INVALID_STATUS');
    await runController(setAllocationStatus, req, { id: String(a._id) }, { status, reason: String(req.body?.reason || '').trim() || 'From Admin Helper' });
    return { message: `Taken out of ${a.batchId?.batchCode || 'the batch'} (${status.replace(/_/g, ' ').toLowerCase()})` };
  })
);

// Same verify as the New Registrations page: links to this student when they are the same person (5853c2f)
router.post(
  '/students/:id/verify-registration',
  change('VERIFY_REGISTRATION', 'Verified registration', async ({ req, studentId }) => {
    const regId = oid(req.body?.registrationId, 'registration');
    const out = await runController(verifyRegistration, req, { id: String(regId) }, {});
    const reg: any = await StudentRegistration.findById(regId).select('studentId').lean();
    const linked = reg?.studentId && !new mongoose.Types.ObjectId(String(reg.studentId)).equals(studentId) ? new mongoose.Types.ObjectId(String(reg.studentId)) : undefined;
    return { message: out?.message || 'Registration verified', logStudentId: linked, data: { studentId: String(reg?.studentId || studentId) } };
  })
);

// Same services as the ID Card Form page: new-student answers get the next SCLR code, others get their login emailed
router.post(
  '/students/:id/id-card',
  change('VERIFY_ID_CARD', 'Verified ID card', async ({ req, studentId }) => {
    const sub = await IdCardSubmission.findById(oid(req.body?.submissionId, 'ID card answer'));
    if (!sub || sub.status === 'DELETED') throw new AppError('ID card answer not found', 404, 'NOT_FOUND');
    if (sub.studentId && !new mongoose.Types.ObjectId(String(sub.studentId)).equals(studentId)) throw new AppError('This ID card answer belongs to another student', 409, 'OTHER_STUDENT');
    if (sub.form === 'NEW_STUDENT') {
      if (sub.status === 'SENT' || sub.status === 'ASSIGNED') throw new AppError('This answer already got its ID card number', 400, 'ALREADY_SENT');
      const result = await createStudentFrom(sub, req.user?.userId);
      if (result && 'sameName' in result) throw new AppError(`${sub.note}. Open Admin → ID Card Form to choose.`, 409, 'SAME_NAME');
      const made = result || undefined;
      if (!['SENT', 'ASSIGNED'].includes(sub.status as string)) throw new AppError(sub.note || 'The ID card could not be given', 400, 'CREATE_FAILED');
      await applyPhotoToStudent(sub.studentId, sub.idCardPicUrl, true).catch(() => false);
      const linked = sub.studentId && !new mongoose.Types.ObjectId(String(sub.studentId)).equals(studentId) ? new mongoose.Types.ObjectId(String(sub.studentId)) : undefined;
      return { message: sub.note || `ID card ${made?.code || sub.loginId} given`, logStudentId: linked, data: { idCardNumber: made?.code || sub.loginId, studentId: String(sub.studentId || studentId) } };
    }
    try {
      await sendLoginFor(sub, String(studentId), req.user?.userId);
    } catch (err: any) {
      throw new AppError(String(err?.message || err), 400, 'SEND_FAILED');
    }
    await applyPhotoToStudent(sub.studentId, sub.idCardPicUrl, true).catch(() => false);
    return { message: `ID card checked. Login emailed to ${sub.emailedTo}` };
  })
);

export default router;
