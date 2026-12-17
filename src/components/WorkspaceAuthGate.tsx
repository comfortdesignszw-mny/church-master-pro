import React, { useState, useEffect } from 'react';
import { useAuth } from '@/lib/auth';
import { checkLegacyLocalDataExists } from '@/db';
import {
  Building2,
  KeyRound,
  UserPlus,
  LogIn,
  ShieldCheck,
  Wifi,
  WifiOff,
  Database,
  ArrowRight,
  Sparkles,
  CheckCircle2,
  AlertCircle
} from 'lucide-react';
import { LegalDocsModal, type LegalDocType } from './LegalDocsModal';

export function WorkspaceAuthGate() {
  const {
    knownWorkspaces,
    expiredSessionMeta,
    createWorkspace,
    loginToWorkspace,
    firstTimePinReset,
    enterLocalSandbox
  } = useAuth();

  const [mode, setMode] = useState<'login' | 'create'>('login');
  const [showFirstTimeReset, setShowFirstTimeReset] = useState(false);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [hasLegacyData, setHasLegacyData] = useState(false);

  const lastKnown = knownWorkspaces[0];

  // Login form state (Church Name is optional — system auto-detects workspace by Username + PIN)
  const [loginChurchName, setLoginChurchName] = useState(() => lastKnown?.churchName || '');
  const [selectedKnownTenantId, setSelectedKnownTenantId] = useState(() => lastKnown?.tenantId || '');
  const [loginUsername, setLoginUsername] = useState(() => lastKnown?.lastUsername || '');
  const [loginPin, setLoginPin] = useState('');
  const [newResetPin, setNewResetPin] = useState('');
  const [confirmResetPin, setConfirmResetPin] = useState('');
  const [needsChurchDisambiguation, setNeedsChurchDisambiguation] = useState(false);

  // Create workspace form state
  const [churchName, setChurchName] = useState('');
  const [branch, setBranch] = useState('');
  const [district, setDistrict] = useState('');
  const [province, setProvince] = useState('');
  const [venue, setVenue] = useState('');
  const [customTenantId, setCustomTenantId] = useState('');
  const [adminFullName, setAdminFullName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPin, setAdminPin] = useState('');
  const [adminConfirmPin, setAdminConfirmPin] = useState('');
  const [migrateLegacy, setMigrateLegacy] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [legalDoc, setLegalDoc] = useState<LegalDocType | null>(null);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    checkLegacyLocalDataExists().then(setHasLegacyData).catch(() => {});
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (showFirstTimeReset) {
      if (!/^\d{6,12}$/.test(newResetPin)) {
        setErrorMsg('New personal PIN must be 6 to 12 numeric digits.');
        return;
      }
      if (newResetPin !== confirmResetPin) {
        setErrorMsg('New PIN confirmation does not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = showFirstTimeReset
        ? await firstTimePinReset({
            tenantId: selectedKnownTenantId || undefined,
            churchName: loginChurchName.trim() || undefined,
            username: loginUsername,
            currentPin: loginPin,
            newPin: newResetPin
          })
        : await loginToWorkspace({
            tenantId: selectedKnownTenantId || undefined,
            churchName: loginChurchName.trim() || undefined,
            username: loginUsername,
            pin: loginPin
          });

      if (!res.ok) {
        setNeedsChurchDisambiguation(Boolean(res.requiresChurchName));
        setErrorMsg(res.error || (showFirstTimeReset ? 'PIN reset failed.' : 'Sign-in failed.'));
      } else {
        setNeedsChurchDisambiguation(false);
        setShowFirstTimeReset(false);
        setNewResetPin('');
        setConfirmResetPin('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!/^\d{6,12}$/.test(adminPin)) {
      setErrorMsg('Administrator PIN must be 6 to 12 numeric digits.');
      return;
    }
    if (adminPin !== adminConfirmPin) {
      setErrorMsg('PIN confirmation does not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await createWorkspace({
        churchName,
        branch,
        district,
        province,
        venue,
        fullName: adminFullName,
        username: adminUsername,
        pin: adminPin,
        customTenantId: customTenantId.trim() || undefined,
        migrateLegacyData: hasLegacyData && migrateLegacy
      });
      if (!res.ok) {
        setErrorMsg(res.error || 'Failed to create church workspace.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-midnight-950 via-midnight-900 to-zinc-950 flex flex-col justify-center items-center p-4 md:p-8 text-slate-200">
      <div className="w-full max-w-xl bg-midnight-900/90 border border-midnight-800 rounded-2xl shadow-[0_25px_70px_rgba(0,0,0,0.75)] overflow-hidden backdrop-blur-md">
        {/* Header Branding */}
        <div className="px-6 pt-7 pb-5 border-b border-midnight-800 bg-midnight-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <img
              src="/church-logo.png"
              alt="Church Master Pro"
              className="w-12 h-12 rounded-xl object-cover border border-gold-500/30 shadow-[0_0_20px_rgba(251,191,36,0.2)]"
            />
            <div>
              <h1 className="text-lg md:text-xl font-display font-black text-white uppercase tracking-wider">
                Church Master Pro
              </h1>
              <p className="text-[11px] text-gold-400 font-semibold uppercase tracking-widest flex items-center gap-1.5">
                <Database className="w-3 h-3" />
                <span>Multi-Tenant Cloudflare D1 Workspace</span>
              </p>
            </div>
          </div>

          <div
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border self-start sm:self-center ${
              isOnline
                ? 'bg-emerald-950/40 border-emerald-500/25 text-emerald-400'
                : 'bg-amber-950/40 border-amber-500/25 text-amber-400'
            }`}
          >
            {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            <span>{isOnline ? 'Cloud Connected' : 'Offline Ready'}</span>
          </div>
        </div>

        {/* Mode Switch Tabs */}
        <div className="grid grid-cols-2 border-b border-midnight-800 bg-midnight-950/30 p-1.5 gap-1.5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setErrorMsg('');
            }}
            className={`py-2.5 px-3 rounded-lg text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition cursor-pointer ${
              mode === 'login'
                ? 'bg-gold-500 text-midnight-950 shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-midnight-800/60'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign In to Workspace</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('create');
              setErrorMsg('');
            }}
            className={`py-2.5 px-3 rounded-lg text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition cursor-pointer ${
              mode === 'create'
                ? 'bg-gold-500 text-midnight-950 shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-midnight-800/60'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Create Church Workspace</span>
          </button>
        </div>

        <div className="p-6 md:p-7 space-y-5">
          {expiredSessionMeta?.reason && !errorMsg && (
            <div className="bg-amber-950/40 border border-amber-500/30 text-amber-200 px-4 py-3 rounded-xl text-xs font-semibold flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{expiredSessionMeta.reason}</span>
            </div>
          )}

          {errorMsg && (
            <div className="bg-rose-950/40 border border-rose-500/30 text-rose-300 px-4 py-3 rounded-xl text-xs font-semibold flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLogin} className="space-y-4">
              {knownWorkspaces.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Recent Church Workspaces on This Device
                    </label>
                    {(loginChurchName || selectedKnownTenantId || loginUsername) && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedKnownTenantId('');
                          setLoginChurchName('');
                          setLoginUsername('');
                          setLoginPin('');
                          setNeedsChurchDisambiguation(false);
                          setErrorMsg('');
                        }}
                        className="text-[10px] font-semibold text-gold-400 hover:text-gold-300 underline cursor-pointer"
                      >
                        Switch Account / Clear
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {knownWorkspaces.map((w) => (
                      <button
                        key={w.tenantId}
                        type="button"
                        onClick={() => {
                          setSelectedKnownTenantId(w.tenantId);
                          setLoginChurchName(w.churchName);
                          setLoginUsername(w.lastUsername);
                          setLoginPin('');
                          setNeedsChurchDisambiguation(false);
                          setErrorMsg('');
                        }}
                        className={`px-3 py-1.5 rounded-lg border text-left transition cursor-pointer ${
                          selectedKnownTenantId === w.tenantId
                            ? 'bg-gold-500/15 border-gold-500/40 text-gold-300'
                            : 'bg-midnight-950 border-midnight-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <div className="text-[11px] font-bold leading-tight">{w.churchName}</div>
                        <div className="text-[9px] font-mono text-slate-500 mt-0.5">
                          @{w.lastUsername}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Church Name {needsChurchDisambiguation ? '*' : '(Optional — Auto-Detected)'}
                  </label>
                  {loginChurchName && (
                    <button
                      type="button"
                      onClick={() => {
                        setLoginChurchName('');
                        setSelectedKnownTenantId('');
                      }}
                      className="text-[10px] text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    required={needsChurchDisambiguation}
                    type="text"
                    value={loginChurchName}
                    onChange={(e) => {
                      setLoginChurchName(e.target.value);
                      setSelectedKnownTenantId('');
                    }}
                    placeholder="Leave blank to auto-detect, or enter Church Name"
                    className={`w-full bg-midnight-950 border rounded-lg pl-9 pr-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500 ${
                      needsChurchDisambiguation ? 'border-amber-500/60 ring-1 ring-amber-500/40' : 'border-midnight-700'
                    }`}
                  />
                </div>
                <p className="text-[10px] text-slate-500 mt-1">
                  Enter your Username &amp; PIN below to connect straight to your church, or type your Church Name for quick lookup.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                    Username *
                  </label>
                  <input
                    required
                    type="text"
                    autoComplete="username"
                    value={loginUsername}
                    onChange={(e) => {
                      const nextVal = e.target.value.toLowerCase();
                      setLoginUsername(nextVal);
                      // Clear pinned workspace ID if switching to another user on the same device
                      if (lastKnown && nextVal.trim() !== lastKnown.lastUsername) {
                        setSelectedKnownTenantId('');
                      }
                    }}
                    placeholder="e.g. elder.mbeki"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                    {showFirstTimeReset ? 'Initial / Current PIN *' : 'Secret PIN (6+ Digits) *'}
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-gold-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      required
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{4,12}"
                      minLength={4}
                      maxLength={12}
                      value={loginPin}
                      onChange={(e) => setLoginPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                      placeholder="••••••"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg pl-9 pr-3 py-2.5 text-sm font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                </div>
              </div>

              {showFirstTimeReset && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 border-t border-midnight-800/70">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                      New Secret PIN (6+ Digits) *
                    </label>
                    <input
                      required
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{6,12}"
                      minLength={6}
                      maxLength={12}
                      value={newResetPin}
                      onChange={(e) => setNewResetPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                      placeholder="••••••"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2.5 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                      Confirm New PIN *
                    </label>
                    <input
                      required
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]{6,12}"
                      minLength={6}
                      maxLength={12}
                      value={confirmResetPin}
                      onChange={(e) => setConfirmResetPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                      placeholder="••••••"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2.5 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setShowFirstTimeReset((prev) => !prev);
                    setErrorMsg('');
                    setNewResetPin('');
                    setConfirmResetPin('');
                  }}
                  className="text-gold-400 hover:text-gold-300 font-semibold hover:underline cursor-pointer"
                >
                  {showFirstTimeReset
                    ? 'Back to standard sign-in'
                    : 'First-time user? Set or reset your PIN'}
                </button>
              </div>

              <button
                type="submit"
                disabled={submitting || (showFirstTimeReset && !isOnline)}
                className="w-full bg-gradient-to-r from-gold-500 to-gold-600 hover:from-gold-400 hover:to-gold-500 disabled:opacity-50 text-midnight-950 font-black py-3 rounded-xl text-xs uppercase tracking-wider transition shadow-lg flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>
                  {submitting
                    ? showFirstTimeReset
                      ? 'Saving New PIN & Signing In...'
                      : 'Authenticating & Syncing...'
                    : showFirstTimeReset
                    ? 'Update PIN & Access Workspace'
                    : 'Access Church Workspace'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          ) : (
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="bg-gold-500/5 border border-gold-500/20 rounded-xl p-3 text-[11px] text-slate-300 flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-gold-400 shrink-0 mt-0.5" />
                <span>
                  Create an isolated cloud workspace for your church. You will become the initial{' '}
                  <strong className="text-gold-400">Church Admin</strong> and can create accounts for your Secretary,
                  Finance Secretary, Treasurer, and Members.
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Church Organization Name *
                  </label>
                  <input
                    required
                    type="text"
                    value={churchName}
                    onChange={(e) => setChurchName(e.target.value)}
                    placeholder="e.g. Apostolic Faith Church - Harare Central"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Branch
                  </label>
                  <input
                    type="text"
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                    placeholder="e.g. Main Assembly"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    District / Province
                  </label>
                  <input
                    type="text"
                    value={district}
                    onChange={(e) => setDistrict(e.target.value)}
                    placeholder="e.g. District 12 • South"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Province / Region
                  </label>
                  <input
                    type="text"
                    value={province}
                    onChange={(e) => setProvince(e.target.value)}
                    placeholder="e.g. Harare Metro"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Custom Workspace ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={customTenantId}
                    onChange={(e) => setCustomTenantId(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
                    placeholder="Auto-generated if blank"
                    maxLength={24}
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs font-mono uppercase text-gold-300 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Church Venue / Address
                  </label>
                  <input
                    type="text"
                    value={venue}
                    onChange={(e) => setVenue(e.target.value)}
                    placeholder="e.g. Stand 1120 Masowe Road"
                    className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                </div>
              </div>

              <div className="border-t border-midnight-800 pt-4 space-y-3">
                <p className="text-[11px] font-black uppercase tracking-wider text-gold-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>First Admin Account Credentials</span>
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Admin Full Name *
                    </label>
                    <input
                      required
                      type="text"
                      value={adminFullName}
                      onChange={(e) => setAdminFullName(e.target.value)}
                      placeholder="e.g. Elder Samuel K. Mbeki"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Admin Username *
                    </label>
                    <input
                      required
                      type="text"
                      value={adminUsername}
                      onChange={(e) => setAdminUsername(e.target.value.toLowerCase())}
                      placeholder="e.g. elder.mbeki"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      6+ Digit PIN *
                    </label>
                    <input
                      required
                      type="password"
                      inputMode="numeric"
                      minLength={6}
                      maxLength={12}
                      value={adminPin}
                      onChange={(e) => setAdminPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                      placeholder="••••••"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Confirm 6+ Digit PIN *
                    </label>
                    <input
                      required
                      type="password"
                      inputMode="numeric"
                      minLength={6}
                      maxLength={12}
                      value={adminConfirmPin}
                      onChange={(e) => setAdminConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                      placeholder="••••••"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                </div>
              </div>

              {hasLegacyData && (
                <label className="flex items-start gap-2.5 bg-emerald-950/25 border border-emerald-500/25 rounded-xl p-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={migrateLegacy}
                    onChange={(e) => setMigrateLegacy(e.target.checked)}
                    className="mt-0.5 accent-emerald-500"
                  />
                  <div className="text-[11px] text-emerald-300">
                    <span className="font-bold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Import Existing Local Data to This Workspace
                    </span>
                    <span className="text-slate-400 block mt-0.5">
                      Existing members, events, and accounting entries on this device will be migrated and synced to Cloudflare D1.
                    </span>
                  </div>
                </label>
              )}

              <button
                type="submit"
                disabled={submitting || !isOnline}
                className="w-full bg-gradient-to-r from-gold-500 to-gold-600 hover:from-gold-400 hover:to-gold-500 disabled:opacity-50 text-midnight-950 font-black py-3 rounded-xl text-xs uppercase tracking-wider transition shadow-lg flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{submitting ? 'Provisioning Cloud Workspace...' : 'Create Church Workspace'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}

          {/* Offline Sandbox Fallback */}
          <div className="pt-4 border-t border-midnight-800 flex flex-col sm:flex-row items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500">
              Need quick offline access without cloud sync?
            </span>
            <button
              type="button"
              onClick={enterLocalSandbox}
              className="text-[11px] font-bold text-slate-400 hover:text-gold-400 underline underline-offset-4 transition cursor-pointer"
            >
              Open Local Offline Sandbox →
            </button>
          </div>
          {/* Legal Links inside card footer */}
          <div className="pt-3 border-t border-midnight-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>By continuing, you agree to our church governance terms.</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setLegalDoc('terms')}
                className="text-gold-400 hover:text-gold-300 hover:underline font-semibold transition cursor-pointer"
              >
                Terms of Use
              </button>
              <span className="text-slate-600">•</span>
              <button
                type="button"
                onClick={() => setLegalDoc('privacy')}
                className="text-gold-400 hover:text-gold-300 hover:underline font-semibold transition cursor-pointer"
              >
                Privacy Policy
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-col items-center gap-2 text-center">
        <p className="text-[10px] text-slate-500">
          Church Master Pro • Multi-Tenant Cloud &amp; Offline PWA Architecture
        </p>
        <div className="flex items-center gap-3 text-[11px]">
          <button
            type="button"
            onClick={() => setLegalDoc('terms')}
            className="text-slate-400 hover:text-gold-400 hover:underline transition cursor-pointer"
          >
            Terms of Use
          </button>
          <span className="text-slate-700">|</span>
          <button
            type="button"
            onClick={() => setLegalDoc('privacy')}
            className="text-slate-400 hover:text-gold-400 hover:underline transition cursor-pointer"
          >
            Privacy Policy
          </button>
        </div>
      </div>

      <LegalDocsModal
        docType={legalDoc}
        onClose={() => setLegalDoc(null)}
        onSwitchDoc={setLegalDoc}
      />
    </div>
  );
}
