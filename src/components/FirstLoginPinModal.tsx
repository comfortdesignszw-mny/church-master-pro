import React, { useState } from 'react';
import { useAuth } from '@/lib/auth';
import { KeyRound, ShieldAlert, CheckCircle2, AlertTriangle, Lock } from 'lucide-react';

export function FirstLoginPinModal() {
  const { user, tenant, isLocalSandbox, needsServerReauth, changeMyPin, firstTimePinReset } = useAuth();
  const [currentPin, setCurrentPin] = useState('');
  const [requireCurrentPin, setRequireCurrentPin] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  if (!user || !tenant || isLocalSandbox || (!user.mustChangePin && !user.requiresPinUpgrade)) {
    return null;
  }

  const isLegacyUpgrade = Boolean(user.requiresPinUpgrade || (user.pinLength != null && user.pinLength < 6));
  const showCurrentPinField = requireCurrentPin || needsServerReauth;

  const handleSaveSecretPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (showCurrentPinField && !/^\d{4,12}$/.test(currentPin)) {
      setErrorMsg('Please enter your current PIN.');
      return;
    }
    if (!/^\d{6,12}$/.test(newPin)) {
      setErrorMsg('New PIN must be 6 to 12 numeric digits.');
      return;
    }
    if (newPin !== confirmPin) {
      setErrorMsg('PIN confirmation does not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = showCurrentPinField
        ? await firstTimePinReset({
            tenantId: tenant.id,
            username: user.username,
            currentPin,
            newPin
          })
        : await changeMyPin({ action: 'change', currentPin: currentPin || undefined, newPin });

      if (!res.ok) {
        if ('needsReauth' in res && res.needsReauth) {
          setRequireCurrentPin(true);
        }
        setErrorMsg(res.error || 'Could not update your PIN.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeepAdminPin = async () => {
    if (isLegacyUpgrade) return;
    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await changeMyPin({ action: 'keep' });
      if (!res.ok) {
        if (res.needsReauth) {
          setRequireCurrentPin(true);
        }
        setErrorMsg(res.error || 'Could not confirm keeping the current PIN.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-login-pin-title"
      className="fixed inset-0 z-[350] bg-midnight-950/85 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200"
    >
      <div className="w-full max-w-md bg-midnight-900 border border-gold-500/35 rounded-2xl shadow-[0_25px_75px_rgba(0,0,0,0.85)] overflow-hidden">
        <div className="px-6 py-5 border-b border-midnight-800 bg-midnight-950/70 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-gold-500/15 border border-gold-500/30 flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5 text-gold-400" />
          </div>
          <div>
            <h3 id="first-login-pin-title" className="text-sm md:text-base font-bold text-white">
              {isLegacyUpgrade ? 'Upgrade Your PIN to 6+ Digits' : 'Set Your Personal Secret PIN'}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {isLegacyUpgrade ? 'Mandatory PIN security upgrade' : 'First sign-in security check'} ·{' '}
              <span className="text-gold-400 font-semibold">@{user.username}</span>
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveSecretPin} className="p-6 space-y-4">
          <p className="text-xs text-slate-300 leading-relaxed">
            {isLegacyUpgrade
              ? 'Security policy now requires at least 6 numeric digits. Please choose a new 6 to 12 digit personal PIN to continue.'
              : 'Your account was provisioned with an initial PIN. Create your own private 6 to 12 digit PIN saved directly to the church server, or confirm keeping the initial PIN.'}
          </p>

          {errorMsg && (
            <div className="bg-rose-950/50 border border-rose-500/30 text-rose-300 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {showCurrentPinField && (
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Current / Initial PIN *
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type="password"
                  inputMode="numeric"
                  minLength={4}
                  maxLength={12}
                  value={currentPin}
                  onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="••••••"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg pl-8 pr-3 py-2.5 text-sm text-center font-black tracking-[0.35em] text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                New Secret 6+ Digit PIN *
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-gold-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type="password"
                  inputMode="numeric"
                  minLength={6}
                  maxLength={12}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="••••••"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg pl-8 pr-3 py-2.5 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Confirm New PIN *
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-gold-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type="password"
                  inputMode="numeric"
                  minLength={6}
                  maxLength={12}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="••••••"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg pl-8 pr-3 py-2.5 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-gradient-to-r from-gold-500 to-gold-600 hover:from-gold-400 hover:to-gold-500 disabled:opacity-50 text-midnight-950 font-black py-2.5 rounded-xl text-xs uppercase tracking-wider transition shadow-lg flex items-center justify-center gap-2 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{submitting ? 'Saving PIN to Server...' : 'Save My 6+ Digit PIN'}</span>
          </button>

          {!showCurrentPinField && !isLegacyUpgrade && (
            <div className="pt-3 border-t border-midnight-800 space-y-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={handleKeepAdminPin}
                className="w-full py-2 px-3 rounded-xl bg-midnight-950 hover:bg-midnight-800 border border-midnight-700 text-slate-300 hover:text-amber-300 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                Keep Admin-Provided PIN (Less Safe)
              </button>
              <p className="text-[10px] text-amber-400/80 flex items-start gap-1.5 leading-snug">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  If kept, your login PIN remains the admin-provided 6+ digit PIN. You can update it anytime in Settings.
                </span>
              </p>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
