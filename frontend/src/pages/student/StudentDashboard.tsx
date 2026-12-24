import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { api, assetUrl } from '../../services/api';
import { StatCard } from '../../components/StatCard';
import { Leaderboard } from '../../components/Leaderboard';
import { CourseJourneyCard } from '../../components/CourseJourneyCard';
import { ClassRecordCard } from '../../components/ClassRecordCard';
import { AttendanceCalendar } from '../../components/AttendanceCalendar';
import { OnlineAttendanceCard } from '../../components/OnlineAttendanceCard';
import { ClassRecordingsCard } from '../../components/ClassRecordingsCard';
import { BannerCarousel, BannerSlide } from '../../components/BannerCarousel';

import {
  BookOpen,
  Award,
  Sparkles,
  Briefcase,
  Calendar,
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  FileText,
  AlertCircle,
} from 'lucide-react';

export const StudentDashboard: React.FC = () => {
  const { user, studentProfile } = useAuth();
  const isOnlineStudent = ['ONLINE', 'HYBRID'].includes((studentProfile as any)?.enrollment?.mode);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  // Placement banners are managed by admins / the placement team (Banners page) and stored in the database
  const [banners, setBanners] = useState<BannerSlide[]>([]);

  useEffect(() => {
    fetchDashboardData();
    api
      .get('/banners')
      .then((res: any) => setBanners((res.data?.banners || []).map((b: any) => ({ kind: 'image', src: assetUrl(b.imageUrl), alt: b.title }))))
      .catch(() => setBanners([]));
  }, []);

  const fetchDashboardData = () => {
    setLoading(true);
    api.get('/students/dashboard')
      .then((res: any) => {
        if (res.success) setData(res.data);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-500 border-t-transparent" />
      </div>
    );
  }

  const metrics = data?.metrics || {};
  const student = data?.student || studentProfile;
  const continueLearningCourses = data?.continueLearningCourses || [];

  return (
    <div className="space-y-8 pb-12">
      {/* Welcome + placement highlight banners (rotate every 5s) */}
      <BannerCarousel
        slides={[
          {
            kind: 'custom',
            key: 'welcome',
            content: (
              <div className="flex h-full w-full items-center bg-gradient-to-r from-brand-600 via-indigo-600 to-slate-900 p-6 sm:p-10 text-white">
                <div className="w-full">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                    <div className="space-y-2">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 backdrop-blur-md text-xs font-semibold text-brand-200">
                        <ShieldCheck className="h-3.5 w-3.5 text-brand-300" /> Student Identity Verified
                      </span>
                      <h1 className="text-2xl sm:text-3xl font-black tracking-tight uppercase">
                        WELCOME BACK, {user?.fullName || 'STUDENT'} 👋
                      </h1>
                      <p className="text-xs sm:text-sm text-brand-100 font-medium">
                        ScholarLogic Student ID:{' '}
                        <span className="font-mono font-bold bg-white/20 px-2 py-0.5 rounded-lg text-white">
                          {student?.studentId || user?.studentId || 'SL-2026'}
                        </span>
                        {' '}• {student?.college || 'ScholarLogic Academy'} ({student?.branch || 'General Track'})
                      </p>
                    </div>
    
                    <div className="flex items-center gap-3">
                      <Link
                        to="/student/courses"
                        className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-xs font-extrabold text-brand-700 shadow-md hover:bg-slate-100 transition-colors"
                      >
                        <BookOpen className="h-4 w-4" /> Start Learning
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            ),
          },
          ...banners,
        ]}
      />

      {/* Online students: attendance first, so it is the first thing they see (one tap on a phone) */}
      {isOnlineStudent && <OnlineAttendanceCard />}

      {/* KPI Metrics Grid (100% Data-Driven) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <StatCard
          title="Learning Progress"
          value={`${metrics.learningProgressPct || 0}%`}
          subtitle={metrics.enrolledCoursesCount > 0 ? `Across ${metrics.enrolledCoursesCount} Enrolled Courses` : 'No courses assigned yet'}
          icon={BookOpen}
          color="blue"
          trend={metrics.learningProgressPct > 0 ? `${metrics.learningProgressPct}% Completed` : 'Start your first course'}
        />

        <Link to="/student/resume" className="block rounded-2xl transition-transform hover:-translate-y-0.5" title="Open Resume AI Builder">
          <StatCard
            title={metrics.resumeScore?.kind === 'JOB_MATCH' ? 'Resume Job Match' : 'Resume Score'}
            value={metrics.resumeScore ? `${metrics.resumeScore.score}/100` : metrics.hasResume ? 'Not analysed' : 'No resume yet'}
            subtitle={
              metrics.resumeScore
                ? metrics.resumeScore.kind === 'JOB_MATCH'
                  ? `Match with ${metrics.resumeScore.target || 'a job'}`
                  : `AI review${metrics.resumeScore.target ? ` for ${metrics.resumeScore.target}` : ''}${metrics.resumeScore.resumeName ? ` • ${metrics.resumeScore.resumeName}` : ''}`
                : metrics.hasResume
                  ? 'Open the Resume AI Builder and press “Analyse my resume”'
                  : 'Upload your resume in the Resume AI Builder'
            }
            icon={Sparkles}
            color="purple"
            trend={
              metrics.resumeScore
                ? `${metrics.resumeScore.score >= 75 ? 'Strong' : metrics.resumeScore.score >= 50 ? 'Good, can improve' : 'Needs work'} • ${new Date(metrics.resumeScore.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                : 'Analyse it with AI →'
            }
          />
        </Link>

        <StatCard
          title="Applications"
          value={metrics.totalApplications || 0}
          subtitle={metrics.totalApplications > 0 ? `${metrics.shortlistedApplications || 0} Shortlisted` : 'No applications yet'}
          icon={Briefcase}
          color="green"
          trend={metrics.pendingInterviews > 0 ? `${metrics.pendingInterviews} Interviews Pending` : 'Explore job postings'}
        />

        <StatCard
          title="Upcoming Exam"
          value={metrics.nextExam ? metrics.nextExam.title : 'No upcoming exams'}
          subtitle={metrics.nextExam ? `${metrics.nextExam.durationMinutes} Mins • ${metrics.nextExam.totalMarks} Marks` : 'Check back later'}
          icon={Calendar}
          color="amber"
        />
      </div>

      <CourseJourneyCard />
      <ClassRecordCard records={data?.student?.classRecords} />

      {/* Analytics & Continue Learning Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left 2 Cols: Course Progress */}
        <div className="lg:col-span-2 space-y-8">
          {/* Continue Learning Course Cards */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-slate-900 dark:text-white">Continue Learning</h3>
              <Link to="/student/courses" className="text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline">
                View All Courses →
              </Link>
            </div>

            {continueLearningCourses.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {continueLearningCourses.map((course: any) => (
                  <div
                    key={course._id}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm hover:border-brand-500/50 transition-colors flex gap-4"
                  >
                    <img
                      src={course.thumbnailUrl || 'https://images.unsplash.com/photo-1526379095098-d400fd0bf935?w=200'}
                      alt={course.title}
                      className="h-20 w-24 rounded-xl object-cover"
                    />
                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div>
                        <span className="text-[10px] font-bold uppercase text-brand-600 dark:text-brand-400">{course.category}</span>
                        <h4 className="font-bold text-xs text-slate-900 dark:text-white truncate">{course.title}</h4>
                      </div>

                      <div className="space-y-1 pt-1">
                        <div className="flex justify-between text-[10px] text-slate-500 font-bold">
                          <span>{course.progressPercentage}% Completed</span>
                        </div>
                        <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                          <div className="h-full bg-brand-500 rounded-full" style={{ width: `${course.progressPercentage}%` }} />
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                        <span>{course.durationHours} Hours</span>
                        <Link
                          to={`/student/courses/${course._id}`}
                          className="font-bold text-brand-600 dark:text-brand-400 hover:underline flex items-center gap-1"
                        >
                          Resume <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
                <BookOpen className="h-10 w-10 text-slate-400 mx-auto" />
                <h4 className="font-bold text-xs text-slate-900 dark:text-white">No courses assigned yet</h4>
                <p className="text-[11px] text-slate-500 max-w-md mx-auto">
                  You are ready to start learning! Browse available ScholarLogic courses to begin your curriculum.
                </p>
                <Link
                  to="/student/courses"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-bold shadow-md hover:bg-brand-700 transition-colors"
                >
                  Browse Available Courses <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* Right 1 Col: Leaderboard */}
        <div className="space-y-8">
          <Leaderboard data={data?.leaderboard || null} />
        </div>
      </div>

      <ClassRecordingsCard />

      {/* Everyone else gets the eSSL / classroom calendar (online students see their attendance card at the top) */}
      {!isOnlineStudent && <AttendanceCalendar />}
    </div>
  );
};
