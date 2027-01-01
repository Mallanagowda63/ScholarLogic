import React, { useEffect, useState } from 'react';
import { UserAvatar } from '../components/UserAvatar';
import { api } from '../services/api';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  QrCode,
  UserCircle,
  KeyRound,
  GalleryHorizontal,
  LayoutDashboard,
  Users,
  BookOpen,
  FileCheck,
  ShieldAlert,
  Layers,
  CalendarClock,
  CalendarRange,
  ListOrdered,
  UserCog,
  CheckSquare,
  History,
  PlaySquare,
  UserPlus,
  Fingerprint,
  IdCard,
  ScanLine,
  FileSpreadsheet, ClipboardList, Code2, Handshake, ExternalLink, Sparkles, Search } from 'lucide-react';

export const AdminSidebar: React.FC = () => {
  const { user } = useAuth();
  const location = useLocation();
  const onSubjectsTab = location.pathname === '/admin/courses' && location.search.includes('tab=subjects');
  const [pendingRegistrations, setPendingRegistrations] = useState(0);
  const navigate = useNavigate();
  const [ask, setAsk] = useState('');

  // Refresh the badge on navigation so new Google Form responses show up without a reload
  useEffect(() => {
    if (!user) return;
    api
      .get('/tracking/registrations')
      .then((r: any) => setPendingRegistrations(r.data?.counts?.PENDING || 0))
      .catch(() => {});
  }, [user, location.pathname]);

  if (!user) return null;

  const adminLinks = [
    { name: 'Scholar Assistant', path: '/admin/helper', icon: Sparkles },
    { name: 'Dashboard', path: '/admin/dashboard', icon: LayoutDashboard },
    { name: 'Students', path: '/admin/students', icon: Users },
    { name: 'Student Login & ID Card', path: '/admin/student-logins', icon: ScanLine },
    { name: 'ID Card Form', path: '/admin/id-card-form', icon: FileSpreadsheet },
    { name: 'New Registrations', path: '/admin/registrations', icon: UserPlus },
    { name: 'Banners', path: '/admin/banners', icon: GalleryHorizontal },
    { name: 'Batches', path: '/admin/batches', icon: Layers },
    { name: 'Next Allocations', path: '/admin/next-allocations', icon: CalendarClock },
    { name: 'Monthly Planning', path: '/admin/planning', icon: CalendarRange },
    { name: 'Courses', path: '/admin/courses', icon: BookOpen },
    { name: 'Subjects', path: '/admin/courses?tab=subjects', icon: ListOrdered },
    { name: 'Trainers', path: '/admin/trainers', icon: UserCog },
    { name: 'Staff Access', path: '/admin/staff', icon: KeyRound },
    { name: 'My Profile', path: '/admin/profile', icon: UserCircle },
    { name: 'Login & Password', path: '/admin/account', icon: KeyRound },
    { name: 'Attendance', path: '/admin/attendance', icon: CheckSquare },
    { name: 'Online Attendance', path: '/admin/online-attendance', icon: QrCode },
    { name: 'Biometric Live', path: '/admin/biometric', icon: Fingerprint },
    { name: 'eSSL Integration', path: '/admin/essl', icon: IdCard },
    { name: 'History', path: '/admin/history', icon: History },
  ];

  // Existing platform modules stay available
  const platformLinks = [
    { name: 'CRM', path: '/admin/crm', icon: Handshake },
    { name: 'LMS Content', path: '/admin/lms', icon: PlaySquare },
    { name: 'Exams', path: '/admin/exams', icon: FileCheck },
    { name: 'Offline Test Marks', path: '/admin/offline-marks', icon: ClipboardList },
    { name: 'Technical Practice', path: '/admin/coding', icon: Code2 },
    { name: 'Audit Logs', path: '/admin/audit-logs', icon: ShieldAlert },
  ];

  return (
    <aside className="w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 min-h-[calc(100vh-3.75rem)] p-4 flex flex-col justify-between overflow-y-auto">
      <div>
        <div className="mb-6 p-4 rounded-2xl bg-gradient-to-br from-slate-900 to-slate-950 text-white border border-slate-700 shadow-xl">
          <div className="flex items-center gap-3">
            <UserAvatar user={user} className="h-10 w-10 rounded-xl border border-slate-600" />
            <div className="overflow-hidden">
              <h4 className="font-bold text-xs truncate text-white">{user.fullName}</h4>
              <span className="inline-block mt-0.5 px-2 py-0.5 rounded bg-brand-500/30 text-brand-300 text-[10px] font-bold uppercase tracking-wider">
                ADMINISTRATION
              </span>
            </div>
          </div>
        </div>

        {/* Helper: "Hi, how can I help you?" — type a code, name or phone and press Enter */}
        <div className="mb-5 rounded-2xl border border-brand-100 bg-gradient-to-br from-brand-50 to-indigo-50 p-3 shadow-sm dark:border-brand-900 dark:from-brand-950/50 dark:to-indigo-950/40">
          <button type="button" onClick={() => navigate('/admin/helper')} className="flex w-full items-center gap-2.5 text-left">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-indigo-500 text-white shadow">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-bold text-slate-900 dark:text-white">Hi {user.fullName.split(' ')[0]} 👋</span>
              <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">How can I help you?</span>
            </span>
          </button>
          <form
            className="relative mt-2"
            onSubmit={(e) => {
              e.preventDefault();
              const q = ask.trim();
              navigate(q ? `/admin/helper?tab=find&q=${encodeURIComponent(q)}` : '/admin/helper');
              setAsk('');
            }}
          >
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={ask}
              onChange={(e) => setAsk(e.target.value)}
              placeholder="Ask or search…"
              className="w-full rounded-lg border border-white bg-white/90 py-1.5 pl-8 pr-2 text-xs shadow-sm outline-none focus:border-brand-400 dark:border-slate-700 dark:bg-slate-900"
              aria-label="Ask Scholar Assistant"
            />
          </form>
        </div>

        {/* Exclusive Admin Sidebar Navigation Tree */}
        <div className="space-y-1">
          <p className="px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
            ADMIN PORTAL
          </p>

          {[...adminLinks, null, ...platformLinks].map((item, i) => {
            if (!item) {
              return (
                <p key={`sep-${i}`} className="px-3 pt-4 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
                  PLATFORM
                </p>
              );
            }
            const Icon = item.icon;
            // "Courses" and "Subjects" share a route; highlight by tab
            const isSubjects = item.path.includes('tab=subjects');
            // CRM is a separate app: open it in its own browser tab, not inside the admin page
            if (item.path === '/admin/crm') {
              return (
                <a
                  key={item.path}
                  href="/crm"
                  target="_blank"
                  rel="noopener"
                  className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Icon className="h-4 w-4" />
                  {item.name}
                  <ExternalLink className="ml-auto h-3.5 w-3.5 opacity-60" />
                </a>
              );
            }
            return (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.path === '/admin/courses'}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all ${
                    (isSubjects ? onSubjectsTab : item.path === '/admin/courses' ? isActive && !onSubjectsTab : isActive)
                      ? 'bg-brand-600 text-white shadow-md'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                <span className="flex-1">{item.name}</span>
                {item.path === '/admin/registrations' && pendingRegistrations > 0 && (
                  <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-bold leading-4 text-white">{pendingRegistrations}</span>
                )}
              </NavLink>
            );
          })}
        </div>
      </div>

      <div className="pt-4 border-t border-slate-100 dark:border-slate-800 text-center">
        <p className="text-[11px] font-medium text-slate-400">ScholarLogic v1.0 Production</p>
      </div>
    </aside>
  );
};
