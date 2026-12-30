import { emailService } from './emailService';
import { LoginEmailLog } from '../models/LoginEmailLog';

export interface LoginEmailArgs {
  studentId?: any;
  to: string;
  name: string;
  loginId: string;
  password: string;
  siteUrl: string;
  via: string;
  sentById?: any;
  sentByName?: string;
}

/** Sends the login email and writes it down (sent or failed) for the "Login emails" list. Throws when the email fails. */
export async function sendLoginEmail(a: LoginEmailArgs): Promise<void> {
  const base = {
    studentId: a.studentId || undefined,
    studentCode: a.loginId,
    studentName: a.name,
    to: a.to,
    via: a.via,
    sentById: a.sentById || undefined,
    sentByName: a.sentByName || '',
  };
  try {
    await emailService.sendLoginCredentialsEmail(a.to, a.name, a.loginId, a.password, a.siteUrl);
  } catch (err: any) {
    await LoginEmailLog.create({ ...base, status: 'FAILED', error: String(err?.message || err).slice(0, 300) }).catch(() => undefined);
    throw err;
  }
  await LoginEmailLog.create({ ...base, status: 'SENT' }).catch(() => undefined);
}
