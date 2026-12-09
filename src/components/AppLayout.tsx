import { useState, useEffect, useRef } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { WorkspaceAuthGate } from "./WorkspaceAuthGate";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/db";
import { useAuth } from "@/lib/auth";
import {
  Lock, Delete, Download, Menu, Moon, Sun, Sparkles,
  Search, Users, Calendar, Coins, X, Cloud, CloudOff,
  RefreshCw, LogOut, AlertCircle
} from "lucide-react";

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
    verifyActivePin,
    logout
  } = useAuth();

  const [showBibleStudyBanner, setShowBibleStudyBanner] = useState(false);
  const settingsPersonal = useLiveQuery(() => db.settings_personal.toCollection().last(), [tenant?.id]);
  const settingsChurch = useLiveQuery(() => db.settings_church.toCollection().last(), [tenant?.id]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('cm_theme') as 'dark' | 'light') || 'dark';
  });

  // Global search states & db metrics queries
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearchResults, setShowSearchResults] = useState(false);
  const searchDropdownRef = useRef<HTMLDivElement>(null);

  const membersList = useLiveQuery(() => db.members.toArray(), [tenant?.id]) || [];
  const eventsList = useLiveQuery(() => db.events.toArray(), [tenant?.id]) || [];
  const transactionsList = useLiveQuery(() => db.transactions.toArray(), [tenant?.id]) || [];

  // Reset and collapse search dropdown on click-away mousedown
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(event.target as Node)) {
        setShowSearchResults(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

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
      Notification.requestPermission();
    }

    const tenantPrefix = tenant?.id || 'local';

    const checkNotifications = async () => {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;

      const now = new Date();
      const allEvents = await db.events.toArray();
      const upcomingEvents = allEvents.filter(e => {
        if (!e.reminderSet || !e.date) return false;
        const eventDate = new Date(`${e.date}T${e.time || '00:00'}`);
        const diffMs = eventDate.getTime() - now.getTime();
        const diffHours = diffMs / (1000 * 60 * 60);

        const is24h = diffHours > 23 && diffHours <= 24;
        const is1h = diffHours > 0 && diffHours <= 1;

        if (is24h) {
          const key = `reminded_24h_${tenantPrefix}_${e.id}`;
          if (!localStorage.getItem(key)) {
            localStorage.setItem(key, 'true');
            return true;
          }
        }

        if (is1h) {
          const key = `reminded_1h_${tenantPrefix}_${e.id}`;
          if (!localStorage.getItem(key)) {
            localStorage.setItem(key, 'true');
            return true;
          }
        }
        return false;
      });

      upcomingEvents.forEach(e => {
        new Notification('Upcoming Event Reminder', {
          body: `${e.name} is starting ${e.time ? 'at ' + e.time : 'soon'}!`,
          icon: '/pwa-192x192.png'
        });
      });

      const allMembers = await db.members.toArray();
      const currentMonth = now.getMonth() + 1;
      const currentDay = now.getDate();
      const currentYear = now.getFullYear();

      allMembers.forEach(m => {
        if (m.dob) {
          const dobParts = m.dob.split('-');
          if (dobParts.length === 3) {
            const bMonth = parseInt(dobParts[1], 10);
            const bDay = parseInt(dobParts[2], 10);

            if (bMonth === currentMonth && bDay === currentDay) {
              const bdayKey = `birthday_reminded_${tenantPrefix}_${m.id}_${currentYear}`;
              if (!localStorage.getItem(bdayKey)) {
                localStorage.setItem(bdayKey, 'true');
                new Notification('Birthday Alert! 🎉', {
                  body: `Today is ${m.fullName}'s birthday! Wish them well!`,
                  icon: '/pwa-192x192.png'
                });
              }
            }
          }
        }
      });
    };

    const interval = setInterval(checkNotifications, 1000 * 60);
    const initialTimer = setTimeout(checkNotifications, 5000);

    return () => {
      clearInterval(interval);
      clearTimeout(initialTimer);
    };
  }, [tenant?.id]);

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

  // Security Locker States (backed by workspace account PIN verification)
  const hasWorkspacePinLock = !isLocalSandbox;
  const [isLocked, setIsLocked] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");
  const [isVerifyingPin, setIsVerifyingPin] = useState(false);
  const lastActivityRef = useRef(Date.now());

  // Idle timer (2 minutes)
  useEffect(() => {
    const handleActivity = () => {
      lastActivityRef.current = Date.now();
    };

    window.addEventListener("mousemove", handleActivity);
    window.addEventListener("keydown", handleActivity);
    window.addEventListener("mousedown", handleActivity);
    window.addEventListener("scroll", handleActivity);
    window.addEventListener("touchstart", handleActivity);

    const interval = setInterval(() => {
      if (!isLocked && hasWorkspacePinLock) {
        const inactiveMs = Date.now() - lastActivityRef.current;
        if (inactiveMs >= 120000) {
          setIsLocked(true);
        }
      }
    }, 1000);

    return () => {
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("keydown", handleActivity);
      window.removeEventListener("mousedown", handleActivity);
      window.removeEventListener("scroll", handleActivity);
      window.removeEventListener("touchstart", handleActivity);
      clearInterval(interval);
    };
  }, [isLocked, hasWorkspacePinLock]);

  // Lock on visibility hidden / window blur
  useEffect(() => {
    if (!hasWorkspacePinLock) return;
    const handleVisibilityChange = () => {
      if (document.hidden) {
        setIsLocked(true);
      }
    };
    const handleBlur = () => {
      setIsLocked(true);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleBlur);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleBlur);
    };
  }, [hasWorkspacePinLock]);

  const handleKeyPress = async (num: string) => {
    if (isVerifyingPin) return;
    setPinError("");
    if (pinInput.length < 4) {
      const newPin = pinInput + num;
      setPinInput(newPin);

      if (newPin.length === 4) {
        setIsVerifyingPin(true);
        try {
          const valid = await verifyActivePin(newPin);
          if (valid) {
            setIsLocked(false);
            setPinInput("");
            lastActivityRef.current = Date.now();
          } else {
            setPinError("Invalid security PIN. Access denied.");
            setPinInput("");
          }
        } catch {
          setPinError("Unable to verify PIN right now.");
          setPinInput("");
        } finally {
          setIsVerifyingPin(false);
        }
      }
    }
  };

  const handleBackspace = () => {
    if (isVerifyingPin) return;
    setPinInput(prev => prev.slice(0, -1));
  };

  useEffect(() => {
    if (!isLocked) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key >= "0" && e.key <= "9") {
        void handleKeyPress(e.key);
      } else if (e.key === "Backspace") {
        handleBackspace();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isLocked, pinInput, isVerifyingPin]);

  // Daily Bible study reminder check loop
  useEffect(() => {
    const checkBibleStudyReminder = () => {
      const todayStr = new Date().toISOString().split('T')[0];
      const bibleReminderKey = `bible_study_reminded_${todayStr}`;

      if (!localStorage.getItem(bibleReminderKey)) {
        setShowBibleStudyBanner(true);

        if ('Notification' in window && Notification.permission === 'granted') {
          try {
            const notify = new Notification('Bible Study Reminder 📖', {
              body: 'Have you found time to commit yourself to learning about the word of God? Take a few minutes to read the Word!!',
              icon: '/pwa-192x192.png',
              tag: 'daily-bible-reminder'
            });

            notify.onclick = () => {
              window.focus();
              navigate('/bible-study');
              setShowBibleStudyBanner(false);
              localStorage.setItem(bibleReminderKey, 'true');
              notify.close();
            };
          } catch (err) {
            console.error("HTML5 Notification error:", err);
          }
        }
      }
    };

    const startTimer = setTimeout(checkBibleStudyReminder, 4000);
    const checkInterval = setInterval(checkBibleStudyReminder, 1000 * 60 * 5);

    return () => {
      clearTimeout(startTimer);
      clearInterval(checkInterval);
    };
  }, [navigate]);

  if (isLocked) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-midnight-950 to-zinc-950 flex flex-col justify-center items-center p-4">
        <div className="bg-midnight-900/40 border border-midnight-800 p-8 rounded-2xl max-w-sm w-full shadow-[0_0_50px_rgba(0,0,0,0.6)] backdrop-blur-md text-center">

          <div className="relative inline-flex items-center justify-center w-16 h-16 rounded-full bg-zinc-950 border border-gold-500/25 mb-5 overflow-hidden text-gold-500">
            <img
              src={settingsChurch?.logo || "/church-logo.png"}
              className="absolute inset-0 w-full h-full object-cover opacity-60"
              alt="Lock Screen Logo"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
            <div className="absolute inset-0 bg-midnight-950/40 flex items-center justify-center">
              <Lock className="w-5 h-5 text-gold-400 animate-pulse" />
            </div>
          </div>

          <h1 className="text-xl font-bold font-display text-slate-100 uppercase tracking-widest leading-none truncate">
            {settingsChurch?.name || tenant?.name || "Church Master Pro"}
          </h1>
          <p className="text-[10px] text-gold-400 font-bold uppercase tracking-widest mt-1.5 font-mono">
            {user?.fullName} • {permissions.roleLabel}
          </p>
          <p className="text-xs text-slate-400 mt-4">
            Workspace terminal locked. Enter your 4-digit account PIN to resume.
          </p>

          {/* Dots Indicator */}
          <div className="flex justify-center gap-4 my-8">
            {[0, 1, 2, 3].map((index) => (
              <div
                key={index}
                className={`w-4 h-4 rounded-full border border-midnight-700 transition-all duration-150 ${
                  pinInput.length > index
                    ? "bg-gold-500 scale-110 shadow-[0_0_10px_rgba(251,191,36,0.35)]"
                    : "bg-midnight-950"
                }`}
              />
            ))}
          </div>

          {pinError ? (
            <p className="text-xs font-bold text-rose-500 mb-6 bg-rose-950/20 py-2 border border-rose-950 rounded-lg animate-shake">{pinError}</p>
          ) : (
            <p className="text-xs text-slate-500 mb-6 font-mono">
              {isVerifyingPin ? "Verifying PIN..." : "Select digits to unlock console"}
            </p>
          )}

          {/* Numerical Pad */}
          <div className="grid grid-cols-3 gap-3.5 max-w-[220px] mx-auto mb-4">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((num) => (
              <button
                key={num}
                disabled={isVerifyingPin}
                onClick={() => void handleKeyPress(num)}
                className="w-12 h-12 rounded-full bg-midnight-950 hover:bg-midnight-800 border border-midnight-800 hover:border-gold-500/20 text-slate-100 font-bold hover:text-gold-400 transition flex items-center justify-center text-lg active:scale-95 disabled:opacity-50"
              >
                {num}
              </button>
            ))}

            <button
              onClick={() => { setPinInput(""); setPinError(""); }}
              className="w-12 h-12 rounded-full text-[10px] font-bold text-rose-400 hover:text-rose-300 transition flex items-center justify-center active:scale-95 uppercase tracking-wider"
            >
              Clear
            </button>

            <button
              disabled={isVerifyingPin}
              onClick={() => void handleKeyPress("0")}
              className="w-12 h-12 rounded-full bg-midnight-950 hover:bg-midnight-800 border border-midnight-800 hover:border-gold-500/20 text-slate-100 font-bold hover:text-gold-400 transition flex items-center justify-center text-lg active:scale-95 disabled:opacity-50"
            >
              0
            </button>

            <button
              onClick={handleBackspace}
              className="w-12 h-12 rounded-full text-zinc-400 hover:text-white transition flex items-center justify-center active:scale-95"
              title="Backspace"
            >
              <Delete className="w-5 h-5 shrink-0" />
            </button>
          </div>

          <button
            onClick={logout}
            className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-400 hover:text-gold-400 transition"
          >
            <LogOut className="w-3.5 h-3.5" />
            Switch User / Sign Out
          </button>
        </div>

        <p className="text-[10px] text-zinc-600 mt-8">Designed by Comfort Designs • Version 2026.1</p>
      </div>
    );
  }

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
            {settingsChurch?.logo ? (
              <img
                src={settingsChurch.logo}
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

            {/* Manual Workspace Lock */}
            {hasWorkspacePinLock && (
              <button
                onClick={() => setIsLocked(true)}
                className="p-1.5 md:px-2.5 md:py-1.5 bg-midnight-950 text-slate-400 hover:text-gold-400 hover:bg-midnight-900 rounded border border-midnight-800 flex items-center gap-1.5 transition text-[10px] md:text-xs font-semibold"
                title="Lock Workspace Terminal"
              >
                <Lock className="w-3.5 h-3.5 text-gold-500" />
                <span className="hidden xl:inline">Lock</span>
              </button>
            )}

            <div className="text-right hidden sm:block">
              <p className="text-[9px] text-slate-500 uppercase font-bold tracking-wider">{permissions.roleLabel}</p>
              <p className="text-xs md:text-sm font-medium text-gold-500 truncate max-w-[110px] md:max-w-[170px]">
                {user?.fullName || settingsPersonal?.name || "Member"}
              </p>
            </div>
            <div className="w-8 h-8 md:w-9 md:h-9 rounded-full border-2 border-midnight-800 overflow-hidden bg-midnight-800 flex items-center justify-center shrink-0">
              {settingsPersonal?.profileImage ? (
                <img src={settingsPersonal.profileImage} alt="" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full bg-gradient-to-br from-midnight-700 to-midnight-900 flex items-center justify-center text-[10px] md:text-xs font-bold text-white uppercase">
                  {(user?.fullName || settingsPersonal?.name || "A").charAt(0)}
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
                    localStorage.setItem(`bible_study_reminded_${todayStr}`, 'true');
                    setShowBibleStudyBanner(false);
                  }}
                  className="px-3 py-1.5 text-[10px] uppercase font-black text-slate-500 hover:text-slate-300 transition cursor-pointer font-mono"
                >
                  Dismiss
                </button>
                <button
                  onClick={() => {
                    const todayStr = new Date().toISOString().split('T')[0];
                    localStorage.setItem(`bible_study_reminded_${todayStr}`, 'true');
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
