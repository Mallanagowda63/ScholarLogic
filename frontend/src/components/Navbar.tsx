import React, { useState, useEffect } from 'react';
import { COURSES_PAGE_URL } from '../config/siteLinks';
import { UserAvatar } from './UserAvatar';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { Sun, Moon, Bell, LogOut, User, ShieldCheck, Calendar, Briefcase, Clock, ChevronDown, Globe, CalendarDays } from 'lucide-react';
import { api } from '../services/api';
import { NotificationItem } from '../types';
import { Badge } from './Badge';

type NotificationTab = 'alerts' | 'assessments' | 'placement';

const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Super admin',
  ADMIN: 'Admin',
  TRAINER: 'Trainer',
  PLACEMENT_MANAGER: 'Placement team',
  STUDENT: 'Student',
};
const PANEL_TITLE: Record<string, string> = { admin: 'Admin Panel', trainer: 'Trainer Panel', placement: 'Placement Panel', student: 'Student Portal' };
// Same small square buttons for theme and bell
const ICON_BTN =
  'relative flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-white hover:text-slate-900 hover:shadow-sm dark:hover:bg-slate-700 dark:hover:text-white transition-all';

export const Navbar: React.FC<{ isDashboard?: boolean }> = ({ isDashboard = false }) => {
  const { user, studentProfile, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [activeTab, setActiveTab] = useState<NotificationTab>('alerts');
  const [upcomingExams, setUpcomingExams] = useState<any[]>([]);
  const [placementDrive, setPlacementDrive] = useState<any>(null);
  const isStudent = user?.role === 'STUDENT';
  const { pathname } = useLocation();
  // Inside a logged-in panel: no website links in the middle (they move to the profile menu)
  const panel = user ? (/^\/(admin|trainer|placement|student)(\/|$)/.exec(pathname)?.[1] || '') : '';
  const inPanel = isDashboard || !!panel;
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const firstName = (user?.fullName || '').split(' ')[0];

  // Refresh student assessments & placement status each time the bell panel opens
  useEffect(() => {
    if (!showNotifications || !isStudent) return;
    api.get('/students/dashboard')
      .then((res: any) => {
        if (res.success && res.data) {
          setUpcomingExams(res.data.upcomingExams || []);
          setPlacementDrive(res.data.placementDrive || null);
        }
      })
      .catch(() => {});
  }, [showNotifications, isStudent]);

  useEffect(() => {
    if (user) {
      api.get('/notifications')
        .then((res: any) => {
          if (res.success && res.data) {
            setNotifications(res.data.notifications || []);
            setUnreadCount(res.data.unreadCount || 0);
          }
        })
        .catch(() => {});

      // Connect Realtime SSE Stream
      const token = localStorage.getItem('scholarlogic_token');
      const eventSource = new EventSource(`/api/notifications/stream?token=${token}`);

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'NEW_NOTIFICATION' && data.notification) {
            setNotifications((prev) => [data.notification, ...prev]);
            setUnreadCount((prev) => prev + 1);
          }
        } catch {
          // Ignore malformed / keep-alive SSE payloads
        }
      };

      return () => {
        eventSource.close();
      };
    }
  }, [user]);

  const markRead = async (id: string) => {
    try {
      await api.put(`/notifications/${id}/read`);
      setNotifications((prev) =>
        prev.map((n) => (n._id === id ? { ...n, read: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      console.error('Failed to mark notification as read', err);
    }
  };

  const getDashboardPath = () => {
    if (!user) return '/login';
    switch (user.role) {
      case 'SUPER_ADMIN':
      case 'ADMIN':
        return '/admin/dashboard';
      case 'TRAINER':
        return '/trainer/dashboard';
      case 'PLACEMENT_MANAGER':
        return '/placement/dashboard';
      default:
        return '/student/dashboard';
    }
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md">
      {/* Thin brand line on top */}
      <div className="h-0.5 w-full bg-gradient-to-r from-brand-500 via-indigo-500 to-emerald-400" />
      <div className={`flex h-14 items-center justify-between gap-4 ${inPanel ? 'px-4 lg:px-6' : 'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8'}`}>
        {/* Brand */}
        <div className="flex min-w-0 items-center gap-3">
          <Link to={user ? getDashboardPath() : '/'} className="flex shrink-0 items-center group" title="ScholarLogic">
            <img
              src="/logo.png"
              alt="ScholarLogic — Experience The Commitment"
              className="h-9 w-auto shrink-0 transition-transform group-hover:scale-105 dark:brightness-0 dark:invert"
            />
          </Link>
          {inPanel && panel && (
            <span className="hidden sm:inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {PANEL_TITLE[panel]}
            </span>
          )}
        </div>

        {/* Middle: website links on public pages; today's date inside a panel */}
        {inPanel ? (
          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <CalendarDays className="h-4 w-4 text-brand-500" />
            <span className="font-medium">{today}</span>
            {firstName && <span className="text-slate-400">· Hi {firstName} 👋</span>}
          </div>
        ) : (
          <nav className="hidden md:flex items-center gap-1 rounded-xl bg-slate-100/80 dark:bg-slate-800/60 p-1 text-sm font-medium">
            {([
              ['/', 'Home'],
              ['/placement', 'Placement Drive'],
              ['/about', 'About Us'],
            ] as const).map(([to, label]) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  `rounded-lg px-3.5 py-1.5 transition-all ${
                    isActive ? 'bg-white dark:bg-slate-900 text-brand-700 dark:text-brand-300 shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`
                }
              >
                {label}
              </NavLink>
            ))}
            <a href={COURSES_PAGE_URL} className="rounded-lg px-3.5 py-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-all">
              Courses
            </a>
          </nav>
        )}

        {/* Right: theme + bell grouped, then the profile */}
        <div className="flex items-center gap-2.5">
          {user && user.role === 'STUDENT' && (studentProfile?.studentId || user.studentId) && (
            <div className="hidden sm:flex items-center gap-1.5 rounded-full border border-brand-200 dark:border-brand-800 bg-brand-50 dark:bg-brand-950/60 px-2.5 py-1 text-[11px] font-semibold text-brand-700 dark:text-brand-300">
              <ShieldCheck className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
              <span>ID: {studentProfile?.studentId || user.studentId}</span>
            </div>
          )}
          <div className="flex items-center gap-0.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
          <button type="button" onClick={toggleTheme} className={ICON_BTN} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
            {theme === 'dark' ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
          </button>

          {user ? (
            <>
              {/* Notification Bell */}
              <div className="relative">
                <button type="button" onClick={() => { setShowNotifications(!showNotifications); setShowProfileMenu(false); }} className={ICON_BTN} title="Notifications">
                  <Bell className="h-4 w-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white ring-2 ring-white dark:ring-slate-900">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>

                {/* Notifications Dropdown */}
                {showNotifications && (
                  <div className="absolute right-0 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-2xl z-50">
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3 mb-3">
                      <h4 className="font-semibold text-sm text-slate-900 dark:text-white">Notifications</h4>
                      <span className="text-xs text-slate-500">{unreadCount} unread</span>
                    </div>

                    {isStudent && (
                      <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1 text-[11px] font-semibold">
                        {([
                          ['alerts', 'Alerts', unreadCount],
                          ['assessments', 'Assessments', upcomingExams.length],
                          ['placement', 'Placement', placementDrive ? 1 : 0],
                        ] as const).map(([tab, label, count]) => (
                          <button
                            key={tab}
                            type="button"
                            onClick={() => setActiveTab(tab)}
                            className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 transition-colors ${
                              activeTab === tab
                                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                            }`}
                          >
                            {label}
                            {count > 0 && (
                              <span className="rounded-full bg-brand-600 px-1.5 text-[9px] leading-4 text-white">{count}</span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}

                    {isStudent && activeTab === 'assessments' && (
                      <div className="max-h-80 overflow-y-auto space-y-2">
                        {upcomingExams.length === 0 ? (
                          <div className="py-6 text-center">
                            <Calendar className="h-7 w-7 text-slate-400 mx-auto mb-1" />
                            <p className="text-xs font-semibold text-slate-900 dark:text-white">No upcoming exams</p>
                            <p className="text-[10px] text-slate-500">Scheduled exams will appear here automatically.</p>
                          </div>
                        ) : (
                          upcomingExams.map((exam) => (
                            <div key={exam._id} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800">
                              <div className="flex items-center justify-between gap-2">
                                <p className="font-semibold text-xs text-slate-900 dark:text-white truncate">{exam.title}</p>
                                <Badge variant="amber">{exam.durationMinutes} Mins</Badge>
                              </div>
                              {exam.description && (
                                <p className="mt-0.5 text-[11px] text-slate-500 truncate">{exam.description}</p>
                              )}
                              <div className="mt-2 flex items-center justify-between">
                                <span className="text-[10px] text-slate-400">Total: {exam.totalMarks} Marks</span>
                                <Link
                                  to={`/student/exams/${exam._id}/instructions`}
                                  onClick={() => setShowNotifications(false)}
                                  className="px-2.5 py-1 rounded-lg bg-brand-600 text-white text-[11px] font-bold hover:bg-brand-700 transition-colors"
                                >
                                  Start Exam
                                </Link>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {isStudent && activeTab === 'placement' && (
                      <div className="max-h-80 overflow-y-auto">
                        {placementDrive ? (
                          <div className="p-3 rounded-xl bg-brand-50/70 dark:bg-brand-950/40 border border-brand-200 dark:border-brand-900 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-brand-900 dark:text-brand-200 truncate">{placementDrive.company}</span>
                              <Badge variant="green">{placementDrive.status}</Badge>
                            </div>
                            <p className="text-[11px] text-brand-700 dark:text-brand-300">Applied for: {placementDrive.title}</p>
                            <div className="flex items-center gap-1 text-[10px] text-brand-600 font-semibold">
                              <Clock className="h-3 w-3" /> Updated: {new Date(placementDrive.updatedAt).toLocaleDateString()}
                            </div>
                          </div>
                        ) : (
                          <div className="py-6 text-center space-y-1">
                            <Briefcase className="h-7 w-7 text-slate-400 mx-auto" />
                            <p className="text-xs font-semibold text-slate-900 dark:text-white">No active placement applications</p>
                            <p className="text-[10px] text-slate-500">Apply to partner companies to track your progress here.</p>
                            <Link
                              to="/student/jobs"
                              onClick={() => setShowNotifications(false)}
                              className="inline-block mt-1.5 px-3 py-1.5 rounded-lg bg-brand-600 text-white font-bold text-[11px]"
                            >
                              View Job Postings
                            </Link>
                          </div>
                        )}
                      </div>
                    )}

                    <div className={`max-h-64 overflow-y-auto space-y-2 ${isStudent && activeTab !== 'alerts' ? 'hidden' : ''}`}>
                      {notifications.length === 0 ? (
                        <p className="text-xs text-slate-500 text-center py-4">No notifications yet</p>
                      ) : (
                        notifications.map((n) => (
                          <div
                            key={n._id}
                            onClick={() => {
                              markRead(n._id);
                              // Open the page the notification is about (e.g. a student pushed to placement)
                              const link = (n as any).linkUrl;
                              if (typeof link === 'string' && link.startsWith('/')) {
                                setShowNotifications(false);
                                navigate(link);
                              }
                            }}
                            className={`p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                              n.read
                                ? 'bg-slate-50 dark:bg-slate-800/40 border-slate-100 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                                : 'bg-brand-50/70 dark:bg-brand-950/40 border-brand-200 dark:border-brand-900 text-slate-900 dark:text-slate-100 font-medium'
                            }`}
                          >
                            <p className="font-semibold text-slate-900 dark:text-white">{n.title}</p>
                            <p className="mt-0.5 text-[11px] leading-relaxed">{n.message}</p>
                            <span className="mt-1 block text-[10px] text-slate-400">{new Date(n.createdAt).toLocaleDateString()}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

            </>
          ) : null}
          </div>

          {user ? (
            <>
              {/* User Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => { setShowProfileMenu(!showProfileMenu); setShowNotifications(false); }}
                  className="flex items-center gap-2 rounded-xl border border-transparent py-1 pl-1 pr-2 hover:border-slate-200 hover:bg-slate-50 dark:hover:border-slate-700 dark:hover:bg-slate-800 transition-colors"
                >
                  <UserAvatar user={user} className="h-8 w-8 rounded-lg ring-2 ring-brand-500/20" />
                  <div className="hidden lg:block text-left leading-tight">
                    <p className="max-w-[10rem] truncate text-xs font-semibold text-slate-900 dark:text-white">{user.fullName}</p>
                    <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{ROLE_LABEL[user.role] || user.role}</p>
                  </div>
                  <ChevronDown className={`hidden lg:block h-3.5 w-3.5 text-slate-400 transition-transform ${showProfileMenu ? 'rotate-180' : ''}`} />
                </button>

                {showProfileMenu && (
                  <div className="absolute right-0 mt-2 w-56 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 shadow-2xl z-50 text-sm">
                    <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800">
                      <p className="font-semibold text-slate-900 dark:text-white">{user.fullName}</p>
                      <p className="text-xs text-slate-500 truncate">{user.email}</p>
                    </div>

                    <div className="py-1">
                      <Link
                        to={getDashboardPath()}
                        onClick={() => setShowProfileMenu(false)}
                        className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
                      >
                        <User className="h-4 w-4" /> My Dashboard
                      </Link>

                      {user.role === 'STUDENT' && (
                        <Link
                          to="/student/profile"
                          onClick={() => setShowProfileMenu(false)}
                          className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
                        >
                          <ShieldCheck className="h-4 w-4" /> Student Profile
                        </Link>
                      )}
                    </div>

                    {inPanel && (
                      <div className="py-1 border-t border-slate-100 dark:border-slate-800">
                        <p className="flex items-center gap-1.5 px-3 pt-1.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          <Globe className="h-3 w-3" /> Website
                        </p>
                        {([
                          ['/', 'Home'],
                          ['/placement', 'Placement Drive'],
                          ['/about', 'About Us'],
                        ] as const).map(([to, label]) => (
                          <Link key={to} to={to} onClick={() => setShowProfileMenu(false)} className="block px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg">
                            {label}
                          </Link>
                        ))}
                        <a href={COURSES_PAGE_URL} className="block px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg">
                          Courses
                        </a>
                      </div>
                    )}

                    <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                      <button
                        onClick={() => {
                          setShowProfileMenu(false);
                          logout();
                          navigate('/login');
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg transition-colors"
                      >
                        <LogOut className="h-4 w-4" /> Logout
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                className="px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-brand-600 dark:hover:text-brand-400 transition-colors"
              >
                Sign In
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
