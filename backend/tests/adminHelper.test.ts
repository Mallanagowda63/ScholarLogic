import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { seedDatabase } from '../src/scripts/seed';
import { Student } from '../src/models/Student';
import { User } from '../src/models/User';
import { HelperLog } from '../src/models/HelperLog';
import { factsFromMessage, howToFor, intentsIn, nameScore, phoneFrom, questionFrom, sclrCodeFrom } from '../src/services/helperText';

describe('Admin Helper: text rules (no AI)', () => {
  it('reads an SCLR code in any form', () => {
    for (const q of ['SCLR045', 'sclr 45', 'Sclr-045', 'SCLR45', 'sclr045', 'S C L R 45', 'sclr#45', '45', '045']) expect(sclrCodeFrom(q)).toBe('SCLR045');
    expect(sclrCodeFrom('SCLR1000')).toBe('SCLR1000');
    expect(sclrCodeFrom('9876543210')).toBe(''); // a phone number is not a code
    expect(sclrCodeFrom('varun')).toBe('');
    expect(sclrCodeFrom('0')).toBe('');
  });

  it('reads phone numbers with or without +91, spaces and dashes', () => {
    for (const q of ['+91 98765 43210', '+919876543210', '919876543210', '098765-43210', '98765 43210', '(+91) 98765-43210', '9876543210']) expect(phoneFrom(q)).toBe('9876543210');
    expect(phoneFrom('12345')).toBe('');
    expect(phoneFrom('1234567890')).toBe(''); // Indian mobiles start with 6-9
    expect(phoneFrom('varun 98765')).toBe('');
  });

  it('matches misspelled and partial names, closest first', () => {
    expect(nameScore('varun', 'Varun C')).toBeLessThan(Infinity);
    expect(nameScore('var', 'Varun Kumar')).toBeLessThan(Infinity);
    expect(nameScore('sakshm', 'Saksham')).toBeLessThan(Infinity);
    expect(nameScore('saksham', 'Saksham Sharma')).toBeLessThan(nameScore('sakshm', 'Saksham Sharma'));
    expect(nameScore('basheer', 'Bashir Ahmed')).toBeLessThan(Infinity);
    expect(nameScore('varun', 'Sanjana')).toBe(Infinity);
    expect(nameScore('ravi', 'Arun')).toBe(Infinity);
  });

  it('picks codes, phones, emails and names out of a pasted WhatsApp login request', () => {
    const msg = `[24/12/26, 10:15 am] Varun C: Hi mam, I am Varun C from SCLR 405 batch. I can't log in, password is not working.
My number is +91 98450-12345 and mail varun.c@gmail.com. Also my friend sclr-46 has the same problem.`;
    const f = factsFromMessage(msg);
    expect(f.codes).toEqual(expect.arrayContaining(['SCLR405', 'SCLR046']));
    expect(f.phones).toEqual(['9845012345']);
    expect(f.emails).toEqual(['varun.c@gmail.com']);
    expect(f.names).toContain('Varun C');
    expect(f.intents[0].intent).toBe('LOGIN');
  });

  it('suggests the right button from keywords', () => {
    expect(intentsIn('sir I was absent yesterday').map((i) => i.intent)).toEqual(['ATTENDANCE']);
    expect(intentsIn('when will I get my ID card').map((i) => i.intent)).toEqual(['ID_CARD']);
    expect(intentsIn('need my certificate').map((i) => i.intent)).toEqual(['CERTIFICATE']);
    expect(intentsIn('what is the batch timing').map((i) => i.intent)).toEqual(['BATCH']);
    expect(intentsIn('hello')).toEqual([]);
  });

  it('understands fixed questions about the LMS', () => {
    const id = (q: string) => questionFrom(q)?.id;
    expect(id('how many did login yet')).toBe('LOGGED_IN');
    expect(id('how many students did not login yet')).toBe('NOT_LOGGED_IN');
    expect(id('who never logged in')).toBe('NOT_LOGGED_IN');
    expect(id('how many absent today')).toBe('ABSENT_TODAY');
    expect(id('who has no course')).toBe('NO_COURSE');
    expect(id('running batches')).toBe('BATCHES_RUNNING');
    expect(id('list trainers')).toBe('TRAINERS');
    expect(id('give me the full details of the LMS')).toBe('OVERVIEW');
    expect(questionFrom('how many students in Cloud Computing')).toEqual({ id: 'IN_COURSE_OR_BATCH', arg: 'Cloud Computing' });
    // Names, codes and how-to questions are not counted as questions
    for (const q of ['varun', 'sclr 45', 'send login', 'how do I change batch']) expect(questionFrom(q)).toBeNull();
  });

  it('finds "How do I" help for common tasks', () => {
    expect(howToFor('how do I change batch')[0].id).toBe('change-batch');
    expect(howToFor('add student')[0].id).toBe('add-student');
    expect(howToFor('send login')[0].id).toBe('send-login');
    expect(howToFor('verify id card')[0].id).toBe('verify-id-card');
  });
});

describe('Admin Helper: API', () => {
  let admin: string;
  let trainer: string;
  const made: Record<string, any> = {};

  const token = async (email: string, password: string) => (await request(app).post('/api/auth/login').send({ email, password })).body.data.tokens.accessToken;
  const get = (path: string) => request(app).get(`/api/admin/helper${path}`).set('Authorization', `Bearer ${admin}`);
  const post = (path: string, body: any) => request(app).post(`/api/admin/helper${path}`).set('Authorization', `Bearer ${admin}`).send(body);

  const addStudent = async (code: string, fullName: string, phone: string, email: string) => {
    const user = await User.create({ email, passwordHash: 'x'.repeat(20), fullName, role: 'STUDENT' });
    return Student.create({ userId: user._id, studentId: code, biometricId: code, phone });
  };

  beforeAll(async () => {
    await connectDB();
    await seedDatabase();
    admin = await token('admin@scholarlogic.edu', 'Admin@123');
    trainer = await token('trainer@scholarlogic.edu', 'Trainer@123');
    made.varunK = await addStudent('SCLR045', 'Varun Kumar', '+91 99000 11122', 'varun.kumar@example.com');
    made.varunC = await addStudent('SCLR405', 'Varun C', '98450 12345', 'varun.c@gmail.com');
    made.saksham = await addStudent('SCLR454', 'Saksham Sharma', '9123456780', 'saksham@example.com');
  });
  afterAll(async () => {
    await disconnectDB();
  });

  it('is for admins only', async () => {
    expect((await request(app).get('/api/admin/helper/search?q=varun')).status).toBe(401);
    expect((await request(app).get('/api/admin/helper/search?q=varun').set('Authorization', `Bearer ${trainer}`)).status).toBe(403);
    expect((await request(app).post(`/api/admin/helper/students/${made.varunK._id}/phone`).set('Authorization', `Bearer ${trainer}`).send({ phone: '9000000001' })).status).toBe(403);
  });

  it('"sclr 45", "45" and "Sclr-045" all find SCLR045', async () => {
    for (const q of ['sclr 45', '45', 'Sclr-045', 'SCLR045']) {
      const res = await get(`/search?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(200);
      expect(res.body.data.students.map((s: any) => s.code)).toEqual(['SCLR045']);
      expect(res.body.data.students[0].fullName).toBe('Varun Kumar');
      expect(res.body.data.students[0].login.key).toBe('NEVER');
    }
  });

  it('"varun" finds both Varuns, and "sakshm" finds Saksham', async () => {
    const varun = await get('/search?q=varun');
    expect(varun.body.data.students.map((s: any) => s.code).sort()).toEqual(['SCLR045', 'SCLR405']);
    const typo = await get('/search?q=sakshm');
    expect(typo.body.data.students[0].code).toBe('SCLR454');
  });

  it('finds a student by phone with +91 and spaces, and by email', async () => {
    const res = await get(`/search?q=${encodeURIComponent('+91 98450-12345')}`);
    expect(res.body.data.students.map((s: any) => s.code)).toEqual(['SCLR405']);
    const seeded = await get(`/search?q=${encodeURIComponent('+919876543210')}`);
    expect(seeded.body.data.students[0].fullName).toBe('Alex Morgan');
    const byMail = await get(`/search?q=${encodeURIComponent('saksham@example.com')}`);
    expect(byMail.body.data.students.map((s: any) => s.code)).toEqual(['SCLR454']);
  });

  it('search also gives staff and help topics', async () => {
    const res = await get('/search?q=michael');
    expect(res.body.data.staff.some((u: any) => u.role === 'TRAINER')).toBe(true);
    const help = await get(`/search?q=${encodeURIComponent('how do I change batch')}`);
    expect(help.body.data.help[0].id).toBe('change-batch');
  });

  it('a pasted WhatsApp login request shows the students and suggests "Send login email"', async () => {
    const text = `[24/12/26, 10:15 am] Varun C: Hi mam, this is Varun from SCLR405. I can't log in, password not working. My no. +91 98450 12345`;
    const res = await post('/parse', { text });
    expect(res.status).toBe(200);
    expect(res.body.data.facts.codes).toContain('SCLR405');
    expect(res.body.data.facts.intents[0].intent).toBe('LOGIN');
    // Varun C matched by code, phone and name, so first; Varun Kumar also shows (same first name): she picks
    expect(res.body.data.students[0].code).toBe('SCLR405');
    expect(res.body.data.students.map((s: any) => s.code)).toContain('SCLR045');
    expect(res.body.data.needsPick).toBe(true);
  });

  it('shows the student "everything" card', async () => {
    const res = await get(`/students/${made.varunC._id}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.student.code).toBe('SCLR405');
    expect(d.login.loginId).toBe('SCLR405');
    expect(d.attendance).toHaveProperty('esslDays30');
    expect(Array.isArray(d.batches)).toBe(true);
    expect(Array.isArray(d.registrations)).toBe(true);
    expect(Array.isArray(d.idCardForms)).toBe(true);
  });

  it('a change is logged with before → after, and shown in History', async () => {
    const res = await post(`/students/${made.varunK._id}/phone`, { phone: '+91 90000 00001' });
    expect(res.status).toBe(200);
    expect((await Student.findById(made.varunK._id))!.phone).toBe('9000000001');
    const log: any = await HelperLog.findOne({ action: 'CHANGE_PHONE' }).lean();
    expect(log.studentCode).toBe('SCLR045');
    expect(log.before).toEqual({ phone: '+91 99000 11122' });
    expect(log.after).toEqual({ phone: '9000000001' });
    expect(log.ok).toBe(true);
    const history = await get('/history');
    expect(history.body.data.logs[0].action).toBe('CHANGE_PHONE');
  });

  it('edit details saves only what changed and logs before → after', async () => {
    const res = await post(`/students/${made.varunC._id}/details`, { fullName: 'Varun Chandra', phone: '98450 12345', email: 'varun.c@gmail.com', college: 'RV College', address: '' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Saved 2 changes');
    expect((await User.findById(made.varunC.userId))!.fullName).toBe('Varun Chandra');
    expect((await Student.findById(made.varunC._id))!.college).toBe('RV College');
    const log: any = await HelperLog.findOne({ action: 'EDIT_DETAILS' }).lean();
    expect(log.before).toEqual({ name: 'Varun C', college: '' });
    expect(log.after).toEqual({ name: 'Varun Chandra', college: 'RV College' });
    expect((await post(`/students/${made.varunC._id}/details`, { fullName: 'Varun Chandra' })).status).toBe(400); // nothing changed
    expect((await post(`/students/${made.varunC._id}/details`, { email: 'not-an-email' })).status).toBe(400);
  });

  it('a bad phone is refused, and a failed send is logged too', async () => {
    expect((await post(`/students/${made.varunK._id}/phone`, { phone: '12345' })).status).toBe(400);
    // No email provider in tests: the send fails, nothing is marked as sent, the try is in History
    const send = await post(`/students/${made.saksham._id}/send-login`, {});
    expect(send.status).toBeGreaterThanOrEqual(400);
    expect((await Student.findById(made.saksham._id))!.loginSharedAt).toBeUndefined();
    const failed: any = await HelperLog.findOne({ action: 'SEND_LOGIN' }).lean();
    expect(failed.ok).toBe(false);
  });

  it('changes go through the same rules as the other pages (status needs a reason)', async () => {
    expect((await post(`/students/${made.saksham._id}/status`, { status: 'ON_HOLD', reason: '' })).status).toBe(400);
    const ok = await post(`/students/${made.saksham._id}/status`, { status: 'ON_HOLD', reason: 'Exams at college' });
    expect(ok.status).toBe(200);
    expect((await Student.findById(made.saksham._id))!.enrollment!.status).toBe('ON_HOLD');
  });

  it('"Assigned, not attending" keeps the student and shows in the answers', async () => {
    const res = await post(`/students/${made.varunK._id}/status`, { status: 'ASSIGNED_NOT_ATTENDING', reason: 'Not coming since 2 weeks' });
    expect(res.status).toBe(200);
    expect((await Student.findById(made.varunK._id))!.enrollment!.status).toBe('ASSIGNED_NOT_ATTENDING');
    const ans = await get(`/answer?q=${encodeURIComponent('who is assigned but not attending')}`);
    expect(ans.body.data.answer.id).toBe('ASSIGNED_NOT_ATTENDING');
    expect(ans.body.data.students.map((s: any) => s.code)).toContain('SCLR045');
    expect(ans.body.data.students[0].status).toBe('ASSIGNED_NOT_ATTENDING');
  });

  it('there is no delete in the Helper', async () => {
    expect((await request(app).delete(`/api/admin/helper/students/${made.varunK._id}`).set('Authorization', `Bearer ${admin}`)).status).toBe(404);
    expect(await Student.exists({ _id: made.varunK._id })).toBeTruthy();
  });

  it('answers questions with a number and a list', async () => {
    const res = await get(`/search?q=${encodeURIComponent('how many did login yet')}`);
    expect(res.body.data.answer.id).toBe('LOGGED_IN');
    expect(res.body.data.answer.text).toMatch(/have not logged in yet/);
    expect(res.body.data.students).toEqual([]);
    const list = await get(`/answer?q=${encodeURIComponent('who has not logged in')}`);
    expect(list.body.data.answer.count).toBeGreaterThanOrEqual(3);
    expect(list.body.data.students.map((s: any) => s.code)).toEqual(expect.arrayContaining(['SCLR045', 'SCLR405']));
    for (const q of ['full details of the LMS', 'list trainers', 'how many courses', 'running batches', 'how many exams', 'open jobs?', 'how many placed']) {
      const r = await get(`/answer?q=${encodeURIComponent(q)}`);
      expect(r.status, q).toBe(200);
      expect(r.body.data.answer.id, q).not.toBe('UNKNOWN');
    }
    const off = await get(`/search?q=${encodeURIComponent('what is the weather today?')}`);
    expect(off.body.data.answer.id).toBe('UNKNOWN');
  });

  it("today's work counts", async () => {
    const res = await get('/today');
    expect(res.status).toBe(200);
    for (const k of ['pendingRegistrations', 'idCardWaiting', 'noCourse', 'duplicates', 'absentToday']) expect(typeof res.body.data[k]).toBe('number');
    expect(res.body.data.essl).toHaveProperty('stale');
    expect((await get('/today/duplicates')).status).toBe(200);
    expect((await get('/today/absent')).status).toBe(200);
  });
});
