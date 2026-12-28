import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { seedDatabase } from '../src/scripts/seed';
import { Student } from '../src/models/Student';
import { User } from '../src/models/User';
import { IdCardSubmission } from '../src/models/IdCardSubmission';
import { emailService } from '../src/services/emailService';

// ID card form → Verify: the login is emailed at once to the registered email, the form details go into the
// profile, and no second student is ever made for someone already in ScholarLogic.
describe('ID card form: verify sends the login and never duplicates', () => {
  const sent: { to: string; loginId: string }[] = [];
  let admin = '';
  let n = 0;
  const auth = () => ({ Authorization: `Bearer ${admin}` });

  const answer = (o: { name: string; email: string; phone: string; extra?: Record<string, string> }) =>
    IdCardSubmission.create({
      externalSubmissionId: `test-${++n}`,
      form: 'NEW_STUDENT',
      submittedAt: new Date(),
      name: o.name,
      email: o.email,
      phone: o.phone,
      course: '',
      education: o.extra?.education || '',
      tenthPercentage: o.extra?.tenth || '',
      twelfthPercentage: o.extra?.twelfth || '',
      answers: [
        { question: 'Name', answer: o.name },
        { question: 'Mobile No', answer: o.phone },
        { question: 'Email address', answer: o.email },
        ...(o.extra?.gender ? [{ question: 'Gender', answer: o.extra.gender }] : []),
        ...(o.extra?.location ? [{ question: 'Location', answer: o.extra.location }] : []),
      ],
      status: 'NEEDS_REVIEW',
    });

  // A student already in ScholarLogic without an ID card (e.g. from the office class sheet)
  const sheetStudent = async (code: string, fullName: string, email: string, phone: string) => {
    const user = await User.create({ email, passwordHash: 'x'.repeat(20), fullName, role: 'STUDENT', isActive: true });
    return Student.create({ userId: user._id, studentId: code, phone });
  };

  beforeAll(async () => {
    await connectDB();
    await seedDatabase();
    vi.spyOn(emailService, 'sendLoginCredentialsEmail').mockImplementation(async (to: string, _name: string, loginId: string) => {
      sent.push({ to, loginId });
      return 'test-message';
    });
    admin = (await request(app).post('/api/auth/login').send({ email: 'admin@scholarlogic.edu', password: 'Admin@123' })).body.data.tokens.accessToken;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await disconnectDB();
  });

  it('a registered student matched by phone gets the ID card, the login goes to the REGISTERED email, form details are merged', async () => {
    const st = await sheetStudent('RAVI-DA-01', 'Ravi Teja', 'ravi.registered@example.com', '9876500001');
    const sub = await answer({ name: 'Ravi Teja', email: 'ravi.other@example.com', phone: '+91 98765 00001', extra: { tenth: '76%', twelfth: '81.5', education: 'BCA', gender: 'Male', location: 'Hubli' } });
    const res = await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.emailed).toBe(true);
    const code = res.body.data.idCardNumber;
    expect(code).toMatch(/^SCLR\d+$/);
    expect(sent.at(-1)).toEqual({ to: 'ravi.registered@example.com', loginId: code });

    const after: any = await Student.findById(st._id).lean();
    expect(after.studentId).toBe(code);
    expect(after.idCardPending).toBeUndefined();
    expect(after.tenthPercentage).toBe(76);
    expect(after.twelfthPercentage).toBe(81.5);
    expect(after.degree).toBe('BCA');
    expect(after.gender).toBe('Male');
    expect(after.address).toBe('Hubli');
    expect(await Student.countDocuments({ phone: /9876500001$/ })).toBe(1); // no second student

    // Filling the form again changes nothing and sends nothing
    const again = await answer({ name: 'Ravi Teja', email: 'ravi.other@example.com', phone: '9876500001' });
    const before = sent.length;
    await request(app).post(`/api/admin/id-card-form/${again._id}/create`).set(auth()).send({});
    expect(sent.length).toBe(before);
    expect(await Student.countDocuments({ phone: /9876500001$/ })).toBe(1);
  });

  it('details someone already entered are not overwritten', async () => {
    const st = await sheetStudent('ANU-DA-01', 'Anu Priya', 'anu@example.com', '9876500002');
    await Student.updateOne({ _id: st._id }, { $set: { gender: 'Female', tenthPercentage: 95, degree: 'B.Sc' } });
    const sub = await answer({ name: 'Anu Priya', email: 'anu@example.com', phone: '9876500002', extra: { tenth: '60', education: 'BCA', gender: 'Male' } });
    await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({});
    const after: any = await Student.findById(st._id).lean();
    expect(after.gender).toBe('Female');
    expect(after.tenthPercentage).toBe(95);
    expect(after.degree).toBe('B.Sc');
  });

  it('same name with a different email and phone: verify stops and asks; "same student" gives THAT student the card', async () => {
    const st = await sheetStudent('AKKU-DA-01', 'Akkupalli Venkatesh', 'akku.sheet@example.com', '9876500003');
    const sub = await answer({ name: 'venkatesh  akkupalli', email: 'akku.new@example.com', phone: '9876500004' });
    const students = await Student.countDocuments();
    const ask = await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({});
    expect(ask.body.data.needsChoice).toBe(true);
    expect(ask.body.data.candidates.map((c: any) => c.studentId)).toEqual(['AKKU-DA-01']);
    expect(await Student.countDocuments()).toBe(students);

    const res = await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({ sameAs: String(st._id) });
    expect(res.body.data.emailed).toBe(true);
    expect(await Student.countDocuments()).toBe(students); // still no new student
    const after: any = await Student.findById(st._id).lean();
    expect(after.studentId).toBe(res.body.data.idCardNumber);
    expect(sent.at(-1)?.to).toBe('akku.sheet@example.com');
  });

  it('"different person" creates a new student; a brand-new student gets the login at once', async () => {
    await sheetStudent('ARJUN-CC-01', 'Arjun Rao', 'arjun.one@example.com', '9876500005');
    const sub = await answer({ name: 'Arjun Rao', email: 'arjun.two@example.com', phone: '9876500006' });
    const students = await Student.countDocuments();
    expect((await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({})).body.data.needsChoice).toBe(true);
    const res = await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({ allowNew: true });
    expect(res.body.data.emailed).toBe(true);
    expect(await Student.countDocuments()).toBe(students + 1);
    expect(sent.at(-1)).toEqual({ to: 'arjun.two@example.com', loginId: res.body.data.idCardNumber });
  });

  it('when the email cannot go out the answer waits ("Login not sent yet") with the reason', async () => {
    const spy = vi.spyOn(emailService, 'sendLoginCredentialsEmail').mockRejectedValueOnce(new Error('Resend refused'));
    const sub = await answer({ name: 'Kiran Desai', email: 'kiran@example.com', phone: '9876500007' });
    const res = await request(app).post(`/api/admin/id-card-form/${sub._id}/create`).set(auth()).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.emailed).toBe(false);
    const saved: any = await IdCardSubmission.findById(sub._id).lean();
    expect(saved.status).toBe('ASSIGNED');
    expect(saved.note).toMatch(/NOT emailed yet: Resend refused/);
    expect(spy).toHaveBeenCalled();
  });
});
