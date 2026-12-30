import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { seedDatabase } from '../src/scripts/seed';
import { Student } from '../src/models/Student';
import { User } from '../src/models/User';
import { emailService } from '../src/services/emailService';
import { sealPassword } from '../src/utils/credentialVault';

// Every login email is written down (sent or failed) and shown on Student Login → "Login emails"
describe('Login emails list', () => {
  let admin = '';
  const ids: string[] = [];
  const auth = () => ({ Authorization: `Bearer ${admin}` });

  beforeAll(async () => {
    await connectDB();
    await seedDatabase();
    admin = (await request(app).post('/api/auth/login').send({ email: 'admin@scholarlogic.edu', password: 'Admin@123' })).body.data.tokens.accessToken;
    for (const n of [1, 2]) {
      const u = await User.create({ email: `mail.log${n}@gmail.com`, passwordHash: 'x'.repeat(20), fullName: `Mail Log ${n}`, role: 'STUDENT' });
      const s = await Student.create({ userId: u._id, studentId: `SCLR90${n}`, biometricId: `SCLR90${n}`, phone: `98765333${n}0`, loginPassword: sealPassword(`Pass@${n}234`), enrollment: { status: 'ACTIVE', mode: 'OFFLINE' } });
      ids.push(String(s._id));
    }
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await disconnectDB();
  });

  it('lists sent and failed login emails with counts; only admins can see it', async () => {
    const spy = vi.spyOn(emailService, 'sendLoginCredentialsEmail');
    spy.mockResolvedValueOnce(undefined as any).mockRejectedValueOnce(new Error('mailbox full'));
    const send = await request(app).post('/api/admin/student-logins/send-email').set(auth()).send({ ids });
    expect(send.status).toBe(200);

    const list = await request(app).get('/api/admin/student-logins/email-log?days=1').set(auth());
    expect(list.status).toBe(200);
    expect(list.body.data.summary).toMatchObject({ sent: 1, failed: 1, students: 1, sentToday: 1 });
    const failed = list.body.data.rows.find((r: any) => r.status === 'FAILED');
    expect(failed.error).toMatch(/mailbox full/);
    expect(list.body.data.rows.every((r: any) => r.via === 'STUDENT_LOGINS_PAGE')).toBe(true);

    const onlyOne = await request(app).get('/api/admin/student-logins/email-log?q=SCLR901').set(auth());
    expect(onlyOne.body.data.rows.length).toBe(1);

    const student = (await request(app).post('/api/auth/login').send({ email: 'mail.log1@gmail.com', password: 'Pass@1234' })).body.data?.tokens?.accessToken;
    if (student) expect((await request(app).get('/api/admin/student-logins/email-log').set({ Authorization: `Bearer ${student}` })).status).toBe(403);
  });
});
