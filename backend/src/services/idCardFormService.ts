import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { Student } from '../models/Student';
import { User } from '../models/User';
import { AuditLog } from '../models/AuditLog';
import { BiometricDeviceUser } from '../models/BiometricIntegration';
import { IdCardSubmission, IIdCardSubmission, IdCardFormKind } from '../models/IdCardSubmission';
import { openPassword, sealPassword } from '../utils/credentialVault';
import { isPlaceholderEmail } from './trackingService';
import { emailService } from './emailService';
import { sendLoginEmail } from './loginEmail';
import { normalizePhone, mapCourse } from './googleFormService';
import { createStudentAccount } from './studentAccountService';
import { StudentRegistration } from '../models/StudentRegistration';
import { GoogleFormSubmission } from '../models/GoogleFormSubmission';
import { queueCourseOverviewEmail } from './studentUpdateEmail';

/**
 * "Student info - ScholarLogic" Google Form → login emails.
 * Every few minutes the server reads the form's answers from its Apps Script web app (IDCARD_FORM_SYNC_URL).
 * For each new answer it reads the ID typed from the card (SCLR207), finds that student and, when the
 * name or phone on the form also belongs to that student, emails them their own Login ID and password.
 * Anything doubtful waits in Admin → ID Card Form, so nobody can get a classmate's password by typing their ID.
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const generatePassword = () => `${Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')}@${crypto.randomInt(10)}`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const siteUrl = () => (/localhost|127\.0\.0\.1/.test(env.FRONTEND_URL) ? 'https://scholarlogiclms.in' : env.FRONTEND_URL);

/** "sclr207", "SCLR 207", "Sclr-0207" → SCLR207; "SCLR5" → SCLR005; anything else as typed (upper case), '' for "NA…" */
export function normalizeIdCard(raw: string): string {
  const s = String(raw || '').trim();
  const m = /scl\s*r?\s*[-_ ]?\s*(\d{1,5})/i.exec(s);
  if (m) return `SCLR${String(Number(m[1])).padStart(3, '0')}`;
  if (/^\d{1,4}$/.test(s)) return `SCLR${String(Number(s)).padStart(3, '0')}`; // just the number from the card
  if (!s || /^(na|n\/a|nil|none|no|-)\b/i.test(s) || /not|don'?t|didn|have|receive|recieve/i.test(s)) return '';
  return s.toUpperCase().replace(/\s+/g, '');
}

/** The long RFID number printed on the card ("0004694760 071,41704" → 4694760), or '' */
export const cardNumberIn = (raw: string) => {
  const m = /(\d{6,12})/.exec(String(raw || ''));
  return m ? String(Number(m[1])) : '';
};

/** Card ID as the website knows it: the SCLR code, also when the student typed the long card number instead */
export async function resolveIdCode(raw: string): Promise<string> {
  const code = normalizeIdCard(raw);
  if (/^SCLR\d+$/.test(code)) return code;
  const card = cardNumberIn(raw);
  if (card) {
    const viaStudent: any = await Student.findOne({ cardNumber: card }).select('biometricId studentId').lean();
    if (viaStudent) return viaStudent.biometricId || viaStudent.studentId;
    const viaMachine: any = await BiometricDeviceUser.findOne({ card }).select('pin').lean();
    if (viaMachine?.pin) return String(viaMachine.pin).toUpperCase();
  }
  return code;
}

// Surnames and titles many students share: they never prove two names are the same person on their own
const COMMON = new Set(['kumar', 'kumari', 'reddy', 'shaik', 'shaikh', 'sheikh', 'mohammed', 'mohammad', 'mohamed', 'muhammad', 'singh', 'gowda', 'naik', 'babu', 'rao', 'raju', 'devi', 'sri', 'shree', 'shri']);
const squash = (s: string) => String(s || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !COMMON.has(w));

/** Letters that differ between two words (Levenshtein distance) */
const editDistance = (a: string, b: string) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};

/** Same word allowing a small spelling difference: Sandhya/Sandya, Yuvaraj/Yuvuraj, Mohammed/Mohammaed */
const sameWord = (w: string, x: string) =>
  w === x ||
  (x.length >= 4 && w.startsWith(x)) ||
  (w.length >= 4 && x.startsWith(w)) ||
  (Math.min(w.length, x.length) >= 5 && editDistance(w, x) <= (Math.min(w.length, x.length) >= 8 ? 2 : 1));

/** Same person? At least one real name word in common (initials and short words are ignored) */
export function namesMatch(a: string, b: string): boolean {
  const wb = squash(b);
  return squash(a).some((w) => wb.some((x) => sameWord(w, x)));
}

// Answers arrive as question/answer pairs; find one by what the question says
const answerFor = (answers: { question: string; answer: string }[], ...patterns: RegExp[]) => {
  for (const p of patterns) {
    const hit = answers.find((a) => p.test(a.question) && String(a.answer || '').trim());
    if (hit) return String(hit.answer).trim();
  }
  return '';
};

function readFields(payload: any) {
  const answers: { question: string; answer: string }[] = Array.isArray(payload?.answers)
    ? payload.answers.map((a: any) => ({ question: String(a?.question || '').trim(), answer: String(a?.answer ?? '').trim() }))
    : [];
  const idCardRaw = answerFor(answers, /id\s*card\s*(number|no|num|id)/i, /card\s*(number|no)/i, /\bsclr\b/i);
  return {
    answers,
    name: answerFor(answers, /^name$/i, /full\s*name/i, /\bname\b/i),
    phone: answerFor(answers, /phone|mobile|contact|whats\s*app/i),
    email: answerFor(answers, /e-?mail/i).toLowerCase(),
    course: answerFor(answers, /course/i),
    education: answerFor(answers, /education|background|degree|qualification/i),
    idCardRaw,
    idCardCode: '',
    idCardPicUrl: answerFor(answers, /card\s*pic|card\s*photo|photo\s*of.*card|id\s*card\s*image/i, /photo|picture|\bpic\b/i),
    tenthPercentage: answerFor(answers, /10th|tenth|sslc/i),
    twelfthPercentage: answerFor(answers, /12th|twelfth|puc|inter/i),
  };
}

const findStudentForCode = async (code: string) => {
  if (!code) return null;
  return Student.findOne({ $or: [{ biometricId: code }, { studentId: code }] })
    .select('studentId biometricId phone userId loginSharedAt +loginPassword')
    .populate('userId', 'fullName email isActive');
};

/** The student's current password, or a new one (also saved for the admin page) when none is on record */
async function passwordFor(student: any): Promise<string> {
  const known = openPassword(student.loginPassword);
  if (known) return known;
  const password = generatePassword();
  await User.updateOne({ _id: student.userId._id }, { $set: { passwordHash: await bcrypt.hash(password, 10) } });
  await Student.updateOne({ _id: student._id }, { $set: { loginPassword: sealPassword(password) } });
  return password;
}

/** Fill in the email / phone the student gave when the profile has none (never overwrites real ones) */
async function saveContactDetails(student: any, email: string, phone: string) {
  const user = student.userId;
  if (EMAIL_RE.test(email) && (!user.email || isPlaceholderEmail(user.email)) && !(await User.exists({ email, _id: { $ne: user._id } }))) {
    await User.updateOne({ _id: user._id }, { $set: { email } });
  }
  const p = normalizePhone(phone);
  if (p.length === 10 && !normalizePhone(student.phone)) await Student.updateOne({ _id: student._id }, { $set: { phone: p } });
}

/** Emails the student their login and records it on the answer. Used automatically and by the admin "Send" button. */
export async function sendLoginFor(sub: IIdCardSubmission, studentMongoId: string, byUserId?: string, opts: { to?: string } = {}) {
  const student: any = await Student.findById(studentMongoId)
    .select('studentId biometricId phone userId loginSharedAt +loginPassword')
    .populate('userId', 'fullName email isActive');
  if (!student?.userId) throw new Error('Student or their login account not found');
  if (student.userId.isActive === false) throw new Error('This student’s login is switched off');
  await saveContactDetails(student, sub.email, sub.phone);
  // Goes to the email the student is registered with in ScholarLogic; the form's email only when the profile has
  // no real one (it was just saved there above), or the email an admin typed when verifying
  const registered: any = await User.findById(student.userId._id).select('email').lean();
  const regEmail = String(registered?.email || '').toLowerCase();
  const to = EMAIL_RE.test(String(opts.to || '')) ? String(opts.to).toLowerCase() : EMAIL_RE.test(regEmail) && !isPlaceholderEmail(regEmail) ? regEmail : sub.email;
  if (!EMAIL_RE.test(to)) throw new Error('The student has no valid email address (neither in ScholarLogic nor on the form)');
  const password = await passwordFor(student);
  const loginId = student.biometricId || student.studentId;
  sub.studentId = student._id;
  sub.loginId = loginId;
  if (byUserId) sub.reviewedById = new mongoose.Types.ObjectId(byUserId);
  try {
    await sendLoginEmail({ studentId: student._id, to, name: student.userId.fullName || sub.name, loginId, password, siteUrl: siteUrl(), via: byUserId ? 'ID_CARD_FORM' : 'ID_CARD_AUTO', sentById: byUserId });
  } catch (err: any) {
    sub.status = 'EMAIL_FAILED';
    sub.note = `Email could not be sent: ${String(err?.message || err).slice(0, 200)}`;
    await sub.save();
    throw err;
  }
  const at = new Date();
  sub.status = 'SENT';
  sub.emailedTo = to;
  sub.emailedAt = at;
  sub.note = byUserId ? `Sent after admin review to ${to}` : `Sent automatically to ${to}`;
  await sub.save();
  await Student.updateOne({ _id: student._id }, { $set: { loginSharedAt: at }, $unset: { idCardPending: 1 } });
  await AuditLog.create({
    userId: byUserId,
    userRole: byUserId ? 'ADMIN' : 'SYSTEM',
    action: 'STUDENT_LOGIN_SHARED',
    resource: 'STUDENT',
    metadata: { via: 'ID_CARD_FORM', studentId: student.studentId, to, automatic: !byUserId },
  }).catch(() => undefined);
}

/** Decide what to do with a fresh answer: email it, or leave it for an admin with the reason */
async function processNew(sub: IIdCardSubmission) {
  if (!sub.idCardCode) {
    sub.note = sub.idCardRaw ? `No card ID could be read from "${sub.idCardRaw}"` : 'No ID card number on the form';
    return sub.save();
  }
  const student: any = await findStudentForCode(sub.idCardCode);
  if (!student?.userId) {
    sub.note = `No student has the ID ${sub.idCardCode}`;
    return sub.save();
  }
  sub.studentId = student._id;
  sub.loginId = student.biometricId || student.studentId;
  const earlier = await IdCardSubmission.findOne({ _id: { $ne: sub._id }, studentId: student._id, status: 'SENT' }).select('emailedTo emailedAt');
  if (earlier) {
    sub.status = 'DUPLICATE';
    sub.note = `${student.userId.fullName} already got their login on ${earlier.emailedAt?.toISOString().slice(0, 10)} (${earlier.emailedTo})`;
    return sub.save();
  }
  const sameName = namesMatch(sub.name, student.userId.fullName);
  const formPhone = normalizePhone(sub.phone);
  const samePhone = formPhone.length === 10 && formPhone === normalizePhone(student.phone);
  const sameEmail = !!sub.email && sub.email === String(student.userId.email || '').toLowerCase();
  if (!sameName && !samePhone && !sameEmail) {
    sub.note = `ID ${sub.idCardCode} belongs to ${student.userId.fullName}, but the name "${sub.name}" and phone on the form don't match`;
    return sub.save();
  }
  if (!EMAIL_RE.test(sub.email)) {
    sub.note = `Matched ${student.userId.fullName}, but "${sub.email || 'no email'}" is not a valid email address`;
    return sub.save();
  }
  try {
    await sendLoginFor(sub, String(student._id));
  } catch {
    /* status EMAIL_FAILED and the reason are saved on the answer */
  }
}

/** Next free SCLR code: one above the highest used by any student or anyone enrolled on the eSSL machine */
export async function nextSclrCode(): Promise<string> {
  const re = /^SCLR(\d+)$/;
  const [students, machine] = await Promise.all([
    Student.find({ $or: [{ studentId: /^SCLR\d+$/ }, { biometricId: /^SCLR\d+$/ }] }).select('studentId biometricId').lean(),
    BiometricDeviceUser.find({ pin: /^SCLR\d+$/i }).select('pin').lean(),
  ]);
  // Real codes are SCLR + 3 digits (SCLR007) or more without padding (SCLR1000); "SCLR001245" was typed on a form
  const num = (c: unknown) => {
    const d = re.exec(String(c || '').toUpperCase())?.[1] || '';
    return d.length === 3 || (d.length > 3 && !d.startsWith('0')) ? Number(d) : 0;
  };
  let max = 0;
  for (const s of students as any[]) for (const c of [s.studentId, s.biometricId]) max = Math.max(max, num(c));
  for (const u of machine as any[]) max = Math.max(max, num(u.pin));
  return `SCLR${String(max + 1).padStart(3, '0')}`;
}

/** The same person's registration-form answer that no admin has verified yet (matched by email, Google account or phone) */
export async function pendingRegistrationFor(email: string, phone: string) {
  const or: any[] = [];
  const e = String(email || '').trim().toLowerCase();
  if (EMAIL_RE.test(e)) or.push({ email: e }, { submittedByEmail: e });
  const p = normalizePhone(phone);
  if (p.length === 10) or.push({ phoneNormalized: p });
  if (!or.length) return null;
  return StudentRegistration.findOne({ $or: or, verificationStatus: 'PENDING' }).sort({ lastSubmittedAt: -1 });
}

/**
 * New-student form: create the student with the next SCLR code (login ID = Student ID = machine code) and
 * email the login. Skipped when the email or phone already belongs to a student (they get "Needs review").
 */
export type SameNameCandidate = { _id: string; studentId: string; fullName: string; phone: string; email: string; course: string };
const plainName = (n: string) => String(n || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

/** Students without an ID card whose name is the same as on the form (word order, dots and case ignored) */
export async function sameNameWithoutCard(name: string, exceptId?: string): Promise<SameNameCandidate[]> {
  const key = plainName(name);
  if (!key) return [];
  const words = key.split(' ').filter((w) => w.length >= 3);
  if (!words.length) return [];
  const re = new RegExp(words.map((w) => `(?=.*${w})`).join(''), 'i');
  const users: any[] = await User.find({ role: 'STUDENT', fullName: re }).select('fullName email').limit(30).lean();
  const out: SameNameCandidate[] = [];
  for (const u of users) {
    if (plainName(u.fullName) !== key) continue;
    const st: any = await Student.findOne({ userId: u._id }).select('studentId biometricId phone enrollment.courseId').populate('enrollment.courseId', 'name').lean();
    if (!st || String(st._id) === String(exceptId || '')) continue;
    if ([st.studentId, st.biometricId].some((c: any) => /^SCLR\d+$/i.test(String(c || '')))) continue;
    out.push({ _id: String(st._id), studentId: st.studentId, fullName: u.fullName, phone: st.phone || '', email: isPlaceholderEmail(u.email) ? '' : u.email, course: st.enrollment?.courseId?.name || '' });
  }
  return out;
}

/**
 * opts.sameAs: the admin chose an existing student (same name, no ID card) → that student gets the ID card.
 * opts.allowNew: the admin confirmed it is a different person with the same name → a new student is created.
 * Without either, a same-name student without an ID card stops the verify and is returned for the admin to choose.
 */
export async function createStudentFrom(
  sub: IIdCardSubmission,
  byUserId?: string,
  opts: { sameAs?: string; allowNew?: boolean } = {}
): Promise<{ code: string; password: string } | { sameName: SameNameCandidate[] } | void> {
  if (!sub.name.trim()) {
    sub.note = 'No name on the form';
    await sub.save();
    return;
  }
  if (!EMAIL_RE.test(sub.email)) {
    sub.note = `"${sub.email || 'no email'}" is not a valid email address, so the login can't be sent`;
    await sub.save();
    return;
  }
  let sameEmail: any = await User.findOne({ email: sub.email }).select('fullName role').lean();
  // An old student login with no student profile behind it (e.g. an early test sign-up) can't be used for
  // anything; clear it so this person can be created properly. Real students and staff are never touched.
  if (sameEmail?.role === 'STUDENT' && !(await Student.exists({ userId: sameEmail._id }))) {
    await User.deleteOne({ _id: sameEmail._id });
    await AuditLog.create({
      userId: byUserId,
      userRole: byUserId ? 'ADMIN' : 'SYSTEM',
      action: 'EMPTY_STUDENT_LOGIN_REMOVED',
      resource: 'USER',
      metadata: { email: sub.email, fullName: sameEmail.fullName, reason: 'Student login without a student profile, replaced by the ID card form' },
    }).catch(() => undefined);
    sameEmail = null;
  }
  const phone = normalizePhone(sub.phone);
  const samePhone: any = phone.length === 10 ? await Student.findOne({ phone: new RegExp(`${phone.split('').join('\\D*')}$`) }).select('studentId').lean() : null;
  if (sameEmail || samePhone) {
    const who: any = sameEmail ? await Student.findOne({ userId: sameEmail._id }).select('studentId').lean() : samePhone;
    // A registered student (verified from the registration form) without an ID card yet: give them the next SCLR code
    if (who && !(await hasIdCard(who._id))) return assignCodeToStudent(sub, who._id, byUserId);
    const earlierCreated = who
      ? await IdCardSubmission.findOne({ _id: { $ne: sub._id }, form: 'NEW_STUDENT', studentId: who._id, status: 'SENT' }).select('_id')
      : null;
    if (who) {
      sub.studentId = who._id;
      sub.loginId = who.studentId;
    }
    sub.status = earlierCreated ? 'DUPLICATE' : 'NEEDS_REVIEW';
    sub.note = earlierCreated
      ? `Filled the form again; ${who?.studentId} was already created and emailed`
      : `Already in ScholarLogic${who ? ` as ${who.studentId}, who already has an ID card` : ''} with this ${sameEmail ? 'email' : 'phone'}: no new student created`;
    await sub.save();
    return;
  }
  // Same student already in ScholarLogic under a different email and phone (e.g. added from the class sheet):
  // never make a second one without the admin saying so
  if (opts.sameAs) {
    if (!mongoose.isValidObjectId(opts.sameAs) || !(await Student.exists({ _id: opts.sameAs }))) {
      sub.note = 'The chosen student was not found';
      await sub.save();
      return;
    }
    if (await hasIdCard(opts.sameAs)) {
      sub.note = 'The chosen student already has an ID card: no second card given';
      await sub.save();
      return;
    }
    return assignCodeToStudent(sub, opts.sameAs, byUserId);
  }
  if (!opts.allowNew) {
    const sameName = await sameNameWithoutCard(sub.name);
    if (sameName.length) {
      sub.note = `Same name as ${sameName.map((c) => `${c.fullName} (${c.studentId})`).join(', ')}, who has no ID card yet: choose whether this is the same student`.slice(0, 500);
      await sub.save();
      return { sameName };
    }
  }
  // The same person may also have filled the registration form, still waiting for verification:
  // make ONE student from both answers and close that registration, so verifying it later can't add a second one
  const reg: any = await pendingRegistrationFor(sub.email, sub.phone);
  const course: any = reg?.courseId ? { _id: reg.courseId, name: reg.requestedCourse } : await mapCourse(sub.course);
  let created: any = null;
  let code = '';
  const password = generatePassword();
  for (let attempt = 0; attempt < 5 && !created; attempt++) {
    code = await nextSclrCode();
    try {
      created = await createStudentAccount({
        fullName: sub.name.trim(),
        email: sub.email,
        phone: phone || reg?.phoneNormalized || '',
        courseId: course?._id || null,
        password,
        customStudentId: code,
        registrationSource: 'GOOGLE_FORM',
        ...(reg
          ? {
              address: reg.address,
              mode: reg.preferredMode,
              preferredTiming: reg.preferredTiming,
              joiningDate: reg.joiningDate || null,
              remarks: reg.comments,
              registrationId: reg._id,
            }
          : {}),
        joinedDetails: reg
          ? `Added from the ID card form (code ${code}) together with the registration form of ${reg.submittedAt.toDateString()}`
          : `Added from the ID card form (code ${code})`,
        education: {
          tenthPercentage: sub.tenthPercentage || reg?.tenthPercentage,
          twelfthPercentage: sub.twelfthPercentage || reg?.twelfthPercentage,
          ...(reg
            ? {
                dateOfBirth: reg.dateOfBirth,
                college: reg.college,
                degree: reg.degree,
                branch: reg.degreeStream,
                graduationYear: reg.passOutYear,
                cgpa: reg.degreePercentage,
              }
            : {}),
        },
      });
    } catch (err: any) {
      if (err?.statusCode === 409 && /Student ID/.test(String(err?.message))) continue; // code taken a moment ago: next one
      sub.note = `Could not create the student: ${String(err?.message || err).slice(0, 200)}`;
      await sub.save();
    return;
    }
  }
  if (!created) {
    sub.note = 'Could not find a free SCLR code';
    await sub.save();
    return;
  }
  await Student.updateOne({ _id: created.student._id }, { $set: { biometricId: code } });
  if (reg) {
    reg.verificationStatus = 'VERIFIED';
    reg.verifiedAt = new Date();
    if (byUserId) reg.verifiedById = new mongoose.Types.ObjectId(byUserId);
    reg.studentId = created.student._id;
    reg.rejectionReason = '';
    await reg.save();
    await GoogleFormSubmission.updateMany({ registrationId: reg._id }, { studentId: created.student._id });
    // Same course email the registration would have sent, without asking for the ID card again
    queueCourseOverviewEmail(created.student._id);
  }
  await AuditLog.create({
    userId: byUserId,
    userRole: byUserId ? 'ADMIN' : 'SYSTEM',
    action: 'STUDENT_CREATED',
    resource: 'STUDENT',
    metadata: { via: 'ID_CARD_FORM', studentId: code, name: sub.name, course: course?.name || sub.course, registrationId: reg?._id },
  }).catch(() => undefined);
  await giveIdCard(
    sub,
    created.student._id,
    code,
    `Verified; new student ${code} created${course?.name ? ` (${course.name})` : ''}${reg ? '; their registration-form answer is linked (no second student)' : ''}`,
    byUserId
  );
  return { code, password };
}

/** The student already holds an SCLR ID card code (as Student ID or machine code) */
export async function hasIdCard(studentMongoId: any): Promise<boolean> {
  const s: any = await Student.findById(studentMongoId).select('studentId biometricId').lean();
  return !!s && [s.studentId, s.biometricId].some((c: any) => /^SCLR\d+$/i.test(String(c || '')));
}

const numberIn = (v: string) => {
  const m = /(\d+(?:\.\d+)?)/.exec(String(v || ''));
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) ? n : NaN;
};
// Values the profile starts with before anyone typed real ones (see the Student model defaults)
const DEFAULT_MARKS = { tenthPercentage: 90, twelfthPercentage: 88, cgpa: 8.5 } as const;

/**
 * Copy what the student wrote on the ID card form into their profile: fills empty fields (and the built-in
 * starting values such as 90 % / 88 % / CGPA 8.5 / B.Tech), never overwrites details someone already entered.
 * Returns the fields that were filled.
 */
export async function mergeFormDetails(sub: IIdCardSubmission, studentMongoId: any, byUserId?: string): Promise<string[]> {
  const student: any = await Student.findById(studentMongoId).select('phone college degree branch gender dateOfBirth address tenthPercentage twelfthPercentage cgpa enrollment userId').populate('userId', 'email');
  if (!student) return [];
  if (student.userId) await saveContactDetails(student, sub.email, sub.phone);
  // "Email address" / "mail id" questions are never an address, college or place
  const a = (sub.answers || []).filter((x) => !/e-?\s*mail|mail\s*id/i.test(x.question));
  const set: Record<string, unknown> = {};
  const fillText = (field: string, value: string, replaceable: string[] = []) => {
    const v = String(value || '').trim().slice(0, 200);
    const now = String(student[field] || '').trim();
    if (v && (!now || replaceable.includes(now))) set[field] = v;
  };
  const fillMark = (field: keyof typeof DEFAULT_MARKS, raw: string, max: number) => {
    const n = numberIn(raw);
    if (!Number.isFinite(n) || n <= 0 || n > max) return;
    const now = student[field];
    if (now === undefined || now === null || now === DEFAULT_MARKS[field]) set[field] = n;
  };
  fillText('degree', sub.education, ['B.Tech']);
  fillText('college', answerFor(a, /college|university|institute/i));
  fillText('branch', answerFor(a, /branch|stream|specialization/i));
  fillText('gender', answerFor(a, /gender|\bsex\b/i));
  fillText('dateOfBirth', answerFor(a, /birth|\bdob\b/i));
  fillText('address', answerFor(a, /location|address|\bcity\b|place/i));
  fillMark('tenthPercentage', sub.tenthPercentage, 100);
  fillMark('twelfthPercentage', sub.twelfthPercentage, 100);
  fillMark('cgpa', answerFor(a, /cgpa|degree.*(marks|percent)/i), 100);
  if (!student.enrollment?.courseId && sub.course) {
    const course: any = await mapCourse(sub.course);
    if (course?._id) set['enrollment.courseId'] = course._id;
  }
  const filled = Object.keys(set).map((k) => (k === 'enrollment.courseId' ? 'course' : k));
  if (filled.length) {
    await Student.updateOne({ _id: student._id }, { $set: set });
    await AuditLog.create({
      userId: byUserId,
      userRole: byUserId ? 'ADMIN' : 'SYSTEM',
      action: 'STUDENT_DETAILS_FROM_ID_CARD_FORM',
      resource: 'STUDENT',
      metadata: { via: 'ID_CARD_FORM', studentMongoId: String(student._id), submissionId: String(sub._id), filled },
    }).catch(() => undefined);
  }
  return filled;
}

/**
 * Verified: the form's details go into the profile and the student waits for their card on the eSSL machine.
 * The login is NOT emailed at verify; it goes out by itself once the card is on the machine (or "Send login now").
 */
async function giveIdCard(sub: IIdCardSubmission, studentMongoId: any, code: string, what: string, byUserId?: string) {
  sub.studentId = studentMongoId;
  sub.loginId = code;
  const filled = await mergeFormDetails(sub, studentMongoId, byUserId).catch(() => [] as string[]);
  await markWaitingForMachine(sub, studentMongoId, code, `${what}${filled.length ? `; form details added: ${filled.join(', ')}` : ''}`);
}

/** ID card given: the login waits until the card (this code) is enrolled on the eSSL machine */
async function markWaitingForMachine(sub: IIdCardSubmission, studentMongoId: any, code: string, what: string) {
  sub.studentId = studentMongoId;
  sub.loginId = code;
  sub.status = 'ASSIGNED';
  sub.note = `${what}. The login is emailed to their registered email by itself once ${code} is on the eSSL machine.`.slice(0, 500);
  await sub.save();
  await Student.updateOne({ _id: studentMongoId }, { $set: { idCardPending: { code, assignedAt: new Date(), submissionId: sub._id } } });
}

/** A registered student gets the next SCLR code: it becomes their Student ID, Login ID and machine code */
async function assignCodeToStudent(sub: IIdCardSubmission, studentMongoId: any, byUserId?: string): Promise<{ code: string; password: string } | void> {
  const student: any = await Student.findById(studentMongoId).select('studentId biometricId userId phone +loginPassword').populate('userId', 'fullName email isActive');
  if (!student?.userId) {
    sub.note = 'The matched student has no login account';
    await sub.save();
    return;
  }
  const before = student.studentId;
  let code = '';
  for (let attempt = 0; attempt < 5 && !code; attempt++) {
    const candidate = await nextSclrCode();
    try {
      const r = await Student.updateOne({ _id: student._id, studentId: before }, { $set: { studentId: candidate, biometricId: candidate } });
      if (r.modifiedCount) code = candidate;
    } catch (err: any) {
      if (err?.code !== 11000) throw err; // taken a moment ago: try the next one
    }
  }
  if (!code) {
    sub.note = 'Could not find a free SCLR code';
    await sub.save();
    return;
  }
  await saveContactDetails(student, sub.email, sub.phone);
  const password = await passwordFor(student);
  await AuditLog.create({
    userId: byUserId,
    userRole: byUserId ? 'ADMIN' : 'SYSTEM',
    action: 'ID_CARD_ASSIGNED',
    resource: 'STUDENT',
    metadata: { via: 'ID_CARD_FORM', from: before, to: code, name: student.userId.fullName },
  }).catch(() => undefined);
  await giveIdCard(sub, student._id, code, `Verified; ID card ${code} given to ${student.userId.fullName} (was ${before})`, byUserId);
  return { code, password };
}

/**
 * Students waiting for their ID card on the eSSL machine: as soon as the machine lists their code,
 * their login (ID card number + password) is emailed to their registered email. Runs every few minutes.
 */
export async function sendLoginsForCardsOnMachine(): Promise<number> {
  const waiting: any[] = await Student.find({ 'idCardPending.code': { $exists: true } }).select('idCardPending').lean();
  let sent = 0;
  for (const s of waiting) {
    const code = String(s.idCardPending.code || '');
    const onMachine = await BiometricDeviceUser.exists({ pin: { $in: [code, code.toUpperCase(), code.toLowerCase()] } });
    if (!onMachine) continue;
    const sub = s.idCardPending.submissionId ? await IdCardSubmission.findById(s.idCardPending.submissionId) : null;
    if (!sub) {
      await Student.updateOne({ _id: s._id }, { $unset: { idCardPending: 1 }, $set: { idCardOnMachineAt: new Date() } });
      continue;
    }
    await Student.updateOne({ _id: s._id }, { $set: { idCardOnMachineAt: new Date() } });
    try {
      await sendLoginFor(sub, String(s._id));
      sub.note = `ID card ${code} is on the eSSL machine; login emailed to ${sub.emailedTo}`;
      await sub.save();
      sent++;
    } catch {
      /* EMAIL_FAILED with the reason is saved on the answer; it is tried again next round */
      await Student.updateOne({ _id: s._id }, { $set: { idCardPending: s.idCardPending } });
    }
  }
  if (sent) console.log(`🪪 ${sent} ID card login(s) emailed (card now on the eSSL machine)`);
  return sent;
}

export function startMachineLoginWatcher() {
  const run = () => sendLoginsForCardsOnMachine().catch((e) => console.warn('🪪 ID card login check failed:', e?.message || e));
  setTimeout(run, 90000);
  return setInterval(run, 5 * 60000);
}

/**
 * New-student answers are never created automatically: they wait for an admin to verify them.
 * This only writes down what the admin should know (missing name, bad email, already a student).
 */
async function precheckNewStudent(sub: IIdCardSubmission) {
  const problems: string[] = [];
  if (!sub.name.trim()) problems.push('no name on the form');
  if (!EMAIL_RE.test(sub.email)) problems.push(`"${sub.email || 'no email'}" is not a valid email`);
  const sameEmail: any = EMAIL_RE.test(sub.email) ? await User.findOne({ email: sub.email }).select('role').lean() : null;
  const emailStudent: any = sameEmail ? await Student.findOne({ userId: sameEmail._id }).select('studentId').lean() : null;
  const phone = normalizePhone(sub.phone);
  const phoneStudent: any = phone.length === 10 ? await Student.findOne({ phone: new RegExp(`${phone.split('').join('\\D*')}$`) }).select('studentId').lean() : null;
  const who = emailStudent || phoneStudent;
  if (who) {
    sub.studentId = who._id;
    sub.loginId = who.studentId;
    const earlier = await IdCardSubmission.findOne({ _id: { $ne: sub._id }, form: 'NEW_STUDENT', studentId: who._id, status: 'SENT' }).select('_id');
    if (earlier) {
      sub.status = 'DUPLICATE';
      sub.note = `Filled the form again; ${who.studentId} was already verified and emailed`;
      return sub.save();
    }
    if (await hasIdCard(who._id)) problems.push(`already a student with an ID card (${who.studentId})`);
    else {
      sub.note = `Registered student ${who.studentId} (matched by ${emailStudent ? 'email' : 'phone'}). Verify to give the ID card number.`;
      return sub.save();
    }
  } else if (sameEmail && sameEmail.role !== 'STUDENT') {
    problems.push('this email belongs to a staff account');
  } else if (!problems.length) {
    const sameName = await sameNameWithoutCard(sub.name);
    if (sameName.length) {
      sub.note = `Maybe already in ScholarLogic: same name as ${sameName.map((c) => `${c.fullName} (${c.studentId})`).join(', ')}, without an ID card. When you verify, choose if it is the same student.`.slice(0, 500);
      return sub.save();
    }
    const reg: any = await pendingRegistrationFor(sub.email, sub.phone);
    if (reg) {
      sub.note = `Also filled the registration form as "${reg.fullName}" (${reg.submittedAt.toISOString().slice(0, 10)}), not verified yet. Verifying here makes ONE student from both forms and closes that registration.`;
      return sub.save();
    }
  }
  sub.note = problems.length ? `Check before verifying: ${problems.join('; ')}` : 'Waiting for admin verification. The ID card number and password are given when verified.';
  return sub.save();
}

/**
 * A student who fills the new-student ID card form twice leaves two answers. Keep one per person (same email
 * or phone): an answer already handled (verified / emailed) wins, otherwise the newest; the other waiting
 * answers become DUPLICATE with a note, so the admin sees each person once. Returns how many were marked.
 */
export async function markRepeatNewStudentAnswers(): Promise<number> {
  const subs = await IdCardSubmission.find({ form: 'NEW_STUDENT', status: { $nin: ['DELETED', 'IGNORED', 'DUPLICATE'] } })
    .sort({ submittedAt: -1 })
    .select('status email phone submittedAt loginId studentId');
  const waiting = (s: IIdCardSubmission) => s.status === 'NEEDS_REVIEW';
  const ordered = [...subs.filter((s) => !waiting(s)), ...subs.filter(waiting)];
  const keeper = new Map<string, IIdCardSubmission>();
  let marked = 0;
  for (const s of ordered) {
    const keys: string[] = [];
    const e = String(s.email || '').trim().toLowerCase();
    if (EMAIL_RE.test(e)) keys.push(`e:${e}`);
    const p = normalizePhone(s.phone);
    if (p.length === 10) keys.push(`p:${p}`);
    const kept = keys.map((k) => keeper.get(k)).find(Boolean);
    if (kept && waiting(s)) {
      const day = (d?: Date) => (d ? d.toISOString().slice(0, 10) : '');
      s.status = 'DUPLICATE';
      s.note = waiting(kept)
        ? `Filled the form again on ${day(kept.submittedAt)}: verify that newer answer instead`
        : `Filled the form again; already handled on the answer of ${day(kept.submittedAt)}${kept.loginId ? ` (${kept.loginId})` : ''}`;
      if (!s.studentId && kept.studentId) s.studentId = kept.studentId;
      await s.save();
      marked += 1;
      continue;
    }
    for (const k of keys) if (!keeper.has(k)) keeper.set(k, s);
  }
  return marked;
}

/** Stores one answer from the sheet the first time it is seen, then processes it */
async function ingest(payload: any, form: IdCardFormKind): Promise<'new' | 'known' | 'empty'> {
  const fields = readFields(payload);
  fields.idCardCode = form === 'STUDENT_INFO' ? await resolveIdCode(fields.idCardRaw) : '';
  if (!fields.name && !fields.email && !fields.idCardRaw) return 'empty';
  const submittedAt = payload?.submittedAt && !Number.isNaN(new Date(payload.submittedAt).getTime()) ? new Date(payload.submittedAt) : new Date();
  const externalSubmissionId =
    String(payload?.submissionId || '').trim() || `auto-${crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)}`;
  if (await IdCardSubmission.exists({ externalSubmissionId })) return 'known';
  let sub: IIdCardSubmission;
  try {
    sub = await IdCardSubmission.create({ externalSubmissionId, form, submittedAt, ...fields });
  } catch (err: any) {
    if (err?.code === 11000) return 'known'; // two syncs at once
    throw err;
  }
  if (form === 'NEW_STUDENT') await precheckNewStudent(sub);
  else await processNew(sub);
  return 'new';
}

export interface IdCardSyncResult {
  form: IdCardFormKind;
  at: Date;
  ok: boolean;
  trigger: 'manual' | 'auto';
  message: string;
  total: number;
  added: number;
}

const FORMS: Record<IdCardFormKind, { label: string; url: () => string; secret: () => string; envNames: string }> = {
  STUDENT_INFO: { label: 'Student info form', url: () => env.IDCARD_FORM_SYNC_URL, secret: () => env.IDCARD_FORM_SECRET, envNames: 'IDCARD_FORM_SYNC_URL / IDCARD_FORM_SECRET' },
  NEW_STUDENT: { label: 'New student ID card form', url: () => env.NEWID_FORM_SYNC_URL, secret: () => env.NEWID_FORM_SECRET, envNames: 'NEWID_FORM_SYNC_URL / NEWID_FORM_SECRET' },
};
const FORM_KINDS = Object.keys(FORMS) as IdCardFormKind[];

const lastSync: Partial<Record<IdCardFormKind, IdCardSyncResult>> = {};
// One sync at a time across both forms: new SCLR codes and "already emailed" checks never race
let running: Promise<unknown> = Promise.resolve();
export const getLastIdCardSync = () => FORM_KINDS.map((k) => lastSync[k]).filter(Boolean) as IdCardSyncResult[];
export const isFormConfigured = (form: IdCardFormKind) => !!(FORMS[form].url() && FORMS[form].secret());
export const isIdCardSyncConfigured = () => FORM_KINDS.some(isFormConfigured);
export const connectedForms = () => FORM_KINDS.filter(isFormConfigured);

async function doSync(form: IdCardFormKind, trigger: 'manual' | 'auto'): Promise<IdCardSyncResult> {
  const cfg = FORMS[form];
  const result: IdCardSyncResult = { form, at: new Date(), ok: false, trigger, message: '', total: 0, added: 0 };
  if (!isFormConfigured(form)) {
    result.message = `${cfg.label} is not connected yet (${cfg.envNames} in backend .env)`;
    return result;
  }
  try {
    let body: any;
    let lastError = '';
    // Google sometimes serves an error page for the Apps Script redirect: retry a few times
    for (let attempt = 1; attempt <= 4 && !body; attempt++) {
      try {
        const res = await fetch(cfg.url(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: cfg.secret() }),
          redirect: 'follow',
          signal: AbortSignal.timeout(45000),
        });
        body = JSON.parse(await res.text());
      } catch (err: any) {
        body = undefined;
        lastError =
          err?.name === 'TimeoutError'
            ? 'Google did not respond in time'
            : err instanceof SyntaxError
              ? 'Google returned a web page instead of data: check the web app is deployed with access "Anyone" and the URL ends in /exec'
              : String(err?.message || err);
        if (attempt < 4) await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
    if (!body) throw new Error(lastError);
    if (!body.success) throw new Error(body.message || 'Google Apps Script refused the request');
    if (!Array.isArray(body.responses)) throw new Error('Google answered without responses: check the secret in the Apps Script');
    result.total = body.responses.length;
    for (const payload of body.responses) if ((await ingest(payload, form)) === 'new') result.added += 1;
    if (form === 'NEW_STUDENT') await markRepeatNewStudentAnswers();
    result.ok = true;
    result.message = `${cfg.label}: ${result.added} new answer${result.added === 1 ? '' : 's'} (${result.total} on the form)`;
  } catch (err: any) {
    result.message = `${cfg.label}: ${String(err?.message || err)}`;
  }
  return result;
}

/** Reads every connected form (or one), one after the other */
export async function syncIdCardForm(trigger: 'manual' | 'auto' = 'manual', only?: IdCardFormKind): Promise<IdCardSyncResult[]> {
  const kinds = only ? [only] : connectedForms();
  const job = running.then(async () => {
    const out: IdCardSyncResult[] = [];
    for (const k of kinds) {
      const r = await doSync(k, trigger);
      lastSync[k] = r;
      out.push(r);
    }
    return out;
  });
  running = job.catch(() => undefined);
  return job;
}

export function startIdCardFormSync() {
  const minutes = Number(env.GOOGLE_FORM_SYNC_INTERVAL_MINUTES) || 5;
  if (!isIdCardSyncConfigured()) return null;
  const run = () =>
    syncIdCardForm('auto')
      .then((results) =>
        results.forEach((r) => {
          if (!r.ok) console.warn(`⚠️ ID card form sync failed: ${r.message}`);
          else if (r.added) console.log(`🪪 ${r.message}`);
        })
      )
      .catch(() => undefined);
  setTimeout(run, 20000);
  console.log(`🪪 ID card forms read every ${minutes} min: ${connectedForms().map((k) => FORMS[k].label).join(', ')}`);
  return setInterval(run, minutes * 60000);
}
