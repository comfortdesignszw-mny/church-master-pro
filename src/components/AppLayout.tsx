import { useState, useEffect, useMemo, useRef } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { WorkspaceAuthGate } from "./WorkspaceAuthGate";
import { FirstLoginPinModal } from "./FirstLoginPinModal";
import { LegalDocsModal, type LegalDocType } from "./LegalDocsModal";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/db";
import { useAuth } from "@/lib/auth";
import {
  Download, Menu, Moon, Sun, Sparkles,
  Search, Users, Calendar, Coins, X, Cloud, CloudOff,
  RefreshCw, LogOut, AlertCircle, Bell, BellRing, Volume2, VolumeX, CheckCheck, Trash2, BookOpen, Gift, Check, ArrowUpRight, Megaphone, KeyRound, Lock, ShieldAlert
} from "lucide-react";
import {
  dispatchPushNotification,
  loadNotifications,
  markNotificationRead,
  dismissNotification,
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
    isIdleLocked,
    needsServerReauth,
    reverifyActiveSession,
    unlockIdleSession,
    getPendingUnsyncedCount,
    syncState,
    syncNow,
    logout,
    purgeDeviceAndLogout
  } = useAuth();

  const [showReconnectModal, setShowReconnectModal] = useState(false);
  const [reconnectPin, setReconnectPin] = useState("");
  const [reconnectError, setReconnectError] = useState("");
  const [reconnectSubmitting, setReconnectSubmitting] = useState(false);

  // Idle lock modal state
  const [idlePin, setIdlePin] = useState("");
  const [idleError, setIdleError] = useState("");
  const [idleUnlocking, setIdleUnlocking] = useState(false);

  // Sign out & remove device data confirmation modal
  const [showLogoutMenuModal, setShowLogoutMenuModal] = useState(false);
  const [unsyncedWarnCount, setUnsyncedWarnCount] = useState(0);
  const [purgingDevice, setPurgingDevice] = useState(false);

  const [showBibleStudyBanner, setShowBibleStudyBanner] = useState(false);
  const [hideEventTicker, setHideEventTicker] = useState(false);
  const settingsPersonal = useLiveQuery(
    async () => {
      if (!user?.id) return undefined;
      return db.settings_personal.where('userId').equals(user.id).last();
    },
    [tenant?.id, user?.id]
  );
  const settingsChurch = useLiveQuery(() => db.settings_church.toCollection().last(), [tenant?.id]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [legalDoc, setLegalDoc] = useState<LegalDocType | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('cm_theme') as 'dark' | 'light') || 'dark';
  });

  // Notifications status bar state
  const [alerts, setAlerts] = useState<AppAlertItem[]>(() => loadNotifications(tenant?.id));
  const [showAlertsDrawer, setShowAlertsDrawer] = useState(false);
  const [alertsFilter, setAlertsFilter] = useState<'all' | 'unread'>('all');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isNotificationSoundEnabled());
  const [pushPerm, setPushPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const alertsDropdownRef = useRef<HTMLDivElement>(null);
  const alertsButtonRef = useRef<HTMLButtonElement>(null);

  // Global search states & db metrics queries
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearchResults, setShowSearchResults] = useState(false);
  const searchDropdownRef = useRef<HTMLDivElement>(null);

  const membersList = useLiveQuery(() => db.members.toArray(), [tenant?.id]) || [];
  const eventsList = useLiveQuery(() => db.events.toArray(), [tenant?.id]) || [];
  const transactionsList = useLiveQuery(() => db.transactions.toArray(), [tenant?.id]) || [];
  const noticesList = useLiveQuery(() => db.church_notices.toArray(), [tenant?.id]) || [];
  const eventsSignature = eventsList.map(e => `${e.id}:${e.date}:${e.time || ''}:${e.reminderSet !== false}`).join('|');

  const dueEventReminders = useMemo(() => {
    const today = new Date();
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const parseLocalDate = (ymd?: string): Date | null => {
      if (!ymd) return null;
      const parts = ymd.split('-').map(Number);
      if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
      return new Date(parts[0], parts[1] - 1, parts[2]);
    };

    const items: Array<{
      id: number | string;
      name: string;
      whenLabel: string;
      time: string;
      venue: string;
      daysUntil: number;
      urgent: boolean;
    }> = [];

    for (const ev of eventsList) {
      if (ev.reminderSet === false || !ev.date) continue;
      const start = parseLocalDate(ev.date);
      if (!start) continue;
      const end = parseLocalDate(ev.endDate) || start;
      const daysUntil = Math.round((start.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
      const endsInFuture = end.getTime() >= todayMidnight.getTime();

      if (daysUntil < 0 && !endsInFuture) continue;
      if (daysUntil > 14) continue;

      let whenLabel = `In ${daysUntil} days (${ev.date})`;
      if (daysUntil <= 0 && endsInFuture) {
        whenLabel = daysUntil === 0 ? 'Today' : `Happening Now (ends ${ev.endDate})`;
      } else if (daysUntil === 1) {
        whenLabel = 'Tomorrow';
      }

      items.push({
        id: ev.id ?? ev.syncId ?? ev.name,
        name: ev.name,
        whenLabel,
        time: ev.time || '',
        venue: ev.venue || '',
        daysUntil: Math.max(0, daysUntil),
        urgent: daysUntil <= 1
      });
    }

    return items.sort((a, b) => a.daysUntil - b.daysUntil);
  }, [eventsList]);

  // Reset and collapse dropdowns on click-away mousedown or Escape key
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(target)) {
        setShowSearchResults(false);
      }
      if (
        alertsDropdownRef.current &&
        !alertsDropdownRef.current.contains(target) &&
        !(alertsButtonRef.current && alertsButtonRef.current.contains(target))
      ) {
        setShowAlertsDrawer(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setShowAlertsDrawer(false);
        setShowSearchResults(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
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

    const onOpenReconnect = () => {
      setReconnectError("");
      setReconnectPin("");
      setShowReconnectModal(true);
    };

    window.addEventListener(NOTIFICATIONS_EVENT, onNotifUpdate);
    window.addEventListener('cm-navigate-route', onNavEvent);
    window.addEventListener('cm-open-reconnect-sync', onOpenReconnect);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    return () => {
      window.removeEventListener(NOTIFICATIONS_EVENT, onNotifUpdate);
      window.removeEventListener('cm-navigate-route', onNavEvent);
      window.removeEventListener('cm-open-reconnect-sync', onOpenReconnect);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [tenant?.id, navigate]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('cm_theme', theme);
  }, [theme]);

  // Compute live search results across database stores
  const searchResults = (() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return { members: [], events: [], transactions: [], notices: [] };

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

    const matchedNotices = noticesList.filter(n =>
      n.heading.toLowerCase().includes(q) ||
      n.body.toLowerCase().includes(q) ||
      n.authorName.toLowerCase().includes(q)
    ).slice(0, 5);

    return {
      members: matchedMembers,
      events: matchedEvents,
      transactions: matchedTransactions,
      notices: matchedNotices,
    };
  })();

  const totalResultsCount =
    searchResults.members.length +
    searchResults.events.length +
    searchResults.transactions.length +
    searchResults.notices.length;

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
        <header className="relative z-40 h-16 border-b border-midnight-800/90 bg-midnight-900/85 flex items-center justify-between px-4 md:px-8 backdrop-blur-md shrink-0 gap-2 shadow-[0_8px_30px_rgba(2,6,23,0.45)]">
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
                placeholder="Search members, events, notices, or ledger..."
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

                    {searchResults.notices.length > 0 && (
                      <div className="border-t border-midnight-850/45 pt-2 space-y-1 text-left">
                        <span className="px-2.5 py-1 text-[10px] font-black uppercase text-gold-500/85 tracking-widest font-mono flex items-center gap-1.5">
                          <Megaphone className="w-3.5 h-3.5 text-gold-500" />
                          <span>Notices Matched ({searchResults.notices.length})</span>
                        </span>
                        <div className="space-y-0.5">
                          {searchResults.notices.map(n => (
                            <button
                              key={n.syncId}
                              onClick={() => {
                                setShowSearchResults(false);
                                setSearchQuery("");
                                navigate(`/notices`);
                              }}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-midnight-950 rounded-lg transition-colors flex justify-between items-center gap-2"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-200 truncate">{n.heading}</p>
                                <p className="text-[10px] text-slate-500 truncate">By {n.authorName}</p>
                              </div>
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
                type="button"
                onClick={() => {
                  if (needsServerReauth) {
                    setReconnectError("");
                    setReconnectPin("");
                    setShowReconnectModal(true);
                    return;
                  }
                  void syncNow({ forceFull: true });
                }}
                disabled={syncState.status === 'syncing'}
                title={
                  needsServerReauth
                    ? 'Session verification required — click to enter your PIN and resume sync'
                    : syncState.errorMessage
                      ? syncState.errorMessage
                      : syncState.lastSyncedAt
                        ? `Last synced: ${new Date(syncState.lastSyncedAt).toLocaleTimeString()}`
                        : 'Sync with Cloudflare D1'
                }
                className={`p-1.5 md:px-2.5 md:py-1.5 rounded border flex items-center gap-1.5 transition text-[10px] md:text-xs font-semibold cursor-pointer ${
                  syncState.status === 'error' || needsServerReauth
                    ? 'bg-rose-950/40 border-rose-500/35 text-rose-300 hover:bg-rose-950/60'
                    : syncState.status === 'offline' || isOfflineSession
                      ? 'bg-midnight-950 border-amber-500/30 text-amber-400 hover:bg-midnight-900'
                      : 'bg-midnight-950 border-emerald-500/25 text-emerald-400 hover:bg-midnight-900'
                }`}
              >
                {syncState.status === 'syncing' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : needsServerReauth ? (
                  <KeyRound className="w-3.5 h-3.5 shrink-0" />
                ) : syncState.status === 'error' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                ) : syncState.status === 'offline' || isOfflineSession ? (
                  <CloudOff className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Cloud className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="hidden md:inline whitespace-nowrap">
                  {syncState.status === 'syncing'
                    ? 'Syncing...'
                    : needsServerReauth
                      ? 'Reconnect Sync'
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



            {/* Status Bar Push Notifications Bell Trigger */}
            <div className="relative">
              <button
                ref={alertsButtonRef}
                type="button"
                aria-expanded={showAlertsDrawer}
                aria-label="Open notifications"
                onClick={() => setShowAlertsDrawer(prev => !prev)}
                className={`relative p-1.5 md:p-2 rounded-lg border flex items-center justify-center transition cursor-pointer ${
                  showAlertsDrawer
                    ? 'bg-gold-500/20 border-gold-400 text-gold-300 shadow-[0_0_16px_rgba(251,191,36,0.25)]'
                    : unreadAlertsCount > 0
                      ? 'bg-gold-500/10 border-gold-500/40 text-gold-400 hover:bg-gold-500/20'
                      : 'bg-midnight-950 border-midnight-800 text-slate-400 hover:text-gold-400 hover:bg-midnight-900'
                }`}
                title={unreadAlertsCount > 0 ? `${unreadAlertsCount} unread notification(s)` : 'Notifications & Reminders'}
              >
                {unreadAlertsCount > 0 ? (
                  <BellRing className="w-4 h-4 text-gold-400" />
                ) : (
                  <Bell className="w-4 h-4" />
                )}
                {unreadAlertsCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[9px] font-black tabular-nums flex items-center justify-center shadow-md border border-midnight-950">
                    {unreadAlertsCount > 9 ? '9+' : unreadAlertsCount}
                  </span>
                )}
              </button>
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
              type="button"
              onClick={async () => {
                const count = await getPendingUnsyncedCount();
                setUnsyncedWarnCount(count);
                setShowLogoutMenuModal(true);
              }}
              className="p-1.5 md:p-2 bg-midnight-950 text-slate-400 hover:text-rose-400 hover:bg-midnight-900 rounded border border-midnight-800 flex items-center justify-center transition cursor-pointer"
              title="Sign Out or Remove Data from Device"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Minimal Floating Left-to-Right Event Due-Date Reminder Carousel */}
        {dueEventReminders.length > 0 && !hideEventTicker && (
          <div
            role="region"
            aria-label="Upcoming Event Due Dates"
            className="relative z-30 h-7 bg-midnight-900/75 backdrop-blur-md border-b border-midnight-800/70 flex items-center gap-2 px-3 md:px-6 shrink-0 marquee-group overflow-hidden"
          >
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-gold-400 shrink-0 pr-2 border-r border-midnight-800">
              <Calendar className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">Events Due</span>
            </span>

            <div className="flex-1 overflow-hidden">
              <div className="animate-marquee-ltr whitespace-nowrap text-[11px] font-medium text-slate-300">
                {[0, 1].map((dupIdx) => (
                  <div key={dupIdx} className="inline-flex items-center gap-6 pr-10">
                    {dueEventReminders.map((ev) => (
                      <button
                        key={`${dupIdx}-${ev.id}`}
                        type="button"
                        onClick={() => navigate(`/events?eventId=${ev.id}`)}
                        className="inline-flex items-center gap-1.5 hover:text-gold-400 transition cursor-pointer"
                      >
                        <span className={ev.urgent ? 'text-gold-400 font-bold' : 'text-slate-200 font-semibold'}>
                          {ev.whenLabel}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span className="text-slate-100 font-medium">{ev.name}</span>
                        {ev.time && (
                          <span className="text-slate-400 font-mono tabular-nums">{ev.time}</span>
                        )}
                        {ev.venue && (
                          <span className="text-slate-400">({ev.venue})</span>
                        )}
                        <span className="text-slate-600 pl-2">•</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setHideEventTicker(true)}
              className="p-0.5 rounded text-slate-500 hover:text-slate-200 transition shrink-0 cursor-pointer"
              title="Hide event reminder bar"
              aria-label="Hide event reminder carousel"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <main className="flex-1 overflow-y-auto p-3 md:p-8 flex flex-col justify-between">
          <div className="mx-auto max-w-full w-full">
            <Outlet />
          </div>

          {/* Integrated Universal Copyright, Legal Docs, and Comfort Designs branding Footer */}
          <footer className="mt-16 pt-8 pb-3 border-t border-midnight-800 text-center space-y-2.5 shrink-0">
            <p className="text-slate-500 text-xs font-bold tracking-wide uppercase">© 2026 Church Master Pro. All Rights Reserved.</p>
            <div className="flex items-center justify-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => setLegalDoc('terms')}
                className="text-slate-400 hover:text-gold-400 hover:underline font-semibold transition cursor-pointer"
              >
                Terms of Use
              </button>
              <span className="text-slate-700">•</span>
              <button
                type="button"
                onClick={() => setLegalDoc('privacy')}
                className="text-slate-400 hover:text-gold-400 hover:underline font-semibold transition cursor-pointer"
              >
                Privacy Policy
              </button>
            </div>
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

      {/* Top-Layer Floating Notification Center Window Overlay */}
      {showAlertsDrawer && (() => {
        const visibleAlerts = alertsFilter === 'unread' ? alerts.filter(a => !a.read) : alerts;
        return (
          <>
            {/* Click anywhere outside notification window to close */}
            <div
              className="fixed inset-0 z-[310] bg-midnight-950/45 backdrop-blur-[1.5px] animate-in fade-in duration-150"
              onClick={() => setShowAlertsDrawer(false)}
              aria-hidden="true"
            />
            <div
              ref={alertsDropdownRef}
              role="dialog"
              aria-label="Notifications Window"
              className="fixed top-[72px] left-3 right-3 sm:left-auto sm:right-6 md:right-8 sm:w-[420px] bg-midnight-900 border border-midnight-700/90 rounded-2xl shadow-[0_28px_70px_rgba(0,0,0,0.85)] z-[320] overflow-hidden backdrop-blur-xl animate-in fade-in slide-in-from-top-2 duration-150 flex flex-col max-h-[calc(100vh-92px)]"
            >
              {/* Window Header */}
              <div className="px-4 py-3.5 border-b border-midnight-800 bg-midnight-950/85 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-gold-500/15 border border-gold-500/30 flex items-center justify-center shrink-0">
                    <BellRing className="w-4 h-4 text-gold-400" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-xs font-bold tracking-wide text-slate-100 truncate">
                      Notifications
                    </h3>
                    <p className="text-[11px] text-slate-400 tabular-nums">
                      {unreadAlertsCount > 0 ? `${unreadAlertsCount} unread message${unreadAlertsCount === 1 ? '' : 's'}` : 'All caught up'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !soundEnabled;
                      setSoundEnabled(next);
                      setNotificationSoundEnabled(next);
                    }}
                    className="p-1.5 rounded-lg bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-gold-400 transition cursor-pointer"
                    title={soundEnabled ? 'Mute notification chime' : 'Enable notification chime'}
                  >
                    {soundEnabled ? <Volume2 className="w-3.5 h-3.5 text-emerald-400" /> : <VolumeX className="w-3.5 h-3.5 text-slate-500" />}
                  </button>
                  {unreadAlertsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => markAllNotificationsRead(tenant?.id)}
                      className="p-1.5 rounded-lg bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-emerald-400 transition cursor-pointer"
                      title="Mark all as read"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {alerts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => clearAllNotifications(tenant?.id)}
                      className="p-1.5 rounded-lg bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-rose-400 transition cursor-pointer"
                      title="Clear all notifications"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowAlertsDrawer(false)}
                    className="p-1.5 rounded-lg bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-white transition cursor-pointer ml-0.5"
                    title="Close notifications window"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Interactive All / Unread Filter Segmented Control */}
              {alerts.length > 0 && (
                <div className="px-4 py-2 border-b border-midnight-800/80 bg-midnight-950/40 flex items-center justify-between gap-2 shrink-0">
                  <div className="inline-flex p-0.5 rounded-lg bg-midnight-950 border border-midnight-800">
                    <button
                      type="button"
                      onClick={() => setAlertsFilter('all')}
                      className={`px-3 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                        alertsFilter === 'all'
                          ? 'bg-midnight-800 text-white shadow-sm'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      All ({alerts.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAlertsFilter('unread')}
                      className={`px-3 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                        alertsFilter === 'unread'
                          ? 'bg-gold-500 text-midnight-950 font-bold shadow-sm'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Unread ({unreadAlertsCount})
                    </button>
                  </div>
                  <span className="text-[10px] text-slate-500 hidden sm:inline">Click outside to close</span>
                </div>
              )}

              {/* Push Permission Callout */}
              {pushPerm !== 'granted' && pushPerm !== 'unsupported' && (
                <div className="px-4 py-2.5 bg-gold-500/10 border-b border-gold-500/20 flex items-center justify-between gap-2 shrink-0">
                  <span className="text-[11px] text-gold-300 font-medium leading-snug">
                    Enable browser push alerts for notices, events, Bible study &amp; birthdays.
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
                    className="px-3 py-1.5 bg-gold-500 hover:bg-gold-400 text-midnight-950 rounded-lg text-[10px] font-bold uppercase tracking-wide shrink-0 cursor-pointer transition"
                  >
                    Enable
                  </button>
                </div>
              )}

              {/* Notification List */}
              <div className="flex-1 overflow-y-auto divide-y divide-midnight-800/80 custom-scrollbar">
                {visibleAlerts.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <div className="w-11 h-11 rounded-full bg-midnight-950 border border-midnight-800 flex items-center justify-center mx-auto">
                      <Bell className="w-5 h-5 text-slate-500" />
                    </div>
                    <p className="text-xs text-slate-200 font-semibold">
                      {alertsFilter === 'unread' ? 'No unread notifications' : 'No notifications yet'}
                    </p>
                    <p className="text-[11px] text-slate-500 max-w-xs mx-auto leading-relaxed">
                      Church notices, event 24h &amp; start-date reminders, Bible study prompts, and member birthday alerts will appear here.
                    </p>
                  </div>
                ) : (
                  visibleAlerts.map(item => (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (!item.read) {
                          markNotificationRead(tenant?.id, item.id);
                        }
                      }}
                      className={`px-4 py-3.5 transition flex items-start gap-3 ${
                        !item.read
                          ? 'bg-gold-500/[0.06] hover:bg-gold-500/[0.09] cursor-pointer'
                          : 'hover:bg-midnight-950/50'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-lg bg-midnight-950 border border-midnight-800 flex items-center justify-center shrink-0 mt-0.5">
                        {item.category === 'notice' ? (
                          <Megaphone className="w-4 h-4 text-amber-400" />
                        ) : item.category === 'bible' ? (
                          <BookOpen className="w-4 h-4 text-gold-400" />
                        ) : item.category === 'event' ? (
                          <Calendar className="w-4 h-4 text-blue-400" />
                        ) : item.category === 'birthday' ? (
                          <Gift className="w-4 h-4 text-pink-400" />
                        ) : (
                          <Bell className="w-4 h-4 text-emerald-400" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <p className={`text-xs font-bold leading-snug ${!item.read ? 'text-white' : 'text-slate-300'}`}>
                              {item.title}
                            </p>
                            {!item.read && (
                              <span className="w-1.5 h-1.5 rounded-full bg-gold-400 shrink-0" aria-label="Unread" />
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              dismissNotification(tenant?.id, item.id);
                            }}
                            className="p-1 -mt-1 -mr-1 rounded-md text-slate-500 hover:text-rose-400 hover:bg-midnight-800 transition shrink-0 cursor-pointer"
                            title="Dismiss notification"
                            aria-label="Dismiss notification"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <p className="text-[11px] text-slate-300/90 leading-relaxed mt-1 break-words">
                          {item.body}
                        </p>

                        <div className="flex items-center justify-between gap-2 mt-2.5">
                          <span className="text-[10px] text-slate-500 font-mono tabular-nums">
                            {new Date(item.createdAt).toLocaleString()}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            {!item.read && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  markNotificationRead(tenant?.id, item.id);
                                }}
                                className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 hover:text-emerald-300 transition cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                Mark read
                              </button>
                            )}
                            {item.route && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  markNotificationRead(tenant?.id, item.id);
                                  setShowAlertsDrawer(false);
                                  navigate(item.route);
                                }}
                                className="inline-flex items-center gap-0.5 text-[10px] font-bold text-gold-400 hover:text-gold-300 transition cursor-pointer"
                              >
                                Open
                                <ArrowUpRight className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        );
      })()}

      {/* Daily Bible Study Push/In-App Alert Overlay */}
      {showBibleStudyBanner && (
        <div className="fixed bottom-6 left-6 right-6 md:left-auto md:right-8 md:max-w-md bg-midnight-900/95 border border-gold-500/35 rounded-2xl p-5 shadow-[0_20px_50px_rgba(2,6,23,0.85)] z-[280] animate-in slide-in-from-bottom-5 duration-200 backdrop-blur-md">
          <div className="flex gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-gold-500/15 border border-gold-500/30 flex items-center justify-center text-gold-400 shrink-0">
              <Sparkles className="w-5 h-5 text-gold-400" />
            </div>
            <div className="flex-1 text-left">
              <h4 className="text-xs font-bold uppercase text-gold-400 tracking-wider mb-1">
                Daily Bible Encouragement
              </h4>
              <p className="text-xs text-slate-200 font-medium leading-relaxed mb-4">
                Have you found time to commit yourself to learning about the word of God? Take a few minutes to read the Word!
              </p>
              <div className="flex gap-2 justify-end items-center">
                <button
                  onClick={() => {
                    const todayStr = new Date().toISOString().split('T')[0];
                    const tenantPrefix = tenant?.id || 'local';
                    localStorage.setItem(`bible_study_reminded_${tenantPrefix}_${todayStr}`, 'true');
                    setShowBibleStudyBanner(false);
                  }}
                  className="px-3 py-1.5 text-[11px] font-semibold text-slate-400 hover:text-slate-200 transition cursor-pointer"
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
                  className="px-4 py-2 bg-gold-500 hover:bg-gold-400 text-midnight-950 text-[11px] font-bold tracking-wide rounded-lg transition cursor-pointer shadow-sm"
                >
                  Read Now
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* First-Login Secret PIN Replacement Prompt (for Admin/Secretary provisioned accounts) */}
      <FirstLoginPinModal />

      {/* Inline Cloud Sync Session Re-Verification Modal */}
      {showReconnectModal && (
        <div
          className="fixed inset-0 z-[340] bg-midnight-950/80 backdrop-blur-md flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Reconnect Cloud Sync"
        >
          <div className="w-full max-w-md bg-midnight-900 border border-gold-500/30 rounded-2xl shadow-[0_25px_70px_rgba(0,0,0,0.85)] overflow-hidden">
            <div className="px-5 py-4 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-gold-500/15 border border-gold-500/30 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4 text-gold-400" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white truncate">Reconnect Cloud Sync</h3>
                  <p className="text-[11px] text-slate-400 truncate">
                    {tenant?.name} • @{user?.username}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowReconnectModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-midnight-800 transition cursor-pointer"
                aria-label="Close reconnect dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!/^\d{4,12}$/.test(reconnectPin)) {
                  setReconnectError("Enter your secret PIN.");
                  return;
                }
                setReconnectSubmitting(true);
                setReconnectError("");
                try {
                  const res = await reverifyActiveSession(reconnectPin);
                  if (!res.ok) {
                    setReconnectError(res.error || "Could not verify PIN. Please try again.");
                    return;
                  }
                  setReconnectPin("");
                  setShowReconnectModal(false);
                } finally {
                  setReconnectSubmitting(false);
                }
              }}
              className="p-5 space-y-4"
            >
              <p className="text-xs text-slate-300 leading-relaxed">
                Enter your PIN to refresh your cloud session and immediately sync across devices.
                {syncState.pendingCount > 0
                  ? ` Your ${syncState.pendingCount} locally saved change(s) are safely preserved on this device.`
                  : " All local IndexedDB data remains preserved on this device."}
              </p>

              {reconnectError && (
                <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-300 text-xs font-semibold">
                  {reconnectError}
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                  Account Secret PIN
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  minLength={4}
                  maxLength={12}
                  value={reconnectPin}
                  onChange={(e) => setReconnectPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="••••••"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-4 py-2.5 text-center text-base font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowReconnectModal(false);
                    logout();
                  }}
                  className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-rose-400 hover:bg-midnight-950 transition cursor-pointer"
                >
                  Switch Account
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowReconnectModal(false)}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-midnight-950 border border-midnight-800 text-slate-300 hover:text-white transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={reconnectSubmitting || reconnectPin.length < 4}
                    className="px-4 py-2 rounded-lg text-xs font-bold bg-gold-500 hover:bg-gold-400 text-midnight-950 transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                  >
                    {reconnectSubmitting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    {reconnectSubmitting ? "Verifying..." : "Verify & Sync"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 5-Minute Idle / Reopen Auto-Lock PIN Overlay */}
      {isIdleLocked && !isLocalSandbox && (
        <div
          className="fixed inset-0 z-[360] bg-midnight-950/95 backdrop-blur-xl flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace Locked"
        >
          <div className="w-full max-w-md bg-midnight-900 border border-gold-500/35 rounded-2xl shadow-[0_25px_75px_rgba(0,0,0,0.9)] overflow-hidden">
            <div className="px-6 py-5 border-b border-midnight-800 bg-midnight-950/80 flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-gold-500/15 border border-gold-500/30 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5 text-gold-400" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-white truncate">Session Locked</h3>
                <p className="text-[11px] text-slate-400 truncate">
                  {tenant?.name} · @{user?.username}
                </p>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!/^\d{4,12}$/.test(idlePin)) {
                  setIdleError("Enter your secret PIN.");
                  return;
                }
                setIdleUnlocking(true);
                setIdleError("");
                try {
                  const res = await unlockIdleSession(idlePin);
                  if (!res.ok) {
                    setIdleError(res.error || "Incorrect PIN.");
                    return;
                  }
                  setIdlePin("");
                } finally {
                  setIdleUnlocking(false);
                }
              }}
              className="p-6 space-y-4"
            >
              <p className="text-xs text-slate-300 leading-relaxed">
                This workspace auto-locked after 5 minutes of inactivity. Enter your PIN to unlock your session.
              </p>

              {idleError && (
                <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-300 text-xs font-semibold">
                  {idleError}
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                  Secret PIN *
                </label>
                <input
                  required
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  minLength={4}
                  maxLength={12}
                  value={idlePin}
                  onChange={(e) => setIdlePin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="••••••"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-4 py-2.5 text-center text-base font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                />
              </div>

              <button
                type="submit"
                disabled={idleUnlocking || idlePin.length < 4}
                className="w-full px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider bg-gold-500 hover:bg-gold-400 text-midnight-950 transition disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
              >
                {idleUnlocking && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{idleUnlocking ? "Unlocking..." : "Unlock Workspace"}</span>
              </button>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-midnight-800">
                <button
                  type="button"
                  onClick={logout}
                  className="text-[11px] font-semibold text-slate-400 hover:text-white transition cursor-pointer"
                >
                  Switch Account
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const count = await getPendingUnsyncedCount();
                    setUnsyncedWarnCount(count);
                    setShowLogoutMenuModal(true);
                  }}
                  className="text-[11px] font-semibold text-rose-400 hover:text-rose-300 transition cursor-pointer"
                >
                  Log out &amp; remove device data
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Sign Out / Log Out and Remove Data From This Device Dialog */}
      {showLogoutMenuModal && (
        <div
          className="fixed inset-0 z-[370] bg-midnight-950/85 backdrop-blur-md flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Sign Out Options"
        >
          <div className="w-full max-w-md bg-midnight-900 border border-midnight-700 rounded-2xl shadow-[0_25px_75px_rgba(0,0,0,0.9)] overflow-hidden">
            <div className="px-5 py-4 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <LogOut className="w-4 h-4 text-gold-400" />
                <h3 className="text-sm font-bold text-white">Sign Out Options</h3>
              </div>
              <button
                type="button"
                disabled={purgingDevice}
                onClick={() => setShowLogoutMenuModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-midnight-800 transition cursor-pointer"
                aria-label="Close sign out dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {unsyncedWarnCount > 0 ? (
                <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/35 text-amber-200 text-xs flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-amber-300">Unsynced Local Changes ({unsyncedWarnCount})</p>
                    <p className="mt-0.5 leading-relaxed">
                      You have {unsyncedWarnCount} pending change(s) not yet pushed to the server. Removing church data from this device will permanently erase them unless synced first.
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-300 leading-relaxed">
                  Choose <strong className="text-white">Sign Out Only</strong> to keep offline church cache on this browser, or <strong className="text-rose-300">Log out and remove data from this device</strong> to wipe local IndexedDB databases and cached offline credentials for <span className="font-semibold text-white">{tenant?.name}</span>.
                </p>
              )}

              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={purgingDevice}
                  onClick={() => {
                    setShowLogoutMenuModal(false);
                    logout();
                  }}
                  className="w-full py-2.5 px-4 rounded-xl bg-midnight-950 hover:bg-midnight-800 border border-midnight-700 text-slate-200 font-bold text-xs transition cursor-pointer"
                >
                  Sign Out Only (Keep Offline Cache)
                </button>

                <button
                  type="button"
                  disabled={purgingDevice}
                  onClick={async () => {
                    setPurgingDevice(true);
                    try {
                      await purgeDeviceAndLogout();
                      setShowLogoutMenuModal(false);
                    } finally {
                      setPurgingDevice(false);
                    }
                  }}
                  className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2"
                >
                  {purgingDevice && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Log out and remove data from this device</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Terms of Use & Privacy Policy Modal */}
      <LegalDocsModal
        docType={legalDoc}
        onClose={() => setLegalDoc(null)}
        onSwitchDoc={setLegalDoc}
      />
    </div>
  );
}
