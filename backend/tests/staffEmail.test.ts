import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { seedDatabase } from '../src/scripts/seed';
import { User } from '../src/models/User';

// Staff Access → Send email. Tests have no email provider, so sending fails: the password must stay unchanged.
describe('Staff Access: send email to a trainer', () => {
  const token = async (email: string, password: string) => (await request(app).post('/api/auth/login').send({ email, password })).body.data.tokens.accessToken;
  let admin = '';
  let trainerId = '';

  beforeAll(async () => {
    await connectDB();
    await seedDatabase();
    admin = await token('admin@scholarlogic.edu', 'Admin@123');
    trainerId = String((await User.findOne({ email: 'trainer@scholarlogic.edu' }))!._id);
  });
  afterAll(async () => {
    await disconnectDB();
  });

  it('only admins can send, and the choice and fields are checked', async () => {
    const trainer = await token('trainer@scholarlogic.edu', 'Trainer@123');
    expect((await request(app).post(`/api/admin/staff/${trainerId}/email`).set('Authorization', `Bearer ${trainer}`).send({ kind: 'message' })).status).toBe(403);
    const auth = { Authorization: `Bearer ${admin}` };
    expect((await request(app).post(`/api/admin/staff/${trainerId}/email`).set(auth).send({ kind: 'spam' })).status).toBe(400);
    const noSubject = await request(app).post(`/api/admin/staff/${trainerId}/email`).set(auth).send({ kind: 'message', message: 'Hello' });
    expect(noSubject.status).toBe(400);
    expect(noSubject.body.code).toBe('SUBJECT_REQUIRED');
  });

  it('a failed login email does not change the password', async () => {
    const before = (await User.findById(trainerId))!.passwordHash;
    const res = await request(app).post(`/api/admin/staff/${trainerId}/email`).set('Authorization', `Bearer ${admin}`).send({ kind: 'login' });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('EMAIL_FAILED');
    expect((await User.findById(trainerId))!.passwordHash).toBe(before);
    // The trainer can still log in with the old password
    expect(await token('trainer@scholarlogic.edu', 'Trainer@123')).toBeTruthy();
  });
});
