import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { authenticateUser, authorizeRoles, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../middleware/errorHandler';
import { IdCardSubmission } from '../models/IdCardSubmission';
import { connectedForms, createStudentFrom, getLastIdCardSync, markRepeatNewStudentAnswers, nextSclrCode, sendLoginFor, syncIdCardForm } from '../services/idCardFormService';
import { applyPhotoToStudent, driveIdFrom, lastPhotoSync, storedPhotoUrls, syncFormPhotos } from '../services/formPhotoService';

/** Admin → ID Card Form: answers to the "Student info" form, which ones got their login, and the ones to check */
const router = Router();
router.use(authenticateUser, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

const view = (s: any, photos: Map<string, string> = new Map()) => ({
  _id: s._id,
  form: s.form || 'STUDENT_INFO',
  submittedAt: s.submittedAt,
  name: s.name,
  phone: s.phone,
  email: s.email,
  course: s.course,
  education: s.education,
  idCardRaw: s.idCardRaw,
  idCardCode: s.idCardCode,
  idCardPicUrl: s.idCardPicUrl,
  // The photo saved on the server (empty until fetched from Google Drive)
  photo: photos.get(driveIdFrom(s.idCardPicUrl)) || '',
  status: s.status,
  note: s.note,
  loginId: s.loginId,
  emailedTo: s.emailedTo,
  emailedAt: s.emailedAt,
  student: s.studentId
    ? {
        _id: s.studentId._id,
        studentId: s.studentId.studentId,
        fullName: s.studentId.userId?.fullName || '',
        phone: s.studentId.phone || '',
        // false = registered but no SCLR ID card yet (the new-student form gives one)
        hasIdCard: [s.studentId.studentId, s.studentId.biometricId].some((c: any) => /^SCLR\d+$/i.test(String(c || ''))),
      }
    : null,
});

router.get(
  '/',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    await markRepeatNewStudentAnswers().catch(() => 0);
    const subs = await IdCardSubmission.find({ status: { $ne: 'DELETED' } })
      .sort({ submittedAt: -1 })
      .limit(1000)
      .populate({ path: 'studentId', select: 'studentId biometricId phone userId', populate: { path: 'userId', select: 'fullName' } })
      .lean();
    const photos = await storedPhotoUrls(subs.map((s: any) => s.idCardPicUrl));
    res.json({ success: true, data: { submissions: subs.map((s) => view(s, photos)), connected: connectedForms(), lastSync: getLastIdCardSync(), photoSync: lastPhotoSync } });
  })
);

// The ID card number the next verified new student will get
router.get(
  '/next-code',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    res.json({ success: true, data: { code: await nextSclrCode() } });
  })
);

router.post(
  '/sync',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const results = await syncIdCardForm('manual');
    if (!results.length) throw new AppError('No form is connected yet', 400, 'NOT_CONNECTED');
    // Fetch new photos too (in the background: the answers are already saved)
    void syncFormPhotos().catch(() => undefined);
    if (results.every((r) => !r.ok)) throw new AppError(results.map((r) => r.message).join(' • '), 502, 'SYNC_FAILED');
    res.json({ success: true, message: results.map((r) => r.message).join(' • '), data: { results } });
  })
);

// Admin checked the answer: email the login to the chosen student (or the matched one)
router.post(
  '/:id/send',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid answer', 400, 'INVALID_ID');
    const sub = await IdCardSubmission.findById(req.params.id);
    if (!sub) throw new AppError('Answer not found', 404, 'NOT_FOUND');
    const studentId = String(req.body?.studentId || sub.studentId || '');
    if (!mongoose.isValidObjectId(studentId)) throw new AppError('Choose the student this answer belongs to', 400, 'MISSING_FIELDS');
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (email) sub.email = email;
    try {
      await sendLoginFor(sub, studentId, req.user?.userId, { to: email || undefined });
    } catch (err: any) {
      throw new AppError(String(err?.message || err), 400, 'SEND_FAILED');
    }
    await applyPhotoToStudent(sub.studentId, sub.idCardPicUrl, true).catch(() => false);
    res.json({ success: true, message: `Login emailed to ${sub.emailedTo}`, data: { submission: { status: sub.status, note: sub.note, emailedTo: sub.emailedTo, emailedAt: sub.emailedAt, loginId: sub.loginId } } });
  })
);

// New-student answer an admin checked (e.g. fixed the email): create the student with the next SCLR code and email
router.post(
  '/:id/create',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid answer', 400, 'INVALID_ID');
    const sub = await IdCardSubmission.findById(req.params.id);
    if (!sub) throw new AppError('Answer not found', 404, 'NOT_FOUND');
    if (sub.form !== 'NEW_STUDENT') throw new AppError('Only answers from the new-student form create students', 400, 'WRONG_FORM');
    if (sub.status === 'SENT' || sub.status === 'ASSIGNED') throw new AppError('This answer already got its ID card number', 400, 'ALREADY_SENT');
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (email) sub.email = email;
    const name = String(req.body?.name || '').trim();
    if (name) sub.name = name;
    const made = await createStudentFrom(sub, req.user?.userId, {
      sameAs: req.body?.sameAs ? String(req.body.sameAs) : undefined,
      allowNew: req.body?.allowNew === true,
    });
    // A student with the same name and no ID card is already in ScholarLogic: the admin chooses first
    if (made && 'sameName' in made) {
      res.json({ success: true, message: sub.note, data: { needsChoice: true, candidates: made.sameName } });
      return;
    }
    // createStudentFrom updates the status on the same document
    if (!['SENT', 'ASSIGNED'].includes(sub.status as string)) throw new AppError(sub.note || 'The ID card could not be given', 400, 'CREATE_FAILED');
    await applyPhotoToStudent(sub.studentId, sub.idCardPicUrl, true).catch(() => false);
    res.json({
      success: true,
      message: sub.note,
      data: {
        submission: { status: sub.status, note: sub.note, loginId: sub.loginId },
        idCardNumber: (made as any)?.code || sub.loginId,
        password: (made as any)?.password || '',
        emailed: (sub.status as string) === 'SENT',
        emailedTo: sub.emailedTo,
      },
    });
  })
);

// ID card given but not on the eSSL machine yet: an admin can email the login now anyway
router.post(
  '/:id/send-login-now',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid answer', 400, 'INVALID_ID');
    const sub = await IdCardSubmission.findById(req.params.id);
    if (!sub?.studentId) throw new AppError('This answer has no student yet', 404, 'NOT_FOUND');
    try {
      await sendLoginFor(sub, String(sub.studentId), req.user?.userId);
    } catch (err: any) {
      throw new AppError(String(err?.message || err), 400, 'SEND_FAILED');
    }
    res.json({ success: true, message: `Login emailed to ${sub.emailedTo}` });
  })
);

// Delete an answer from this list. Kept hidden (not erased) so the next form check doesn't bring it back.
// A student who was already created or emailed stays as they are.
router.delete(
  '/:id',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid answer', 400, 'INVALID_ID');
    const sub = await IdCardSubmission.findById(req.params.id);
    if (!sub) throw new AppError('Answer not found', 404, 'NOT_FOUND');
    sub.status = 'DELETED';
    sub.note = `Deleted by an admin. Before: ${sub.note}`.slice(0, 500);
    if (req.user?.userId) sub.reviewedById = new mongoose.Types.ObjectId(req.user.userId);
    await sub.save();
    res.json({ success: true, message: `Answer from ${sub.name || 'this person'} deleted` });
  })
);

router.post(
  '/:id/ignore',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid answer', 400, 'INVALID_ID');
    const sub = await IdCardSubmission.findById(req.params.id);
    if (!sub) throw new AppError('Answer not found', 404, 'NOT_FOUND');
    if (sub.status === 'SENT') throw new AppError('This login was already sent', 400, 'ALREADY_SENT');
    sub.status = 'IGNORED';
    sub.note = `Dismissed by an admin. Before: ${sub.note}`.slice(0, 500);
    if (req.user?.userId) sub.reviewedById = new mongoose.Types.ObjectId(req.user.userId);
    await sub.save();
    res.json({ success: true, data: { submission: { status: sub.status, note: sub.note } } });
  })
);

export default router;
