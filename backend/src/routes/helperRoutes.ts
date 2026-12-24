import { Router, Response } from 'express';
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
import '../models/Exam';
import '../models/Course';
import { openPassword, sealPassword } from '../utils/credentialVault';
import { isPlaceholderEmail, effectiveBatchStatus } from '../services/trackingService';
import { emailService } from '../services/emailService';
import { createStudentFrom, sendLoginFor } from '../services/idCardFormService';
import { applyPhotoToStudent } from '../services/formPhotoService';
import { allocateStudent, changeTrainingStatus, reallocate, setAllocationStatus, updateTrackedStudent } from '../controllers/trackingController';
import { verifyRegistration } from '../controllers/registrationController';
import {
  factsFromMessage,
  howToFor,
  HOW_TO,
  looksLikeEmail,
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

/** Every student with the few fields search needs (a few hundred, so matching is done here, not in Mongo) */
const loadAll = (): Promise<any[]> =>
  Student.find({})
    .select(STUDENT_FIELDS)
    .populate('userId', 'fullName email isActive lastLoginAt refreshToken avatarUrl')
    .populate('enrollment.courseId', 'name')
    .lean();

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
  const [photos, allocations] = await Promise.all([
    ProfilePhoto.find({ userId: { $in: students.map((s) => s.userId?._id).filter(Boolean) } }).select('userId').lean(),
    StudentBatchAllocation.find({ studentId: { $in: ids }, status: { $in: ACTIVE_ALLOCATION_STATUSES } })
      .select('studentId batchId')
      .populate('batchId', 'batchCode timing')
      .lean(),
  ]);
  const hasPhoto = new Set(photos.map((p) => String(p.userId)));
  return students.map((s) => {
    const u = s.userId || {};
    const avatar = u.avatarUrl && !/unsplash/.test(u.avatarUrl) ? u.avatarUrl : '';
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
      .select(`${STUDENT_FIELDS} cardNumber college degree branch address dateOfBirth gender idCardPending idCardOnMachineAt registrationId registrationSource statusHistory +loginPassword`)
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
  const students = await Student.find({ _id: { $in: ids.filter((x) => !present.has(String(x))) }, 'enrollment.status': { $in: ['ACTIVE', 'REJOINED', null] } })
    .select(STUDENT_FIELDS)
    .populate('userId', 'fullName email isActive lastLoginAt refreshToken avatarUrl')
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
    const all = await loadAll();
    const [pendingRegistrations, idCardWaiting, absent, essl] = await Promise.all([
      StudentRegistration.countDocuments({ verificationStatus: 'PENDING' }),
      IdCardSubmission.countDocuments({ status: { $in: ['NEEDS_REVIEW', 'EMAIL_FAILED'] } }),
      absentToday(),
      esslStatus(),
    ]);
    const noCourse = all.filter((s: any) => !s.enrollment?.courseId).length;
    const dups = duplicateGroups(all);
    res.json({
      success: true,
      data: {
        date: todayIST(),
        sunday: new Date(`${todayIST()}T12:00:00Z`).getUTCDay() === 0,
        pendingRegistrations,
        idCardWaiting,
        noCourse,
        duplicates: dups.length,
        absentToday: absent.length,
        essl,
      },
    });
  })
);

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
  const s: any = await Student.findById(studentId).select('studentId biometricId phone enrollment loginSharedAt userId').populate('userId', 'fullName email isActive').populate('enrollment.courseId', 'name').lean();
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
  };
}

/** Only what changed, so History reads "phone: 98… → 97…" */
const diff = (before: any, after: any) => {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys({ ...(before || {}), ...(after || {}) })) {
    if (k === 'name') continue;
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
    await emailService.sendLoginCredentialsEmail(email, s.userId.fullName, loginId, password, siteUrl());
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
      const made = await createStudentFrom(sub, req.user?.userId);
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
