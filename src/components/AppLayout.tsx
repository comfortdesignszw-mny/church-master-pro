import { useState, useEffect, useRef } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { WorkspaceAuthGate } from "./WorkspaceAuthGate";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/db";
import { useAuth } from "@/lib/auth";
import {
  Download, Menu, Moon, Sun, Sparkles,
  Search, Users, Calendar, Coins, X, Cloud, CloudOff,
  RefreshCw, LogOut, AlertCircle, Bell, BellRing, Volume2, VolumeX, CheckCheck, Trash2, BookOpen, Gift
} from "lucide-react";
import {
  dispatchPushNotification,
  loadNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  clearAllNotifications,
  isNotificationSoundEnabled,
  setNotificationSoundEnabled,
  requestPushPermission,
  NOTIFICATIONS_EVENT,
  type AppAlertItem
} from "@/lib/notifications";

export function AppLayout() {
  const { isAuthenticated, tenant, user } = useAuth();

  if (!isAuthenticated || !tenant || !user) {
    return <WorkspaceAuthGate />;
  }

  return <AuthenticatedShell key={`${tenant.id}:${user.id}`} />;
}

function AuthenticatedShell() {
  const navigate = useNavigate();
  const {
    tenant,
    user,
    permissions,
    isOfflineSession,
    isLocalSandbox,
    syncState,
    syncNow,
    logout
  } = useAuth();

  const [showBibleStudyBanner, setShowBibleStudyBanner] = useState(false);
  const settingsPersonal = useLiveQuery(
    async () => {
      if (user?.id) {
        const match = await db.settings_personal.where('userId').equals(user.id).last();
        if (match) return match;
      }
      return db.settings_personal.toCollection().last();
    },
    [tenant?.id, user?.id]
  );
  const settingsChurch = useLiveQuery(() => db.settings_church.toCollection().last(), [tenant?.id]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('cm_theme') as 'dark' | 'light') || 'dark';
  });

  // Notifications status bar state
  const [alerts, setAlerts] = useState<AppAlertItem[]>(() => loadNotifications(tenant?.id));
  const [showAlertsDrawer, setShowAlertsDrawer] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isNotificationSoundEnabled());
  const [pushPerm, setPushPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const alertsDropdownRef = useRef<HTMLDivElement>(null);

  // Global search states & db metrics queries
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearchResults, setShowSearchResults] = useState(false);
  const searchDropdownRef = useRef<HTMLDivElement>(null);

  const membersList = useLiveQuery(() => db.members.toArray(), [tenant?.id]) || [];
  const eventsList = useLiveQuery(() => db.events.toArray(), [tenant?.id]) || [];
  const transactionsList = useLiveQuery(() => db.transactions.toArray(), [tenant?.id]) || [];
  const eventsSignature = eventsList.map(e => `${e.id}:${e.date}:${e.time || ''}:${e.reminderSet !== false}`).join('|');

  // Reset and collapse dropdowns on click-away mousedown
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(event.target as Node)) {
        setShowSearchResults(false);
      }
      if (alertsDropdownRef.current && !alertsDropdownRef.current.contains(event.target as Node)) {
        setShowAlertsDrawer(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Subscribe to notifications store changes & service worker click navigation
  useEffect(() => {
    setAlerts(loadNotifications(tenant?.id));
    const onNotifUpdate = () => setAlerts(loadNotifications(tenant?.id));
    const onNavEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ route?: string }>).detail;
      if (detail?.route) navigate(detail.route);
    };
    const onSwMessage = (e: MessageEvent) => {
      if (e.data?.type === 'NOTIFICATION_NAVIGATE' && e.data?.route) {
        navigate(e.data.route);
      }
    };

    window.addEventListener(NOTIFICATIONS_EVENT, onNotifUpdate);
    window.addEventListener('cm-navigate-route', onNavEvent);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    return () => {
      window.removeEventListener(NOTIFICATIONS_EVENT, onNotifUpdate);
      window.removeEventListener('cm-navigate-route', onNavEvent);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [tenant?.id, navigate]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('cm_theme', theme);
  }, [theme]);

  // Compute live search results across three database stores
  const searchResults = (() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return { members: [], events: [], transactions: [] };

    const matchedMembers = membersList.filter(m =>
      m.fullName.toLowerCase().includes(q) ||
      (m.email && m.email.toLowerCase().includes(q)) ||
      (m.phone && m.phone.includes(q)) ||
      (m.position && m.position.toLowerCase().includes(q))
    ).slice(0, 5);

    const matchedEvents = eventsList.filter(e =>
      e.name.toLowerCase().includes(q) ||
      (e.venue && e.venue.toLowerCase().includes(q)) ||
      (e.category && e.category.toLowerCase().includes(q))
    ).slice(0, 5);

    const matchedTransactions = transactionsList.filter(t =>
      (t.category && t.category.toLowerCase().includes(q)) ||
      (t.notes && t.notes.toLowerCase().includes(q)) ||
      String(t.amount).includes(q)
    ).slice(0, 5);

    return {
      members: matchedMembers,
      events: matchedEvents,
      transactions: matchedTransactions,
    };
  })();

  const totalResultsCount = searchResults.members.length + searchResults.events.length + searchResults.transactions.length;

  // Check for upcoming event reminders and birthdays every minute while the app is open
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      void requestPushPermission().then(res => setPushPerm(res));
    }

    const tenantPrefix = tenant?.id || 'local';

    const checkNotifications = async () => {
      const now = new Date();
      const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      const todayYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

      const allEvents = await db.events.toArray();
      for (const e of allEvents) {
        if (!e.date || e.reminderSet === false) continue;
        const parts = e.date.split('-').map(Number);
        if (parts.length !== 3 || parts.some(isNaN)) continue;

        const [ey, em, ed] = parts;
        const eventMidnight = new Date(ey, em - 1, ed, 0, 0, 0, 0);
        const daysUntil = Math.round((eventMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));

        const timeParts = (e.time || '09:00').split(':').map(Number);
        const eventDateTime = new Date(
          ey,
          em - 1,
          ed,
          !isNaN(timeParts[0]) ? timeParts[0] : 9,
          !isNaN(timeParts[1]) ? timeParts[1] : 0,
          0,
          0
        );
        const diffHours = (eventDateTime.getTime() - now.getTime()) / (1000 * 60 * 60);

        // 1st Alert: 24 hours (1 day) before the due event start date
        if (daysUntil === 1 || (diffHours > 0 && diffHours <= 24 && daysUntil >= 1)) {
          const key24h = `event_due_24h_${tenantPrefix}_${e.id}_${e.date}`;
          if (!localStorage.getItem(key24h)) {
            localStorage.setItem(key24h, 'true');
            await dispatchPushNotification({
              tenantId: tenant?.id,
              title: 'Event Tomorrow (24h Alert)',
              body: `${e.name} starts tomorrow (${e.date})${e.time ? ' at ' + e.time : ''}${e.venue ? ' • ' + e.venue : ''}.`,
              category: 'event',
              route: `/events?eventId=${e.id}`,
              tag: `event-24h-${tenantPrefix}-${e.id}-${e.date}`
            });
          }
        }

        // 2nd Alert: On the event start date
        if (daysUntil === 0 || e.date === todayYmd) {
          const keyToday = `event_due_today_${tenantPrefix}_${e.id}_${e.date}`;
          if (!localStorage.getItem(keyToday)) {
            localStorage.setItem(keyToday, 'true');
            await dispatchPushNotification({
              tenantId: tenant?.id,
              title: 'Event Starting Today',
              body: `${e.name} is happening today${e.time ? ' at ' + e.time : ''}${e.venue ? ' • ' + e.venue : ''}!`,
              category: 'event',
              route: `/events?eventId=${e.id}`,
              tag: `event-today-${tenantPrefix}-${e.id}-${e.date}`
            });
          }
        }
      }

      const allMembers = await db.members.toArray();
      const currentMonth = now.getMonth() + 1;
      const currentDay = now.getDate();
      const currentYear = now.getFullYear();

      for (const m of allMembers) {
        if (m.dob) {
          const dobParts = m.dob.split('-');
          if (dobParts.length === 3) {
            const bMonth = parseInt(dobParts[1], 10);
            const bDay = parseInt(dobParts[2], 10);

            if (bMonth === currentMonth && bDay === currentDay) {
              const bdayKey = `birthday_reminded_${tenantPrefix}_${m.id}_${currentYear}`;
              if (!localStorage.getItem(bdayKey)) {
                localStorage.setItem(bdayKey, 'true');
                await dispatchPushNotification({
                  tenantId: tenant?.id,
                  title: 'Birthday Alert! 🎉',
                  body: `Today is ${m.fullName}'s birthday! Wish them well!`,
                  category: 'birthday',
                  route: '/members',
                  tag: `bday-${tenantPrefix}-${m.id}-${currentYear}`
                });
              }
            }
          }
        }
      }
    };

    const interval = setInterval(() => void checkNotifications(), 1000 * 60);
    const initialTimer = setTimeout(() => void checkNotifications(), 1200);

    return () => {
      clearInterval(interval);
      clearTimeout(initialTimer);
    };
  }, [tenant?.id, eventsSignature]);

  // PWA Native App Install Banner Handlers
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallable, setIsInstallable] = useState(false);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setIsInstallable(true);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);

    if (window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone) {
      setIsInstallable(false);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    console.log(`PWA native install outcome is: ${outcome}`);
    setDeferredPrompt(null);
    setIsInstallable(false);
  };

  // Daily Bible study push reminder check loop
  useEffect(() => {
    const tenantPrefix = tenant?.id || 'local';
    const checkBibleStudyReminder = async () => {
      const todayStr = new Date().toISOString().split('T')[0];
      const bibleReminderKey = `bible_study_reminded_${tenantPrefix}_${todayStr}`;

      if (!localStorage.getItem(bibleReminderKey)) {
        setShowBibleStudyBanner(true);
        const pushedKey = `bible_study_pushed_${tenantPrefix}_${todayStr}`;
        if (!localStorage.getItem(pushedKey)) {
          localStorage.setItem(pushedKey, 'true');
          await dispatchPushNotification({
            tenantId: tenant?.id,
            title: 'Bible Study Reminder 📖',
            body: 'Have you found time to commit yourself to learning about the word of God? Take a few minutes to read the Word!',
            category: 'bible',
            route: '/bible-study',
            tag: `daily-bible-reminder-${tenantPrefix}-${todayStr}`
          });
        }
      }
    };

    const startTimer = setTimeout(() => void checkBibleStudyReminder(), 3500);
    const checkInterval = setInterval(() => void checkBibleStudyReminder(), 1000 * 60 * 5);

    return () => {
      clearTimeout(startTimer);
      clearInterval(checkInterval);
    };
  }, [tenant?.id]);

  const unreadAlertsCount = alerts.filter(a => !a.read).length;
  const activeChurchLogo = settingsChurch?.logo || tenant?.logo || "";
  const activeAvatar = settingsPersonal?.profileImage || user?.profileImage || "";
  const displayChurchName = settingsChurch?.name || tenant?.name || "Apostolic Faith Church";
  const displaySubtitle = settingsChurch?.district
    ? `${settingsChurch.district}${settingsChurch.province ? ` • ${settingsChurch.province}` : ''}${settingsChurch.branch ? ` • ${settingsChurch.branch}` : ''}`
    : [tenant?.district, tenant?.province, tenant?.branch].filter(Boolean).join(" • ") || "Multi-Tenant Church Workspace";

  return (
    <div className="flex h-screen bg-midnight-950 text-slate-300 font-sans overflow-hidden">
      <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} />
      <div className="flex flex-1 flex-col overflow-hidden w-full">
        <header className="h-16 border-b border-midnight-800 bg-midnight-900/50 flex items-center justify-between px-4 md:px-8 backdrop-blur-sm shrink-0 gap-2">
          <div className="flex items-center gap-2 md:gap-3 min-w-0">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="p-1.5 -ml-1.5 mr-1 text-slate-400 hover:text-white md:hidden"
            >
              <Menu className="w-6 h-6" />
            </button>
            {activeChurchLogo ? (
              <img
                src={activeChurchLogo}
                alt="Church logo"
                className="w-8 h-8 md:w-10 md:h-10 object-contain rounded-md border border-midnight-700 bg-midnight-950 p-0.5 shrink-0 hidden sm:block"
              />
            ) : (
              <img
                src="/church-logo.png"
                alt="Church logo"
                className="w-8 h-8 md:w-10 md:h-10 object-cover rounded-md border border-gold-500/25 shrink-0 shadow-[0_0_12px_rgba(251,191,36,0.2)] hidden sm:block"
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                }}
              />
            )}
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-white font-bold text-sm md:text-lg leading-tight truncate max-w-[130px] sm:max-w-xs">
                  {displayChurchName}
                </h2>
                {tenant?.id && (
                  <span className="hidden xl:inline-block text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-gold-500/10 border border-gold-500/25 text-gold-400">
                    {tenant.id}
                  </span>
                )}
              </div>
              <p className="text-[9px] md:text-[10px] text-slate-500 uppercase font-semibold tracking-wider truncate max-w-[140px] sm:max-w-xs">
                {displaySubtitle}
              </p>
            </div>
          </div>

          {/* Global Search Bar */}
          <div className="relative flex-1 max-w-xs xl:max-w-md mx-2 hidden lg:block" ref={searchDropdownRef}>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setShowSearchResults(true);
                }}
                onFocus={() => setShowSearchResults(true)}
                placeholder="Search members, events, or budgets..."
                className="w-full bg-midnight-950/60 border border-midnight-800 rounded-lg pl-9 pr-8 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-gold-500/55 transition-all font-medium"
              />
              {searchQuery && (
                <button
                  onClick={() => {
                    setSearchQuery("");
                    setShowSearchResults(false);
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 hover:bg-midnight-850 rounded-full"
                >
                  <X className="w-3 h-3 text-slate-400 hover:text-white" />
                </button>
              )}
            </div>

            {showSearchResults && searchQuery.trim() && (
              <div className="absolute top-full left-0 right-0 mt-2 bg-midnight-900 border border-midnight-800 rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.85)] z-[199] overflow-hidden backdrop-blur-md max-h-[380px] overflow-y-auto custom-scrollbar">
                {totalResultsCount === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No records found for "{searchQuery}"
                  </div>
                ) : (
                  <div className="p-2 space-y-3">
                    {searchResults.members.length > 0 && (
                      <div className="space-y-1 text-left">
                        <span className="px-2.5 py-1 text-[10px] font-black uppercase text-gold-500/85 tracking-widest font-mono flex items-center gap-1.5">
                          <Users className="w-3 h-3 text-gold-500" />
                          <span>Members Matched ({searchResults.members.length})</span>
                        </span>
                        <div className="space-y-0.5">
                          {searchResults.members.map(m => (
                            <button
                              key={m.id}
                              onClick={() => {
                                setShowSearchResults(false);
                                setSearchQuery("");
                                navigate(`/members`);
                              }}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-midnight-950 rounded-lg transition-colors flex justify-between items-center"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-200 truncate">{m.fullName}</p>
                                <p className="text-[10px] text-slate-500 truncate font-mono">{m.email || m.phone || "No contact info"}</p>
                              </div>
                              <span className="text-[9px] bg-gold-500/10 border border-gold-500/20 text-gold-400 px-1.5 py-0.5 rounded font-mono shrink-0">
                                {m.position || "Member"}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {searchResults.events.length > 0 && (
                      <div className="border-t border-midnight-850/45 pt-2 space-y-1 text-left">
                        <span className="px-2.5 py-1 text-[10px] font-black uppercase text-gold-500/85 tracking-widest font-mono flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-gold-500" />
                          <span>Events Matched ({searchResults.events.length})</span>
                        </span>
                        <div className="space-y-0.5">
                          {searchResults.events.map(e => (
                            <button
                              key={e.id}
                              onClick={() => {
                                setShowSearchResults(false);
                                setSearchQuery("");
                                navigate(`/events`);
                              }}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-midnight-950 rounded-lg transition-colors flex justify-between items-center"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-200 truncate">{e.name}</p>
                                <p className="text-[10px] text-slate-500 truncate font-mono">Location: {e.venue || "TBD"}</p>
                              </div>
                              <span className="text-[9px] bg-emerald-500/15 text-emerald-400 border border-emerald-500/15 px-1.5 py-0.5 rounded font-mono shrink-0 font-black">
                                {e.date}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {searchResults.transactions.length > 0 && (
                      <div className="border-t border-midnight-850/45 pt-2 space-y-1 text-left">
                        <span className="px-2.5 py-1 text-[10px] font-black uppercase text-gold-500/85 tracking-widest font-mono flex items-center gap-1.5">
                          <Coins className="w-3.5 h-3.5 text-gold-500" />
                          <span>Ledger Matched ({searchResults.transactions.length})</span>
                        </span>
                        <div className="space-y-0.5">
                          {searchResults.transactions.map(t => (
                            <button
                              key={t.id}
                              onClick={() => {
                                setShowSearchResults(false);
                                setSearchQuery("");
                                navigate(`/accounting`);
                              }}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-midnight-950 rounded-lg transition-colors flex justify-between items-center"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-200 truncate">{t.category}</p>
                                <p className="text-[10px] text-slate-500 truncate font-mono italic">"{t.notes || "Statement entries"}"</p>
                              </div>
                              <span className={`text-[10px] font-mono font-bold shrink-0 ${
                                t.type === 'income' ? 'text-emerald-400' : 'text-rose-400'
                              }`}>
                                {t.type === 'income' ? '+' : '-'}${t.amount}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 md:gap-3 shrink-0">
            {/* Cloud Sync Indicator / Manual Trigger */}
            {!isLocalSandbox && (
              <button
                onClick={() => void syncNow()}
                disabled={syncState.status === 'syncing'}
                title={
                  syncState.errorMessage
                    ? syncState.errorMessage
                    : syncState.lastSyncedAt
                      ? `Last synced: ${new Date(syncState.lastSyncedAt).toLocaleTimeString()}`
                      : 'Sync with Cloudflare D1'
                }
                className={`p-1.5 md:px-2.5 md:py-1.5 rounded border flex items-center gap-1.5 transition text-[10px] md:text-xs font-semibold ${
                  syncState.status === 'error'
                    ? 'bg-rose-950/40 border-rose-500/30 text-rose-400 hover:bg-rose-950/60'
                    : syncState.status === 'offline' || isOfflineSession
                      ? 'bg-midnight-950 border-midnight-800 text-amber-400 hover:bg-midnight-900'
                      : 'bg-midnight-950 border-emerald-500/25 text-emerald-400 hover:bg-midnight-900'
                }`}
              >
                {syncState.status === 'syncing' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : syncState.status === 'error' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                ) : syncState.status === 'offline' || isOfflineSession ? (
                  <CloudOff className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Cloud className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="hidden md:inline">
                  {syncState.status === 'syncing'
                    ? 'Syncing...'
                    : syncState.status === 'error'
                      ? 'Sync Retry'
                      : syncState.status === 'offline' || isOfflineSession
                        ? `Offline${syncState.pendingCount > 0 ? ` (${syncState.pendingCount})` : ''}`
                        : `D1 Synced${syncState.pendingCount > 0 ? ` (${syncState.pendingCount})` : ''}`}
                </span>
              </button>
            )}

            {/* Custom browser PWA install button */}
            {isInstallable && deferredPrompt && (
              <button
                onClick={handleInstallClick}
                className="p-1.5 md:p-2 bg-gradient-to-r from-gold-500 to-gold-600 text-midnight-950 hover:from-gold-400 hover:to-gold-500 rounded flex items-center gap-1.5 transition text-[10px] md:text-xs font-bold shadow-[0_0_15px_rgba(251,191,36,0.25)]"
                title="Install Church Master Pro on your desktop or mobile home screen as a native application"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden xl:inline">Install App</span>
              </button>
            )}

            {/* Theme Toggle Button */}
            <button
              onClick={() => setTheme(prev => prev === 'dark' ? 'light' : 'dark')}
              className="p-1.5 md:p-2 bg-midnight-950 text-slate-400 hover:text-gold-400 hover:bg-midnight-900 rounded border border-midnight-800 flex items-center justify-center transition"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-gold-500" /> : <Moon className="w-4 h-4 text-slate-500" />}
            </button>



            {/* Status Bar Push Notifications & Alerts Center */}
            <div className="relative" ref={alertsDropdownRef}>
              <button
                type="button"
                onClick={() => setShowAlertsDrawer(prev => !prev)}
                className={`relative p-1.5 md:p-2 rounded border flex items-center justify-center transition cursor-pointer ${
                  unreadAlertsCount > 0
                    ? 'bg-gold-500/10 border-gold-500/35 text-gold-400 hover:bg-gold-500/20'
                    : 'bg-midnight-950 border-midnight-800 text-slate-400 hover:text-gold-400 hover:bg-midnight-900'
                }`}
                title="Notifications & Reminders"
              >
                {unreadAlertsCount > 0 ? (
                  <BellRing className="w-4 h-4 animate-pulse text-gold-400" />
                ) : (
                  <Bell className="w-4 h-4" />
                )}
                {unreadAlertsCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-full bg-rose-500 text-white text-[9px] font-black flex items-center justify-center shadow-md border border-midnight-950">
                    {unreadAlertsCount > 9 ? '9+' : unreadAlertsCount}
                  </span>
                )}
              </button>

              {showAlertsDrawer && (
                <div className="absolute right-0 top-full mt-2 w-80 sm:w-96 bg-midnight-900 border border-midnight-700 rounded-xl shadow-[0_24px_60px_rgba(0,0,0,0.85)] z-[210] overflow-hidden backdrop-blur-md">
                  <div className="px-4 py-3 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bell className="w-4 h-4 text-gold-400" />
                      <span className="text-xs font-black uppercase tracking-wider text-slate-100">
                        Alerts & Push Center
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !soundEnabled;
                          setSoundEnabled(next);
                          setNotificationSoundEnabled(next);
                        }}
                        className="p-1.5 rounded bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-gold-400 transition cursor-pointer"
                        title={soundEnabled ? 'Mute notification chime' : 'Enable notification chime'}
                      >
                        {soundEnabled ? <Volume2 className="w-3.5 h-3.5 text-emerald-400" /> : <VolumeX className="w-3.5 h-3.5 text-slate-500" />}
                      </button>
                      {unreadAlertsCount > 0 && (
                        <button
                          type="button"
                          onClick={() => markAllNotificationsRead(tenant?.id)}
                          className="p-1.5 rounded bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-emerald-400 transition cursor-pointer"
                          title="Mark all as read"
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {alerts.length > 0 && (
                        <button
                          type="button"
                          onClick={() => clearAllNotifications(tenant?.id)}
                          className="p-1.5 rounded bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-rose-400 transition cursor-pointer"
                          title="Clear notification history"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {pushPerm !== 'granted' && pushPerm !== 'unsupported' && (
                    <div className="px-4 py-2.5 bg-gold-500/10 border-b border-gold-500/20 flex items-center justify-between gap-2">
                      <span className="text-[10px] text-gold-300 font-semibold leading-snug">
                        Enable device push alerts for Bible study, events & birthdays.
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await requestPushPermission();
                          setPushPerm(res);
                          if (res === 'granted') {
                            await dispatchPushNotification({
                              tenantId: tenant?.id,
                              title: 'Push Alerts Enabled',
                              body: 'You will now receive push notifications with sound alerts.',
                              category: 'system',
                              route: '/'
                            });
                          }
                        }}
                        className="px-2.5 py-1 bg-gold-500 hover:bg-gold-400 text-midnight-950 rounded text-[10px] font-black uppercase shrink-0 cursor-pointer"
                      >
                        Enable
                      </button>
                    </div>
                  )}

                  <div className="max-h-80 overflow-y-auto divide-y divide-midnight-800/70 custom-scrollbar">
                    {alerts.length === 0 ? (
                      <div className="p-6 text-center space-y-1">
                        <Bell className="w-6 h-6 text-slate-600 mx-auto" />
                        <p className="text-xs text-slate-400 font-medium">No alerts yet</p>
                        <p className="text-[10px] text-slate-500">Bible study reminders, event alerts & birthdays will appear here.</p>
                      </div>
                    ) : (
                      alerts.map(item => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            markNotificationRead(tenant?.id, item.id);
                            setShowAlertsDrawer(false);
                            navigate(item.route || '/');
                          }}
                          className={`w-full text-left px-4 py-3 hover:bg-midnight-950/70 transition flex items-start gap-3 cursor-pointer ${
                            !item.read ? 'bg-gold-500/5' : ''
                          }`}
                        >
                          <div className="w-7 h-7 rounded-full bg-midnight-950 border border-midnight-800 flex items-center justify-center shrink-0 mt-0.5">
                            {item.category === 'bible' ? (
                              <BookOpen className="w-3.5 h-3.5 text-gold-400" />
                            ) : item.category === 'event' ? (
                              <Calendar className="w-3.5 h-3.5 text-blue-400" />
                            ) : item.category === 'birthday' ? (
                              <Gift className="w-3.5 h-3.5 text-pink-400" />
                            ) : (
                              <Bell className="w-3.5 h-3.5 text-emerald-400" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className={`text-xs font-bold truncate ${!item.read ? 'text-white' : 'text-slate-300'}`}>
                                {item.title}
                              </p>
                              {!item.read && <span className="w-2 h-2 rounded-full bg-gold-400 shrink-0" />}
                            </div>
                            <p className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">{item.body}</p>
                            <p className="text-[9px] text-slate-500 font-mono mt-1">
                              {new Date(item.createdAt).toLocaleString()}
                            </p>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="text-right hidden sm:block">
              <p className="text-[9px] text-slate-500 uppercase font-bold tracking-wider">{permissions.roleLabel}</p>
              <p className="text-xs md:text-sm font-medium text-gold-500 truncate max-w-[110px] md:max-w-[170px]">
                {settingsPersonal?.name || user?.fullName || "Member"}
              </p>
            </div>
            <div className="w-8 h-8 md:w-9 md:h-9 rounded-full border-2 border-midnight-800 overflow-hidden bg-midnight-800 flex items-center justify-center shrink-0">
              {activeAvatar ? (
                <img src={activeAvatar} alt="" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full bg-gradient-to-br from-midnight-700 to-midnight-900 flex items-center justify-center text-[10px] md:text-xs font-bold text-white uppercase">
                  {(settingsPersonal?.name || user?.fullName || "A").charAt(0)}
                </div>
              )}
            </div>

            <button
              onClick={logout}
              className="p-1.5 md:p-2 bg-midnight-950 text-slate-400 hover:text-rose-400 hover:bg-midnight-900 rounded border border-midnight-800 flex items-center justify-center transition"
              title="Sign Out / Switch Workspace"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-3 md:p-8 flex flex-col justify-between">
          <div className="mx-auto max-w-full w-full">
            <Outlet />
          </div>

          {/* Integrated Universal Copyright and Comfort Designs branding Footer */}
          <footer className="mt-16 pt-8 pb-3 border-t border-midnight-800 text-center space-y-2 shrink-0">
            <p className="text-slate-500 text-xs font-bold tracking-wide uppercase">© 2026 Church Master Pro. All Rights Reserved.</p>
            <p className="text-slate-400 text-xs font-semibold">
              Designed with ❤️ by{" "}
              <a
                href="tel:+263772824132"
                className="text-gold-500 hover:text-gold-400 hover:underline transition font-bold font-mono"
              >
                Comfort Designs - +263772824132
              </a>
            </p>
          </footer>
        </main>
      </div>

      {/* Daily Bible Study Push/In-App Alert Overlay */}
      {showBibleStudyBanner && (
        <div className="fixed bottom-6 left-6 right-6 md:left-auto md:right-8 md:max-w-md bg-zinc-950/95 border border-gold-500/30 rounded-xl p-5 shadow-[0_15px_40px_rgba(0,0,0,0.7)] z-[999] animate-in slide-in-from-bottom-5 duration-300 backdrop-blur-md">
          <div className="flex gap-3.5">
            <div className="w-10 h-10 rounded-full bg-gold-500/10 border border-gold-500/25 flex items-center justify-center text-gold-500 shrink-0">
              <Sparkles className="w-5 h-5 animate-pulse text-gold-400" />
            </div>
            <div className="flex-1 text-left">
              <h4 className="text-xs font-black uppercase text-gold-500 tracking-wider flex items-center gap-2 mb-1.5 font-mono">
                <span>Daily Encouragement</span>
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping shrink-0" />
              </h4>
              <p className="text-xs text-slate-100 font-medium leading-relaxed mb-4">
                Have you found time to commit yourself to learning about the word of God? Take a few minutes to read the Word!!
              </p>
              <div className="flex gap-3 justify-end items-center">
                <button
                  onClick={() => {
                    const todayStr = new Date().toISOString().split('T')[0];
                    const tenantPrefix = tenant?.id || 'local';
                    localStorage.setItem(`bible_study_reminded_${tenantPrefix}_${todayStr}`, 'true');
                    setShowBibleStudyBanner(false);
                  }}
                  className="px-3 py-1.5 text-[10px] uppercase font-black text-slate-500 hover:text-slate-300 transition cursor-pointer font-mono"
                >
                  Dismiss
                </button>
                <button
                  onClick={() => {
                    const todayStr = new Date().toISOString().split('T')[0];
                    const tenantPrefix = tenant?.id || 'local';
                    localStorage.setItem(`bible_study_reminded_${tenantPrefix}_${todayStr}`, 'true');
                    setShowBibleStudyBanner(false);
                    navigate('/bible-study');
                  }}
                  className="px-4 py-2 bg-gradient-to-r from-gold-500 to-gold-600 hover:from-gold-400 hover:to-gold-500 text-midnight-950 text-[10px] font-black uppercase tracking-wider rounded-lg transition cursor-pointer shadow-md"
                >
                  Read Now →
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
