import mongoose, { Schema, Document } from 'mongoose';

/** One row per login email (ID + password) sent to a student, or tried and failed. Shown on Student Login → Login emails. */
export interface ILoginEmailLog extends Document {
  studentId?: mongoose.Types.ObjectId;
  studentCode: string; // the login ID that was in the email (SCLR…)
  studentName: string;
  to: string;
  status: 'SENT' | 'FAILED';
  error: string;
  via: string; // STUDENT_LOGINS_PAGE, SCHOLAR_ASSISTANT, ID_CARD_FORM, ID_CARD_AUTO, BULK_NEW_SCLR, …
  sentById?: mongoose.Types.ObjectId;
  sentByName: string;
  backfilled: boolean; // rebuilt from the audit history (sent before this list existed)
  createdAt: Date;
}

const LoginEmailLogSchema = new Schema<ILoginEmailLog>(
  {
    studentId: { type: Schema.Types.ObjectId, ref: 'Student', index: true },
    studentCode: { type: String, default: '' },
    studentName: { type: String, default: '' },
    to: { type: String, default: '' },
    status: { type: String, enum: ['SENT', 'FAILED'], required: true },
    error: { type: String, default: '' },
    via: { type: String, default: '' },
    sentById: { type: Schema.Types.ObjectId, ref: 'User' },
    sentByName: { type: String, default: '' },
    backfilled: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

LoginEmailLogSchema.index({ createdAt: -1 });

export const LoginEmailLog = mongoose.model<ILoginEmailLog>('LoginEmailLog', LoginEmailLogSchema);
