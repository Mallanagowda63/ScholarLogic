import mongoose from 'mongoose';
import { queueStudentUpdateEmail, shouldEmail } from './studentUpdateEmail';
import { Student, IStudent } from '../models/Student';
import { User } from '../models/User';
import { Attendance } from '../models/Attendance';
import { Subject, ISubject } from '../models/tracking/Subject';
import { TrackCourse, ITrackCourse } from '../models/tracking/TrackCourse';
import { Batch, IBatch } from '../models/tracking/Batch';
import {
  StudentBatchAllocation,
  IStudentBatchAllocation,
  ACTIVE_ALLOCATION_STATUSES,
} from '../models/tracking/StudentBatchAllocation';
import { TrainerDailyUpdate, ITrainerDailyUpdate } from '../models/tracking/TrainerDailyUpdate';
import { StudentTimeline, TimelineEventType } from '../models/tracking/StudentTimeline';
import { AuthUserPayload } from '../middleware/auth';

export type SubjectJourneyStatus =
  | 'NOT_STARTED'
  | 'UPCOMING'
  | 'BATCH_ALLOCATED'
  | 'ATTENDING'
  | 'RE_ATTENDING'
  | 'COMPLETED'
  | 'MISSED'
  | 'REALLOCATION_REQUIRED'
  | 'ON_HOLD'
  | 'DROPPED';

export const PLACEHOLDER_EMAIL_DOMAIN = 'students.scholarlogic.local';
export const isPlaceholderEmail = (email?: string) => !!email && email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);

const DAY_MS = 86400000;
const startOfDay = (d: Date | string) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

export const isActiveAllocation = (a: Pick<IStudentBatchAllocation, 'status'>) =>
  ACTIVE_ALLOCATION_STATUSES.includes(a.status);

// RUNNING batches past their expected end are shown as DELAYED without mutating the stored status
export const effectiveBatchStatus = (batch: Pick<IBatch, 'status' | 'expectedEndDate'>, now = new Date()) =>
  batch.status === 'RUNNING' && new Date(batch.expectedEndDate).getTime() < startOfDay(now).getTime()
    ? 'DELAYED'
    : batch.status;

export const batchProgress = (batch: Pick<IBatch, 'completedTopicIds'>, subject?: Pick<ISubject, 'topics'> | null) => {
  const total = subject?.topics?.length || 0;
  const completed = (batch.completedTopicIds || []).length;
  return { completed, total, percentage: total ? Math.round((completed / total) * 100) : 0 };
};

// Adds `classDays` teaching days (Mon–Sat) to `from`
const addClassDays = (from: Date, classDays: number) => {
  const d = startOfDay(from);
  let added = 0;
  while (added < classDays) {
    d.setTime(d.getTime() + DAY_MS);
    if (d.getDay() !== 0) added += 1;
  }
  return d;
};

/**
 * Deterministic completion estimate:
 * avgTopicsPerClass = completedTopics / classesConducted
 * remainingClasses  = ceil(remainingTopics / avgTopicsPerClass)
 * expected          = today + remainingClasses teaching days
 * Falls back to the batch's planned end date until there is class data.
 */
export const estimateBatchCompletion = (
  batch: Pick<IBatch, 'completedTopicIds' | 'classesConducted' | 'expectedEndDate' | 'status' | 'actualEndDate'>,
  subject?: Pick<ISubject, 'topics'> | null
) => {
  const { completed, total } = batchProgress(batch, subject);
  if (batch.status === 'COMPLETED') {
    return { expectedDate: batch.actualEndDate || batch.expectedEndDate, basis: 'COMPLETED' as const, avgTopicsPerClass: 0, remainingTopics: 0 };
  }
  const remainingTopics = Math.max(0, total - completed);
  if (!batch.classesConducted || !completed) {
    return { expectedDate: batch.expectedEndDate, basis: 'PLANNED' as const, avgTopicsPerClass: 0, remainingTopics };
  }
  const avgTopicsPerClass = completed / batch.classesConducted;
  const remainingClasses = Math.ceil(remainingTopics / avgTopicsPerClass);
  return {
    expectedDate: remainingTopics === 0 ? new Date() : addClassDays(new Date(), remainingClasses),
    basis: 'PACE' as const,
    avgTopicsPerClass: Math.round(avgTopicsPerClass * 100) / 100,
    remainingTopics,
  };
};

// Window during which a student was actually seated in the batch
const allocationWindow = (a: IStudentBatchAllocation) => ({
  from: startOfDay(a.startDate || a.allocationDate).getTime(),
  to: a.endDate ? startOfDay(a.endDate).getTime() + DAY_MS - 1 : Number.MAX_SAFE_INTEGER,
});

const inWindow = (date: Date, w: { from: number; to: number }) => {
  const t = new Date(date).getTime();
  return t >= w.from && t <= w.to;
};

export const topicsCoveredInAllocation = (a: IStudentBatchAllocation, updates: ITrainerDailyUpdate[]) => {
  const w = allocationWindow(a);
  const ids = new Set<string>();
  updates
    .filter((u) => String(u.batchId) === String(a.batchId) && inWindow(u.date, w))
    .forEach((u) => (u.completedTopicIds || []).forEach((t) => ids.add(String(t))));
  return ids;
};

export const attendanceForAllocation = (a: IStudentBatchAllocation, sessions: any[]) => {
  const w = allocationWindow(a);
  const tally = { present: 0, late: 0, absent: 0, excused: 0, total: 0 };
  sessions
    .filter((s) => String(s.batchId) === String(a.batchId) && inWindow(s.date, w))
    .forEach((s) => {
      const rec = (s.records || []).find((r: any) => String(r.studentId) === String(a.studentId));
      if (!rec) return;
      tally.total += 1;
      if (rec.status === 'PRESENT') tally.present += 1;
      else if (rec.status === 'LATE') tally.late += 1;
      else if (rec.status === 'EXCUSED') tally.excused += 1;
      else tally.absent += 1;
    });
  const attended = tally.present + tally.late;
  return { ...tally, attended, percentage: tally.total ? Math.round((attended / tally.total) * 100) : null };
};

const journeyStatusFromAllocation = (a: IStudentBatchAllocation, batch?: IBatch | null): SubjectJourneyStatus => {
  switch (a.status) {
    case 'BATCH_ALLOCATED':
      return batch && ['RUNNING', 'DELAYED'].includes(batch.status) ? 'ATTENDING' : 'BATCH_ALLOCATED';
    case 'MOVED':
      return 'REALLOCATION_REQUIRED';
    default:
      return a.status as SubjectJourneyStatus;
  }
};

export async function addTimeline(
  studentId: mongoose.Types.ObjectId | string,
  type: TimelineEventType,
  title: string,
  details = '',
  refs: { batchId?: any; subjectId?: any; allocationId?: any } = {},
  actor?: AuthUserPayload,
  date = new Date()
) {
  const entry = await StudentTimeline.create({
    studentId,
    type,
    title,
    details,
    date,
    ...refs,
    byUserId: actor?.userId,
    byName: actor?.fullName || '',
  });
  // Tell the student by email when an admin changed something (batch, subject, status, mode)
  if (shouldEmail(type, title, actor?.role)) queueStudentUpdateEmail(studentId, type, title, details, refs);
  return entry;
}

interface JourneyContext {
  subjectsById: Map<string, ISubject>;
  batchesById: Map<string, any>;
  coursesById: Map<string, ITrackCourse>;
  trainersById: Map<string, { _id: any; fullName: string }>;
  allocationsByStudent: Map<string, IStudentBatchAllocation[]>;
  updates: ITrainerDailyUpdate[];
  sessions: any[];
}

// Loads everything needed to compute journeys for the given students in a few bulk queries
export async function loadJourneyContext(studentIds: mongoose.Types.ObjectId[]): Promise<JourneyContext> {
  const allocations = await StudentBatchAllocation.find({ studentId: { $in: studentIds } }).sort({ allocationDate: 1, createdAt: 1 });
  const batchIds = [...new Set(allocations.map((a) => String(a.batchId)))];
  const [batches, subjects, courses, updates, sessions] = await Promise.all([
    Batch.find({ _id: { $in: batchIds } }).lean(),
    Subject.find({}),
    TrackCourse.find({}),
    TrainerDailyUpdate.find({ batchId: { $in: batchIds } }),
    Attendance.find({ batchId: { $in: batchIds } }).lean(),
  ]);
  const trainerIds = [...new Set(batches.map((b: any) => b.trainerId && String(b.trainerId)).filter(Boolean))];
  const trainers = await User.find({ _id: { $in: trainerIds } }).select('fullName').lean();

  const allocationsByStudent = new Map<string, IStudentBatchAllocation[]>();
  allocations.forEach((a) => {
    const key = String(a.studentId);
    if (!allocationsByStudent.has(key)) allocationsByStudent.set(key, []);
    allocationsByStudent.get(key)!.push(a);
  });

  return {
    subjectsById: new Map(subjects.map((s) => [String(s._id), s])),
    batchesById: new Map(batches.map((b: any) => [String(b._id), b])),
    coursesById: new Map(courses.map((c) => [String(c._id), c])),
    trainersById: new Map(trainers.map((t: any) => [String(t._id), t])),
    allocationsByStudent,
    updates,
    sessions,
  };
}

const describeBatch = (batch: any, ctx: JourneyContext) =>
  batch
    ? {
        _id: batch._id,
        batchCode: batch.batchCode,
        timing: batch.timing,
        mode: batch.mode,
        status: effectiveBatchStatus(batch),
        startDate: batch.startDate,
        expectedEndDate: batch.expectedEndDate,
        trainer: batch.trainerId ? ctx.trainersById.get(String(batch.trainerId)) || null : null,
      }
    : null;

// A date written in a class-sheet cell, e.g. "Attending from 27th oct" → 27 Oct. The year is the one that puts the
// date closest before the day the sheet was recorded (a date more than 2 months after that is taken as last year).
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function dateInText(text: string, recorded: Date | null): Date | null {
  const t = String(text || '').toLowerCase();
  const m = t.match(/(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:of\s*)?[-/ ]?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*,?\s*(\d{4}))?/);
  const alt = m ? null : t.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})(?:st|nd|rd|th)?\b(?:\s*,?\s*(\d{4}))?/);
  if (!m && !alt) return null;
  const day = Number(m ? m[1] : alt![2]);
  const month = MONTHS.indexOf(m ? m[2] : alt![1]);
  if (day < 1 || day > 31 || month < 0) return null;
  const ref = recorded || new Date();
  const yearText = m ? m[3] : alt![3];
  let year = yearText ? Number(yearText) : ref.getFullYear();
  let d = new Date(year, month, day);
  if (!yearText && d.getTime() - ref.getTime() > 60 * DAY_MS) d = new Date(--year, month, day);
  return d;
}

export function buildJourney(student: IStudent | any, ctx: JourneyContext) {
  const allocations = ctx.allocationsByStudent.get(String(student._id)) || [];
  const course = student.enrollment?.courseId ? ctx.coursesById.get(String(student.enrollment.courseId)) : undefined;
  const orderedCourseSubjects = course ? [...course.subjects].sort((a, b) => a.order - b.order) : [];

  // Status from the office class sheet, per subject (only used when the subject has no batch seat here)
  const sheetBySubject = new Map<string, { status: string; raw: string; section?: string; source?: string; importedAt?: Date }>(
    (student.sheetStatuses || []).map((x: any) => [String(x.subjectId), { status: x.status, raw: x.raw, section: x.section, source: x.source, importedAt: x.importedAt }])
  );

  // Subjects in the course plus any subject the student was allocated (or has a sheet status) outside it
  const subjectIds = [
    ...orderedCourseSubjects.map((cs) => String(cs.subjectId)),
    ...allocations.map((a) => String(a.subjectId)),
    ...[...sheetBySubject.keys()],
  ].filter((id, i, arr) => arr.indexOf(id) === i);

  const hasStartedAnything = allocations.length > 0 || [...sheetBySubject.values()].some((x) => x.status !== 'UPCOMING');

  const subjects = subjectIds.map((subjectId) => {
    const subject = ctx.subjectsById.get(subjectId);
    const courseEntry = orderedCourseSubjects.find((cs) => String(cs.subjectId) === subjectId);
    const subjectAllocations = allocations.filter((a) => String(a.subjectId) === subjectId);
    const latest = subjectAllocations[subjectAllocations.length - 1];
    const latestBatch = latest ? ctx.batchesById.get(String(latest.batchId)) : null;

    const sheet = latest ? undefined : sheetBySubject.get(subjectId);
    const durationDays = courseEntry?.expectedDurationDays || subject?.expectedDurationDays || 30;
    // Attending by the class sheet (or marked by admin): it started on the date written in the sheet, else on the day it
    // was recorded. Once the subject's planned days have passed it is NOT counted as completed (since 2026-12-30):
    // it stays "attending, planned time over" until the student is put in a real batch or marked completed
    let sheetStart: Date | null = null;
    let sheetEnd: Date | null = null;
    let doneByTime = false;
    if (sheet && ['ATTENDING', 'RE_ATTENDING'].includes(sheet.status)) {
      const recorded = sheet.importedAt ? new Date(sheet.importedAt) : null;
      sheetStart = dateInText(sheet.raw, recorded) || recorded;
      if (sheetStart) {
        sheetEnd = new Date(sheetStart.getTime() + durationDays * DAY_MS);
        doneByTime = sheetEnd.getTime() <= Date.now();
      }
    }
    const covered = new Set<string>();
    if (subjectAllocations.some((a) => a.status === 'COMPLETED') || sheet?.status === 'COMPLETED') {
      (subject?.topics || []).forEach((t) => covered.add(String(t._id)));
    } else {
      subjectAllocations.forEach((a) => topicsCoveredInAllocation(a, ctx.updates).forEach((t) => covered.add(t)));
    }
    const topics = (subject?.topics || [])
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((t) => ({ _id: t._id, title: t.title, order: t.order, completed: covered.has(String(t._id)) }));
    const completedCount = topics.filter((t) => t.completed).length;
    const currentTopic = topics.find((t) => !t.completed) || null;

    let status: SubjectJourneyStatus;
    if (latest) status = journeyStatusFromAllocation(latest, latestBatch);
    else if (sheet) status = sheet.status as SubjectJourneyStatus;
    else status = hasStartedAnything ? 'UPCOMING' : 'NOT_STARTED';

    const history = subjectAllocations
      .slice()
      .reverse()
      .map((a) => {
        const b = ctx.batchesById.get(String(a.batchId));
        return {
          _id: a._id,
          status: a.status,
          allocationDate: a.allocationDate,
          startDate: a.startDate,
          endDate: a.endDate,
          reason: a.reason,
          remarks: a.remarks,
          mode: a.mode,
          previousAllocationId: a.previousAllocationId,
          batch: describeBatch(b, ctx),
          attendance: attendanceForAllocation(a, ctx.sessions),
          topicsCovered: topicsCoveredInAllocation(a, ctx.updates).size,
        };
      });

    const totalAttendance = history.reduce(
      (acc, h) => ({ attended: acc.attended + h.attendance.attended, total: acc.total + h.attendance.total }),
      { attended: 0, total: 0 }
    );

    return {
      subjectId,
      name: subject?.name || 'Subject',
      code: subject?.code || '',
      order: courseEntry?.order ?? 999,
      inCourse: !!courseEntry,
      expectedDurationDays: durationDays,
      status,
      // Where the status came from when there is no batch seat: the office class sheet, as written there
      // planOver: the planned days for this subject have passed but nobody has put them in a batch or marked it completed
      sheetNote: sheet ? { raw: sheet.raw, section: sheet.section || '', manual: sheet.source === 'admin', planOver: doneByTime, plannedEnd: sheetEnd } : null,
      progress: { completed: completedCount, total: topics.length, percentage: topics.length ? Math.round((completedCount / topics.length) * 100) : 0 },
      topics,
      currentTopic,
      currentAllocationId: latest && isActiveAllocation(latest) ? latest._id : null,
      latestAllocationId: latest?._id || null,
      batch: describeBatch(latestBatch, ctx),
      startDate: latest?.startDate || sheetStart || null,
      expectedEndDate: latestBatch ? estimateBatchCompletion(latestBatch, subject).expectedDate : sheetEnd,
      attendance: {
        ...totalAttendance,
        percentage: totalAttendance.total ? Math.round((totalAttendance.attended / totalAttendance.total) * 100) : null,
      },
      reallocations: history.filter((h) => h.previousAllocationId).length,
      history,
    };
  });

  subjects.sort((a, b) => a.order - b.order);

  // A real batch seat first; otherwise what the office class sheet says they are doing now
  const current =
    subjects.find((s) => s.currentAllocationId) ||
    subjects.find((s) => s.sheetNote && ['ATTENDING', 'RE_ATTENDING'].includes(s.status)) ||
    subjects.find((s) => s.sheetNote && s.status === 'BATCH_ALLOCATED') ||
    null;
  const completed = subjects.filter((s) => s.status === 'COMPLETED');
  const needsReallocation = subjects.find((s) => ['MISSED', 'REALLOCATION_REQUIRED', 'ON_HOLD', 'DROPPED'].includes(s.status));
  const next =
    subjects.find((s) => s !== current && !['COMPLETED', 'ATTENDING', 'RE_ATTENDING', 'BATCH_ALLOCATED'].includes(s.status)) || null;

  const trainingStatus = student.enrollment?.status || 'ACTIVE';
  let allocationStatus: 'ALLOCATED' | 'WAITING' | 'REALLOCATION_REQUIRED' | 'COMPLETED' | 'NOT_ENROLLED' | 'PAUSED';
  if (!course) allocationStatus = 'NOT_ENROLLED';
  else if (trainingStatus === 'ON_HOLD' || trainingStatus === 'DROPPED') allocationStatus = 'PAUSED';
  else if (needsReallocation) allocationStatus = 'REALLOCATION_REQUIRED';
  // Only the class sheet says they attend and its planned days are over: no real batch, so they wait for one
  else if (current && !current.currentAllocationId && current.sheetNote?.planOver) allocationStatus = 'WAITING';
  else if (current) allocationStatus = 'ALLOCATED';
  else if (subjects.length > 0 && completed.length === subjects.length) allocationStatus = 'COMPLETED';
  else allocationStatus = 'WAITING';

  // Expected course completion: current subject's estimate + planned duration of what's left after it
  let expectedCompletion: Date | null = null;
  if (course) {
    const base = current?.expectedEndDate ? new Date(current.expectedEndDate) : new Date();
    const remainingDays = subjects
      .filter((s) => s !== current && s.status !== 'COMPLETED')
      .reduce((sum, s) => sum + (s.expectedDurationDays || 0), 0);
    expectedCompletion = subjects.length && completed.length === subjects.length
      ? (completed[completed.length - 1]?.history[0]?.endDate as Date) || new Date()
      : new Date(base.getTime() + remainingDays * DAY_MS);
  }

  const totalTopics = subjects.reduce((s, x) => s + x.progress.total, 0);
  const doneTopics = subjects.reduce((s, x) => s + x.progress.completed, 0);

  return {
    course: course ? { _id: course._id, name: course.name, code: course.code, durationMonths: course.durationMonths } : null,
    subjects,
    current,
    next,
    completedCount: completed.length,
    allocationStatus,
    trainingStatus,
    expectedCompletion,
    overallProgress: totalTopics ? Math.round((doneTopics / totalTopics) * 100) : 0,
    missedCount: allocations.filter((a) => a.status === 'MISSED').length,
    reallocatedCount: allocations.filter((a) => a.previousAllocationId).length,
  };
}

// Current subject finishes soon: 75%+ of topics done, or its batch is expected to end within 14 days
export const isCompletingSoon = (current: { progress: { percentage: number }; expectedEndDate: Date | string | null } | null) => {
  if (!current) return false;
  if (current.progress.percentage >= 75) return true;
  return !!current.expectedEndDate && new Date(current.expectedEndDate).getTime() - Date.now() <= 14 * DAY_MS;
};

export async function getStudentJourney(studentMongoId: string) {
  const student = await Student.findById(studentMongoId).populate('userId', 'fullName email');
  if (!student) return null;
  const ctx = await loadJourneyContext([student._id]);
  return { student, journey: buildJourney(student, ctx) };
}

export async function nextBatchCode(subjectId: string) {
  const subject = await Subject.findById(subjectId);
  if (!subject) return null;
  const existing = await Batch.find({ batchCode: new RegExp(`^${subject.code}-B\\d+$`) }).select('batchCode').lean();
  const max = existing.reduce((m, b: any) => Math.max(m, Number(String(b.batchCode).split('-B')[1]) || 0), 0);
  return `${subject.code}-B${String(max + 1).padStart(2, '0')}`;
}
