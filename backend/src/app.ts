import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import rateLimit from 'express-rate-limit';
import { env } from './config/env';
import { errorHandler } from './middleware/errorHandler';
import { tenantMiddleware } from './middleware/tenantMiddleware';

// Import Routes
import codingRoutes from './routes/codingRoutes';
import offlineTestRoutes from './routes/offlineTestRoutes';
import formPhotoRoutes from './routes/formPhotoRoutes';
import authRoutes from './routes/authRoutes';
import studentRoutes from './routes/studentRoutes';
import courseRoutes from './routes/courseRoutes';
import examRoutes from './routes/examRoutes';
import resumeRoutes from './routes/resumeRoutes';
import placementRoutes from './routes/placementRoutes';
import certificateRoutes from './routes/certificateRoutes';
import notificationRoutes from './routes/notificationRoutes';
import adminRoutes from './routes/adminRoutes';
import trainerRoutes from './routes/trainerRoutes';
import trackingRoutes from './routes/trackingRoutes';
import bannerRoutes from './routes/bannerRoutes';
import staffRoutes from './routes/staffRoutes';
import studentLoginRoutes from './routes/studentLoginRoutes';
import idCardFormRoutes from './routes/idCardFormRoutes';
import zohoRoutes from './routes/zohoRoutes';
import esslAgentRoutes from './routes/esslAgentRoutes';
import onlineAttendanceRoutes from './routes/onlineAttendanceRoutes';
import placementReferralRoutes from './routes/placementReferralRoutes';
import integrationRoutes from './routes/integrationRoutes';
import mockInterviewRoutes from './routes/mockInterviewRoutes';
import attendanceRoutes from './routes/attendanceRoutes';
import admsRoutes from './routes/admsRoutes';
import helperRoutes from './routes/helperRoutes';

const app = express();

// Trust Proxy Configuration for Load Balancers & Rate Limiting
app.set('trust proxy', 1);

// Infrastructure Security: Production Headers via Helmet
app.use(
  helmet({
    crossOriginResourcePolicy: false,
    contentSecurityPolicy: false, // Allowed for HTML5 video player and PDF preview
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    noSniff: true,
    frameguard: { action: 'sameorigin' },
  })
);

// Permissions-Policy Header for Proctoring Devices
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), fullscreen=(self)');
  next();
});

// CORS Security: Flexible Whitelist & Dynamic Origin Configuration
const rawOrigins = [
  env.FRONTEND_URL,
  process.env.CORS_ORIGIN,
  'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:5000',
  'http://127.0.0.1:5173',
].filter(Boolean);

const allowedOrigins = rawOrigins.flatMap((o) => (o ? o.split(',').map((s) => s.trim()) : []));

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
    if (!origin) return callback(null, true);

    const isExplicitlyAllowed = allowedOrigins.some(
      (allowed) => allowed === origin || allowed === '*'
    );
    const isVercelDomain = /\.vercel\.app$/.test(origin);
    const isRenderDomain = /\.onrender\.com$/.test(origin);
    const isDev = process.env.NODE_ENV !== 'production';

    if (isExplicitlyAllowed || isVercelDomain || isRenderDomain || isDev) {
      callback(null, true);
    } else {
      // Pass false to disallow CORS headers cleanly without throwing a 500 server error
      callback(null, false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  optionsSuccessStatus: 200,
};

// eSSL biometric machine push (ADMS). Mounted before the JSON/urlencoded parsers: the body is raw text
app.use('/iclock', admsRoutes);

// Enable CORS and Preflight OPTIONS Requests Across All Routes
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Multi-Tenant University Subdomain & Hostname Resolution
app.use(tenantMiddleware);

// Granular API Rate Limiters (API Security Control)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 mins
  max: 100,
  message: { success: false, code: 'TOO_MANY_REQUESTS', message: 'Too many authentication attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'OPTIONS',
});

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, code: 'AI_RATE_LIMIT', message: 'Too many AI analysis requests. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'OPTIONS',
});

const examSubmitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { success: false, code: 'EXAM_RATE_LIMIT', message: 'Too many submission requests. Please wait.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === 'OPTIONS',
});

// Apply Granular Rate Limiters
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/refresh', authLimiter);
app.use('/api/resumes/analyze', aiLimiter);
app.use('/api/exams/attempts/*/submit', examSubmitLimiter);

// Campus eSSL helper: secret-protected, with its own larger body limit, so it goes before the 2 MB parser
app.use('/api/integrations/essl-agent', esslAgentRoutes);

// Payload Size Restrictions (Protects against 10MB DoS payloads)
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Serve static uploads
app.use('/uploads', express.static(path.resolve(env.STORAGE_PATH)));

// API Routes
app.use('/api/form-photos', formPhotoRoutes);
app.use('/api/offline-tests', offlineTestRoutes);
app.use('/api/coding', codingRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/students', studentRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/exams', examRoutes);
app.use('/api/resumes', resumeRoutes);
app.use('/api/placements', placementRoutes);
app.use('/api/certificates', certificateRoutes);
app.use('/api/notifications', notificationRoutes);
// Before /api/admin so its routes aren't shadowed
app.use('/api/admin/staff', staffRoutes);
app.use('/api/admin/student-logins', studentLoginRoutes);
app.use('/api/admin/id-card-form', idCardFormRoutes);
app.use('/api/admin/helper', helperRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/trainer', trainerRoutes);
app.use('/api/tracking', trackingRoutes);
app.use('/api/integrations/zoho', zohoRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/ai/mock-interview', mockInterviewRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/banners', bannerRoutes);
app.use('/api/placement-referrals', placementReferralRoutes);
app.use('/api/online-attendance', onlineAttendanceRoutes);

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    message: 'ScholarLogic API Service is healthy',
    timestamp: new Date().toISOString(),
  });
});

// Central Error Handler (Production Stack Trace Protection)
app.use(errorHandler);

export default app;
