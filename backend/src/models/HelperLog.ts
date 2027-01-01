import mongoose, { Schema, Document } from 'mongoose';

/** Every change made from the Admin Helper: who, when, what, before → after. Shown on the Helper's History tab. */
export interface IHelperLog extends Document {
  userId?: mongoose.Types.ObjectId;
  userName: string;
  userEmail: string;
  action: string; // SEND_LOGIN, CHANGE_PHONE, CHANGE_BATCH…
  label: string; // the words shown in History, e.g. "Changed phone"
  studentId?: mongoose.Types.ObjectId;
  studentCode: string;
  studentName: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  ok: boolean;
  message: string;
  createdAt: Date;
}

const HelperLogSchema = new Schema<IHelperLog>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    userName: { type: String, default: '' },
    userEmail: { type: String, default: '' },
    action: { type: String, required: true, index: true },
    label: { type: String, default: '' },
    studentId: { type: Schema.Types.ObjectId, ref: 'Student', index: true },
    studentCode: { type: String, default: '' },
    studentName: { type: String, default: '' },
    before: { type: Schema.Types.Mixed, default: {} },
    after: { type: Schema.Types.Mixed, default: {} },
    ok: { type: Boolean, default: true },
    message: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false }
);

HelperLogSchema.index({ createdAt: -1 });

export const HelperLog = mongoose.model<IHelperLog>('HelperLog', HelperLogSchema);
