import { Link, useLocation } from "react-router-dom";
import { LayoutDashboard, Users, Calendar, Wallet, Settings, BookOpen, Megaphone, X, Cloud, CloudOff, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/db";
import { useAuth } from "@/lib/auth";

const navigation = [
  { name: 'Dashboard', href: '/', icon: LayoutDashboard },
  { name: 'Members', href: '/members', icon: Users },
  { name: 'Events', href: '/events', icon: Calendar },
  { name: 'Accounting', href: '/accounting', icon: Wallet },
  { name: 'Notice Board', href: '/notices', icon: Megaphone },
  { name: 'Bible Study', href: '/bible-study', icon: BookOpen },
  { name: 'Settings', href: '/settings', icon: Settings },
];

export function Sidebar({ isOpen, setIsOpen }: { isOpen: boolean; setIsOpen: (open: boolean) => void }) {
  const location = useLocation();
  const { tenant, syncState, isLocalSandbox, isOfflineSession, needsServerReauth, syncNow } = useAuth();
  const churchSettings = useLiveQuery(() => db.settings_church.toCollection().last(), [tenant?.id]);

  return (
    <>
      {/* Mobile Overlay */}
      {isOpen && (
        <div 
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden" 
          onClick={() => setIsOpen(false)}
        />
      )}
      <aside 
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-64 bg-midnight-900 border-r border-midnight-800 flex flex-col items-stretch transition-transform duration-300 md:relative md:translate-x-0",
          isOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="p-4 md:p-6 border-b border-midnight-800 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3 w-full">
              <img 
                src={churchSettings?.logo || tenant?.logo || "/church-logo.png"} 
                className="w-8 h-8 md:w-10 md:h-10 object-cover rounded-lg shrink-0 border border-gold-500/25 shadow-[0_0_15px_rgba(251,191,36,0.2)]" 
                alt="Church Emblem" 
                referrerPolicy="no-referrer"
              />
              <div className="min-w-0 flex-1">
                <h1 className="text-white font-bold tracking-tight text-xs md:text-sm truncate">
                  {churchSettings?.name || tenant?.name || "Church Master Pro"}
                </h1>
                <p className="text-[9px] md:text-[10px] text-gold-500/80 uppercase tracking-widest font-mono font-semibold truncate">
                  {tenant?.id || "Church Master Pro"}
                </p>
              </div>
            </div>
            <button 
              className="md:hidden p-1 shrink-0 text-slate-400 hover:text-white ml-2" 
              onClick={() => setIsOpen(false)}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <nav className="flex-1 p-3 md:p-4 space-y-1 overflow-y-auto">
          {navigation.map((item) => {
            const isActive = location.pathname === item.href;
            return (
              <Link
                key={item.name}
                to={item.href}
                onClick={() => setIsOpen(false)}
                className={cn(
                  "group flex items-center gap-3 px-3 py-2 text-sm transition-colors cursor-pointer",
                  isActive
                    ? "bg-blue-600/10 text-blue-400 border-l-2 border-blue-500 rounded-r-md font-medium"
                    : "text-slate-400 hover:text-white hover:bg-midnight-800 rounded-md"
                )}
              >
                <item.icon
                  className={cn(
                    "w-4 h-4 shrink-0",
                    isActive ? "text-blue-400" : "text-slate-400 group-hover:text-white"
                  )}
                  aria-hidden="true"
                />
                <span>{item.name}</span>
              </Link>
            );
          })}
        </nav>
        <div className="p-3 md:p-4 border-t border-midnight-800">
          <button
            type="button"
            disabled={isLocalSandbox || syncState.status === 'syncing'}
            onClick={() => {
              if (needsServerReauth) {
                window.dispatchEvent(new CustomEvent('cm-open-reconnect-sync'));
                return;
              }
              void syncNow({ forceFull: true });
            }}
            className={cn(
              "w-full text-left p-2.5 md:p-3 bg-midnight-950 rounded-lg border space-y-1 transition",
              isLocalSandbox
                ? "border-midnight-800 cursor-default"
                : syncState.status === 'error' || needsServerReauth
                  ? "border-rose-500/35 hover:bg-rose-950/20 cursor-pointer"
                  : "border-midnight-800 hover:border-midnight-700 cursor-pointer"
            )}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className={`w-2 h-2 rounded-full ${
                  isLocalSandbox || isOfflineSession || syncState.status === 'offline'
                    ? 'bg-amber-500'
                    : syncState.status === 'error' || needsServerReauth
                      ? 'bg-rose-500'
                      : 'bg-emerald-500'
                }`} />
                <span className="text-[9px] md:text-[10px] uppercase tracking-tighter text-slate-500 font-bold">
                  {isLocalSandbox ? 'Local Sandbox' : 'Cloudflare D1 Sync'}
                </span>
              </div>
              {isLocalSandbox || isOfflineSession || syncState.status === 'offline' ? (
                <CloudOff className="w-3 h-3 text-amber-500" />
              ) : syncState.status === 'error' || needsServerReauth ? (
                <AlertCircle className="w-3 h-3 text-rose-400" />
              ) : (
                <Cloud className="w-3 h-3 text-emerald-400" />
              )}
            </div>
            <p
              className={`text-[10px] md:text-xs truncate ${
                syncState.status === 'error' || needsServerReauth
                  ? 'text-rose-300'
                  : isOfflineSession || syncState.status === 'offline'
                    ? 'text-amber-300'
                    : 'text-slate-400'
              }`}
              title={syncState.errorMessage || undefined}
            >
              {isLocalSandbox
                ? 'Offline Standalone Mode'
                : syncState.status === 'syncing'
                  ? 'Syncing workspace...'
                  : needsServerReauth
                    ? 'Tap to verify PIN & sync'
                    : syncState.status === 'error'
                      ? syncState.errorMessage || 'Sync failed — tap to retry'
                      : syncState.status === 'offline' || isOfflineSession
                        ? syncState.pendingCount > 0
                          ? `Offline (${syncState.pendingCount} queued)`
                          : 'Offline — saved on device'
                        : syncState.pendingCount > 0
                          ? `${syncState.pendingCount} pending change(s)`
                          : syncState.lastSyncedAt
                            ? 'Workspace Synchronized'
                            : 'Multi-Tenant Connected'}
            </p>
          </button>
        </div>
      </aside>
    </>
  );
}
