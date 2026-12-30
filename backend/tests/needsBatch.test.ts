import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { seedDatabase } from '../src/scripts/seed';
import { Student } from '../src/models/Student';
import { User } from '../src/models/User';
import { Subject } from '../src/models/tracking/Subject';
import { TrackCourse } from '../src/models/tracking/TrackCourse';
import { questionFrom } from '../src/services/helperText';

// Class sheet said "attending", the subject's planned days are over, no real batch: the subject is NOT counted as
// completed; Scholar Assistant lists the student as "needs a batch" and can mark the subject.
describe('Needs a batch (class sheet, planned time over)', () => {
  let admin = '';
  let studentId = '';
  let subjectId = '';
  const auth = () => ({ Authorization: `Bearer ${admin}` });

  beforeAll(async () => {
    await connectDB();
    await seedDatabase();
    admin = (await request(app).post('/api/auth/login').send({ email: 'admin@scholarlogic.edu', password: 'Admin@123' })).body.data.tokens.accessToken;
    const subject = await Subject.create({ name: 'Sheet Python', code: 'SHPY', expectedDurationDays: 30, topics: [{ title: 'Basics', order: 1 }] });
    const course = await TrackCourse.create({ name: 'Sheet Course', code: 'SHC', durationMonths: 3, subjects: [{ subjectId: subject._id, order: 1, expectedDurationDays: 30 }] });
    const user = await User.create({ email: 'sheet.student@example.com', passwordHash: 'x'.repeat(20), fullName: 'Sheet Student', role: 'STUDENT' });
    const st = await Student.create({
      userId: user._id,
      studentId: 'SHEET-01',
      phone: '9876511111',
      enrollment: { courseId: course._id, status: 'ACTIVE', mode: 'OFFLINE' },
      sheetStatuses: [{ subjectId: subject._id, status: 'ATTENDING', raw: 'Python attending', section: 'B1', source: 'sheet', importedAt: new Date(Date.now() - 60 * 86400000) }],
    });
    studentId = String(st._id);
    subjectId = String(subject._id);
  });
  afterAll(async () => {
    await disconnectDB();
  });

  it('understands the question', () => {
    expect(questionFrom('who needs a batch')?.id).toBe('NEEDS_BATCH');
    expect(questionFrom('planned time over students')?.id).toBe('NEEDS_BATCH');
  });

  it('the subject stays current (not completed) and the student is listed', async () => {
    const list = await request(app).get('/api/tracking/students').set(auth());
    const me = list.body.data.students.find((s: any) => s._id === studentId);
    expect(me.currentSubject?.name).toBe('Sheet Python');
    expect(me.currentSubject?.planOver).toBe(true);

    const ans = await request(app).get('/api/admin/helper/answer').query({ q: 'who needs a batch' }).set(auth());
    expect(ans.body.data.answer?.id || ans.body.data.id).toBe('NEEDS_BATCH');
    const card = await request(app).get(`/api/admin/helper/students/${studentId}`).set(auth());
    expect(card.body.data.planOver?.subject).toBe('Sheet Python');
  });

  it('"Mark completed" from Scholar Assistant ends it', async () => {
    const res = await request(app).post(`/api/admin/helper/students/${studentId}/subject-status`).set(auth()).send({ subjectId, status: 'COMPLETED' });
    expect(res.status).toBe(200);
    const card = await request(app).get(`/api/admin/helper/students/${studentId}`).set(auth());
    expect(card.body.data.planOver).toBeNull();
  });
});
