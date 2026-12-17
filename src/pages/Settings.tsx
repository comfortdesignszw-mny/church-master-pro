import React, { useState, useEffect, useRef } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useNavigate } from "react-router-dom";
import { db, setApplyingRemoteSync } from "@/db";
import { useAuth } from "@/lib/auth";
import { UserManagementPanel } from "@/components/UserManagementPanel";
import {
  Database, ShieldAlert, Key, Download,
  Upload, AlertTriangle, ShieldCheck, Lock, RefreshCw
} from "lucide-react";

export function Settings() {
  const navigate = useNavigate();
  const {
    user,
    tenant,
    permissions,
    isLocalSandbox,
    getAuthToken,
    getPendingUnsyncedCount,
    changeMyPin,
    purgeDeviceAndLogout,
    updateActiveUserProfile,
    updateActiveTenantProfile,
    syncNow
  } = useAuth();

  const churchSettings = useLiveQuery(() => db.settings_church.toCollection().last(), [tenant?.id]);
  const personalSettings = useLiveQuery(
    async () => {
      if (!user?.id) return undefined;
      return db.settings_personal.where('userId').equals(user.id).last();
    },
    [tenant?.id, user?.id]
  );

  const [churchForm, setChurchForm] = useState({
    name: tenant?.name || "",
    branch: tenant?.branch || "",
    district: tenant?.district || "",
    province: tenant?.province || "",
    phone: tenant?.phone || "",
    address: tenant?.address || "",
    email: tenant?.email || "",
    venue: tenant?.venue || "",
    logo: tenant?.logo || ""
  });

  const [personalForm, setPersonalForm] = useState({
    name: user?.fullName || "",
    phone: user?.phone || "",
    email: user?.email || "",
    position: user?.position || permissions.roleLabel,
    profileImage: user?.profileImage || ""
  });

  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [uploadingType, setUploadingType] = useState<'church' | 'personal' | null>(null);

  // Track latest applied server/DB timestamps so 15s background sync does not overwrite local edits
  const lastChurchStampRef = useRef<string>("");
  const lastPersonalStampRef = useRef<string>("");

  // Data Actions
  const [showWipeModal, setShowWipeModal] = useState(false);
  const [wipePin, setWipePin] = useState("");
  const [isWiping, setIsWiping] = useState(false);
  const [showPurgeModal, setShowPurgeModal] = useState(false);
  const [purgeUnsyncedCount, setPurgeUnsyncedCount] = useState(0);
  const [isPurging, setIsPurging] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [restoreSuccess, setRestoreSuccess] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Self-service PIN Change
  const [currentPinInput, setCurrentPinInput] = useState("");
  const [newPinInput, setNewPinInput] = useState("");
  const [confirmNewPinInput, setConfirmNewPinInput] = useState("");
  const [changingPin, setChangingPin] = useState(false);

  useEffect(() => {
    const stamp = churchSettings
      ? `db:${churchSettings.id}:${churchSettings.updatedAt || ''}:${(churchSettings.logo || '').length}`
      : tenant
        ? `tenant:${tenant.id}:${tenant.updatedAt || ''}:${(tenant.logo || '').length}`
        : '';
    if (!stamp || stamp === lastChurchStampRef.current) return;
    lastChurchStampRef.current = stamp;

    if (churchSettings) {
      setChurchForm({
        name: churchSettings.name || tenant?.name || "",
        branch: churchSettings.branch || tenant?.branch || "",
        district: churchSettings.district || tenant?.district || "",
        province: churchSettings.province || tenant?.province || "",
        phone: churchSettings.phone || tenant?.phone || "",
        address: churchSettings.address || tenant?.address || "",
        email: churchSettings.email || tenant?.email || "",
        venue: churchSettings.venue || tenant?.venue || "",
        logo: churchSettings.logo || tenant?.logo || ""
      });
    } else if (tenant) {
      setChurchForm({
        name: tenant.name || "",
        branch: tenant.branch || "",
        district: tenant.district || "",
        province: tenant.province || "",
        phone: tenant.phone || "",
        address: tenant.address || "",
        email: tenant.email || "",
        venue: tenant.venue || "",
        logo: tenant.logo || ""
      });
    }
  }, [churchSettings, tenant]);

  useEffect(() => {
    const stamp = personalSettings
      ? `db:${personalSettings.id}:${personalSettings.updatedAt || ''}:${(personalSettings.profileImage || '').length}`
      : user
        ? `user:${user.id}:${(user.profileImage || '').length}:${user.fullName}`
        : '';
    if (!stamp || stamp === lastPersonalStampRef.current) return;
    lastPersonalStampRef.current = stamp;

    if (personalSettings) {
      setPersonalForm({
        name: personalSettings.name || user?.fullName || "",
        phone: personalSettings.phone || user?.phone || "",
        email: personalSettings.email || user?.email || "",
        position: personalSettings.position || user?.position || permissions.roleLabel,
        profileImage: personalSettings.profileImage || user?.profileImage || ""
      });
    } else if (user) {
      setPersonalForm({
        name: user.fullName || "",
        phone: user.phone || "",
        email: user.email || "",
        position: user.position || permissions.roleLabel,
        profileImage: user.profileImage || ""
      });
    }
  }, [personalSettings, user, permissions.roleLabel]);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setStatusMessage({ type, text });
    setTimeout(() => setStatusMessage(null), 5000);
  };

  const resizeAndCompressImage = (file: File, maxDim = 240, maxBytes = 45000): Promise<string> => {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          let width = img.naturalWidth || img.width;
          let height = img.naturalHeight || img.height;
          if (width > height) {
            if (width > maxDim) {
              height = Math.max(1, Math.round((height * maxDim) / width));
              width = maxDim;
            }
          } else {
            if (height > maxDim) {
              width = Math.max(1, Math.round((width * maxDim) / height));
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            URL.revokeObjectURL(objectUrl);
            reject(new Error('Canvas context unavailable'));
            return;
          }

          // Preserve transparency when possible, or fill subtle dark slate background for JPEG fallback
          const isPngOrWebp = file.type === 'image/png' || file.type === 'image/webp' || file.type === 'image/svg+xml';
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);

          let quality = 0.85;
          let mimeType = isPngOrWebp ? 'image/webp' : 'image/jpeg';
          let dataUrl = canvas.toDataURL(mimeType, quality);

          // Fallback to JPEG if WebP encoding isn't supported
          if (mimeType === 'image/webp' && !dataUrl.startsWith('data:image/webp')) {
            mimeType = 'image/jpeg';
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            dataUrl = canvas.toDataURL(mimeType, quality);
          }

          // Iteratively lower quality or scale down if still larger than maxBytes target
          while (dataUrl.length > maxBytes && quality > 0.35) {
            quality -= 0.12;
            dataUrl = canvas.toDataURL(mimeType, quality);
          }

          if (dataUrl.length > maxBytes) {
            const scale = 0.7;
            canvas.width = Math.max(64, Math.round(width * scale));
            canvas.height = Math.max(64, Math.round(height * scale));
            const scaledCtx = canvas.getContext('2d');
            if (scaledCtx) {
              if (mimeType === 'image/jpeg') {
                scaledCtx.fillStyle = '#0f172a';
                scaledCtx.fillRect(0, 0, canvas.width, canvas.height);
              }
              scaledCtx.drawImage(img, 0, 0, canvas.width, canvas.height);
              dataUrl = canvas.toDataURL(mimeType, 0.72);
            }
          }

          URL.revokeObjectURL(objectUrl);
          resolve(dataUrl);
        } catch (err) {
          URL.revokeObjectURL(objectUrl);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Unsupported or corrupted image file'));
      };
      img.src = objectUrl;
    });
  };

  const persistPersonalRecord = async (nextData: typeof personalForm) => {
    const targetSyncId = personalSettings?.syncId || `personal-${user?.id || 'local'}`;
    const recordPayload = {
      ...nextData,
      userId: user?.id || 'local-admin',
      syncId: targetSyncId,
      updatedAt: new Date().toISOString()
    };
    if (personalSettings?.id) {
      await db.settings_personal.update(personalSettings.id, recordPayload);
    } else {
      await db.settings_personal.put(recordPayload);
    }
    updateActiveUserProfile({
      fullName: nextData.name || user?.fullName,
      profileImage: nextData.profileImage,
      phone: nextData.phone,
      email: nextData.email,
      position: nextData.position
    });
    if (!isLocalSandbox) {
      await syncNow();
    }
  };

  const persistChurchRecord = async (nextData: typeof churchForm) => {
    const existingChurch = churchSettings || (await db.settings_church.toCollection().last());
    const targetSyncId = existingChurch?.syncId || 'primary-church-profile';
    const recordPayload = {
      ...nextData,
      syncId: targetSyncId,
      updatedAt: new Date().toISOString()
    };
    if (existingChurch?.id) {
      await db.settings_church.update(existingChurch.id, recordPayload);
    } else {
      await db.settings_church.put(recordPayload);
    }
    updateActiveTenantProfile({
      name: nextData.name,
      branch: nextData.branch,
      district: nextData.district,
      province: nextData.province,
      phone: nextData.phone,
      address: nextData.address,
      email: nextData.email,
      venue: nextData.venue,
      logo: nextData.logo
    });
    if (!isLocalSandbox) {
      await syncNow();
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>, type: 'church' | 'personal') => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file) return;

    setUploadingType(type);
    try {
      const compressedBase64 = await resizeAndCompressImage(file, type === 'church' ? 256 : 220, 45000);
      if (type === 'church') {
        const updatedChurch = { ...churchForm, logo: compressedBase64 };
        setChurchForm(updatedChurch);
        await persistChurchRecord(updatedChurch);
        showNotice('success', 'Church emblem compressed & synced across the workspace!');
      } else {
        const updatedPersonal = { ...personalForm, profileImage: compressedBase64 };
        setPersonalForm(updatedPersonal);
        await persistPersonalRecord(updatedPersonal);
        showNotice('success', 'Profile image compressed, saved & synced to cloud workspace!');
      }
    } catch (err) {
      console.error(err);
      showNotice('error', 'Failed to upload or compress image. Please try another JPG, PNG, or WebP file.');
    } finally {
      setUploadingType(null);
    }
  };

  const handleSaveChurch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canManageChurchProfile) return;
    try {
      await persistChurchRecord(churchForm);
      showNotice('success', 'Church profile settings saved & synced to Cloudflare D1.');
    } catch (error) {
      console.error(error);
      showNotice('error', 'Failed to save church settings.');
    }
  };

  const handleSavePersonal = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await persistPersonalRecord(personalForm);
      showNotice('success', 'Personal document signature saved & synced across your church workspace.');
    } catch (error) {
      console.error(error);
      showNotice('error', 'Failed to save personal settings.');
    }
  };

  // --- Backup Handler ---
  const handleExportBackup = async () => {
    try {
      const backupData = {
        tenantId: tenant?.id || 'LOCAL-SANDBOX',
        members: await db.members.toArray(),
        events: await db.events.toArray(),
        transactions: await db.transactions.toArray(),
        settings_church: await db.settings_church.toArray(),
        settings_personal: await db.settings_personal.toArray(),
        bible_interactions: await db.bible_interactions.toArray(),
        study_notes: await db.study_notes.toArray(),
        study_topics: await db.study_topics.toArray(),
        reading_progress: await db.reading_progress.toArray(),
        church_notices: await db.church_notices.toArray(),
        notice_replies: await db.notice_replies.toArray(),
        exportTimestamp: new Date().toISOString(),
        version: "2026.2"
      };

      const fileString = JSON.stringify(backupData, null, 2);
      const blob = new Blob([fileString], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      const fileDate = new Date().toISOString().split('T')[0];
      link.href = url;
      link.download = `ChurchMasterPro_${tenant?.id || 'Local'}_Backup_${fileDate}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      showNotice('error', 'An error occurred while compiling backup file.');
    }
  };

  // --- Restore Handler ---
  const handleRestoreBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!permissions.canRestoreBackup) return;
    setRestoreError("");
    setRestoreSuccess("");
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const textStr = event.target?.result as string;
        const backupObj = JSON.parse(textStr);

        if (!backupObj || (!backupObj.members && !backupObj.transactions && !backupObj.events)) {
          setRestoreError("Invalid Church Master Pro database backup schema. Restore bypassed.");
          return;
        }

        const confirmRestore = window.confirm(
          "⚠️ WARNING: Restoring this file will REWRITE and REPLACE all existing records, settings, and histories in this workspace. Do you wish to continue?"
        );
        if (!confirmRestore) return;

        await db.transaction(
          "rw",
          [
            db.members,
            db.events,
            db.transactions,
            db.settings_church,
            db.settings_personal,
            db.bible_interactions,
            db.study_notes,
            db.study_topics,
            db.reading_progress,
            db.church_notices,
            db.notice_replies
          ],
          async () => {
            await db.members.clear();
            await db.events.clear();
            await db.transactions.clear();
            await db.settings_church.clear();
            await db.settings_personal.clear();
            await db.bible_interactions.clear();
            await db.study_notes.clear();
            await db.study_topics.clear();
            await db.reading_progress.clear();
            await db.church_notices.clear();
            await db.notice_replies.clear();

            if (Array.isArray(backupObj.members)) await db.members.bulkPut(backupObj.members);
            if (Array.isArray(backupObj.events)) await db.events.bulkPut(backupObj.events);
            if (Array.isArray(backupObj.transactions)) await db.transactions.bulkPut(backupObj.transactions);
            if (Array.isArray(backupObj.settings_church)) await db.settings_church.bulkPut(backupObj.settings_church);
            if (Array.isArray(backupObj.settings_personal)) await db.settings_personal.bulkPut(backupObj.settings_personal);
            if (Array.isArray(backupObj.bible_interactions)) await db.bible_interactions.bulkPut(backupObj.bible_interactions);
            if (Array.isArray(backupObj.study_notes)) await db.study_notes.bulkPut(backupObj.study_notes);
            if (Array.isArray(backupObj.study_topics)) await db.study_topics.bulkPut(backupObj.study_topics);
            if (Array.isArray(backupObj.reading_progress)) await db.reading_progress.bulkPut(backupObj.reading_progress);
            if (Array.isArray(backupObj.church_notices)) await db.church_notices.bulkPut(backupObj.church_notices);
            if (Array.isArray(backupObj.notice_replies)) await db.notice_replies.bulkPut(backupObj.notice_replies);
          }
        );

        setRestoreSuccess("All church data profiles and transactions have been successfully restored and queued for sync.");
        await syncNow();
        setTimeout(() => {
          navigate("/");
        }, 1200);
      } catch (err) {
        console.error(err);
        setRestoreError("Unable to parse the backup file. Ensure the JSON conforms to standard schemas formats.");
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // --- Wipe Database Handler ---
  const handleExecuteWipe = async () => {
    if (!permissions.canWipeDatabase || isWiping) return;
    if (!isLocalSandbox && !/^\d{4,12}$/.test(wipePin.trim())) {
      showNotice('error', 'Enter your Admin secret PIN to confirm workspace wipe.');
      return;
    }
    setIsWiping(true);
    try {
      if (!isLocalSandbox) {
        const token = getAuthToken();
        if (!navigator.onLine) {
          showNotice('error', 'An online Admin session is required to wipe a cloud workspace.');
          setIsWiping(false);
          return;
        }
        const res = await fetch('/api/tenant/wipe', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ pin: wipePin.trim() })
        });
        if (!res.ok) {
          const raw = await res.text().catch(() => '');
          let errMsg = '';
          try {
            errMsg = (JSON.parse(raw) as { error?: string })?.error || '';
          } catch {
            errMsg = '';
          }
          showNotice('error', errMsg || `Failed to wipe cloud database (HTTP ${res.status}).`);
          setIsWiping(false);
          return;
        }
      }

      setApplyingRemoteSync(true);
      try {
        await db.transaction(
          "rw",
          [
            db.members,
            db.events,
            db.transactions,
            db.settings_church,
            db.settings_personal,
            db.bible_interactions,
            db.study_notes,
            db.study_topics,
            db.reading_progress,
            db.church_notices,
            db.notice_replies,
            db.sync_outbox,
            db.sync_meta
          ],
          async () => {
            await db.members.clear();
            await db.events.clear();
            await db.transactions.clear();
            await db.settings_church.clear();
            await db.settings_personal.clear();
            await db.bible_interactions.clear();
            await db.study_notes.clear();
            await db.study_topics.clear();
            await db.reading_progress.clear();
            await db.church_notices.clear();
            await db.notice_replies.clear();
            await db.sync_outbox.clear();
            await db.sync_meta.clear();
          }
        );
      } finally {
        setApplyingRemoteSync(false);
      }

      setWipePin("");
      setShowWipeModal(false);
      showNotice('success', 'Workspace wipe completed across local storage and Cloudflare D1.');
      setTimeout(() => {
        navigate("/");
      }, 800);
    } catch (err) {
      console.error(err);
      showNotice('error', 'Wipe execution failed.');
    } finally {
      setIsWiping(false);
    }
  };

  return (
    <div className="space-y-4 md:space-y-8 pb-16">
      {showWipeModal && permissions.canWipeDatabase && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
          <div className="bg-zinc-950 border-2 border-rose-600 rounded-2xl max-w-md w-full p-6 md:p-8 shadow-[0_0_50px_rgba(225,29,72,0.25)] text-center animate-in scale-in duration-200">
            <div className="w-12 h-12 md:w-16 md:h-16 bg-rose-950/40 border border-rose-600 text-rose-500 rounded-full flex items-center justify-center mx-auto mb-4 md:mb-6">
              <AlertTriangle className="w-6 h-6 md:w-8 md:h-8 animate-pulse" />
            </div>

            <h3 className="text-lg md:text-xl font-bold font-display text-rose-500 uppercase tracking-widest leading-tight">CRITICAL DATABASE SWEEP</h3>

            <p className="text-xs md:text-sm text-slate-100 font-semibold mt-4 leading-relaxed bg-rose-950/20 p-3 md:p-4 border border-rose-900/40 rounded-xl">
              "Are you sure you want to wipe all Church Data, History and Transactions for {tenant?.name}? This action is not reversible."
            </p>

            <p className="text-[10px] md:text-xs text-slate-400 mt-4 leading-relaxed">
              This clears all members, events, ledger records, and study notes inside workspace <span className="font-mono text-rose-300">{tenant?.id}</span> while preserving user login accounts.
            </p>

            {!isLocalSandbox && (
              <div className="mt-4 text-left">
                <label className="block text-[10px] font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Confirm Admin PIN to Authorize Wipe *
                </label>
                <input
                  required
                  type="password"
                  inputMode="numeric"
                  minLength={4}
                  maxLength={12}
                  value={wipePin}
                  onChange={(e) => setWipePin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                  placeholder="Enter Admin PIN"
                  className="w-full bg-midnight-950 border border-rose-500/40 rounded-lg px-3 py-2 text-center text-sm font-black tracking-[0.3em] text-rose-300 focus:outline-none focus:ring-1 focus:ring-rose-500"
                />
              </div>
            )}

            <div className="flex flex-col gap-2.5 md:gap-3 mt-6">
              <button
                onClick={handleExecuteWipe}
                disabled={isWiping || (!isLocalSandbox && wipePin.length < 4)}
                className="w-full bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold py-2.5 md:py-3 px-4 rounded-lg text-xs md:text-sm tracking-wide transition uppercase shadow-[0_0_15px_rgba(225,29,72,0.3)] flex items-center justify-center gap-2"
              >
                {isWiping && <RefreshCw className="w-4 h-4 animate-spin" />}
                {isWiping ? "Wiping Workspace..." : "Wipe Church Data"}
              </button>
              <button
                onClick={() => {
                  setWipePin("");
                  setShowWipeModal(false);
                }}
                disabled={isWiping}
                className="w-full bg-midnight-900 hover:bg-midnight-800 text-slate-300 font-medium py-2.5 md:py-3 px-4 rounded-lg text-xs md:text-sm border border-midnight-800 transition uppercase"
              >
                Cancel Process
              </button>
            </div>
          </div>
        </div>
      )}

      {showPurgeModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
          <div className="bg-zinc-950 border border-rose-500/40 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-white">Log out and remove data from this device</h3>
            {purgeUnsyncedCount > 0 ? (
              <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/30 text-xs text-amber-200 leading-relaxed">
                Warning: You have <strong>{purgeUnsyncedCount}</strong> unsynced local change(s) queued for Cloudflare D1. Removing data from this device will erase those unsynced changes locally.
              </div>
            ) : (
              <p className="text-xs text-slate-300 leading-relaxed">
                This will sign you out, delete the local IndexedDB database for <strong className="text-white">{tenant?.name}</strong>, remove offline PIN verifier entries, and clear related cached keys from this browser. Cloud records remain safe on the server.
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isPurging}
                onClick={() => setShowPurgeModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-midnight-900 border border-midnight-800 text-slate-300 hover:text-white transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isPurging}
                onClick={async () => {
                  setIsPurging(true);
                  try {
                    await purgeDeviceAndLogout();
                    setShowPurgeModal(false);
                  } finally {
                    setIsPurging(false);
                  }
                }}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white transition cursor-pointer flex items-center gap-1.5"
              >
                {isPurging && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm &amp; Remove Data</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div>
        <h2 className="text-xl md:text-2xl font-display font-bold text-slate-100">Settings</h2>
        <p className="mt-1 text-xs md:text-sm text-slate-400">
          Manage church workspace identity, RBAC team accounts, cloud sync, and backups.
        </p>
      </div>

      {statusMessage && (
        <div className={`p-3.5 rounded-xl border text-xs font-bold ${
          statusMessage.type === 'success'
            ? 'bg-emerald-950/30 border-emerald-500/25 text-emerald-400'
            : 'bg-rose-950/30 border-rose-500/25 text-rose-400'
        }`}>
          {statusMessage.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 md:gap-8">

        {/* Settings Forms */}
        <div className="lg:col-span-2 space-y-6 md:space-y-8">

          {/* Multi-Tenant Workspace & RBAC User Accounts Management */}
          <UserManagementPanel />

          {/* Church Settings Panel */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex items-center justify-between gap-2">
              <h3 className="text-base md:text-lg font-medium text-slate-200">Church Profile</h3>
              <div className="flex items-center gap-2">
                {!permissions.canManageChurchProfile && (
                  <span className="text-[9px] md:text-[10px] bg-slate-800 border border-slate-700 text-slate-400 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1">
                    <Lock className="w-2.5 h-2.5" /> READ-ONLY
                  </span>
                )}
                <span className="text-[9px] md:text-[10px] bg-gold-950 border border-gold-500/20 text-gold-400 px-2.5 py-0.5 rounded-full font-bold">IDENTITY</span>
              </div>
            </div>
            <form onSubmit={handleSaveChurch} className="px-4 md:px-6 py-4 md:py-6 space-y-4 md:space-y-6">

              <div className="flex items-center gap-4 md:gap-6 flex-wrap">
                <div className="shrink-0">
                  {churchForm.logo ? (
                    <img className="h-16 w-16 md:h-20 md:w-20 object-cover rounded-md border border-midnight-700" src={churchForm.logo} alt="Church logo" />
                  ) : (
                    <div className="h-16 w-16 md:h-20 md:w-20 rounded-md bg-midnight-950 flex items-center justify-center border border-midnight-700">
                      <span className="text-slate-500 text-[10px] md:text-xs text-center px-1 md:px-2">No Logo</span>
                    </div>
                  )}
                </div>
                {permissions.canManageChurchProfile && (
                  <div>
                    <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wider mb-1.5 md:mb-2">Church Brand Emblem Logo</label>
                    <label className="flex items-center px-3 py-2 bg-midnight-950 border border-midnight-700 rounded cursor-pointer hover:bg-midnight-800 transition">
                      <span className="text-xs md:text-sm text-slate-300">
                        {uploadingType === 'church' ? 'Compressing & Syncing...' : 'Choose Emblem File'}
                      </span>
                      <input type="file" accept="image/*" className="sr-only" onChange={(e) => void handleImageUpload(e, 'church')} />
                    </label>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Church Name</label>
                  <input disabled={!permissions.canManageChurchProfile} required type="text" value={churchForm.name} onChange={e => setChurchForm({ ...churchForm, name: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm disabled:opacity-60" />
                </div>
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Branch</label>
                  <input disabled={!permissions.canManageChurchProfile} required type="text" value={churchForm.branch} onChange={e => setChurchForm({ ...churchForm, branch: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm disabled:opacity-60" />
                </div>
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">District</label>
                  <input disabled={!permissions.canManageChurchProfile} required type="text" value={churchForm.district} onChange={e => setChurchForm({ ...churchForm, district: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm disabled:opacity-60" />
                </div>
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Province Zone</label>
                  <input disabled={!permissions.canManageChurchProfile} required type="text" value={churchForm.province} onChange={e => setChurchForm({ ...churchForm, province: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm disabled:opacity-60" />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Venue Address</label>
                  <input disabled={!permissions.canManageChurchProfile} required type="text" value={churchForm.venue} onChange={e => setChurchForm({ ...churchForm, venue: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm disabled:opacity-60" placeholder="e.g. Stand 1120 Masowe Road, Chitungwiza" />
                </div>
              </div>
              {permissions.canManageChurchProfile ? (
                <div className="flex justify-end pt-4 border-t border-midnight-800">
                  <button type="submit" className="bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold px-4 py-2 md:px-5 md:py-2.5 rounded-md transition duration-150 text-xs md:text-sm">
                    Save Church Settings
                  </button>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500 pt-2 border-t border-midnight-800">
                  Only Church Admin or Secretary accounts can update organization profile settings.
                </p>
              )}
            </form>
          </div>

          {/* Personal Settings Panel */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex items-center justify-between">
              <h3 className="text-base md:text-lg font-medium text-slate-200">Personal Document Signature</h3>
              <span className="text-[9px] md:text-[10px] bg-slate-800 text-slate-300 px-2.5 py-0.5 rounded-full font-bold uppercase">
                {permissions.roleLabel}
              </span>
            </div>
            <form onSubmit={handleSavePersonal} className="px-4 md:px-6 py-4 md:py-6 space-y-4 md:space-y-6">

              <div className="flex items-center gap-4 md:gap-6 flex-wrap">
                <div className="shrink-0">
                  {personalForm.profileImage ? (
                    <img className="h-14 w-14 md:h-16 md:w-16 object-cover rounded-full border border-midnight-700" src={personalForm.profileImage} alt="Profile" />
                  ) : (
                    <div className="h-14 w-14 md:h-16 md:w-16 rounded-full bg-midnight-950 flex items-center justify-center border border-midnight-700 shadow-sm">
                      <span className="text-slate-500 text-[10px] md:text-xs">No img</span>
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wider mb-1.5 md:mb-2">Profile Image</label>
                  <label className="flex items-center px-3 py-2 bg-midnight-950 border border-midnight-700 rounded cursor-pointer hover:bg-midnight-800 transition">
                    <span className="text-xs md:text-sm text-slate-300">
                      {uploadingType === 'personal' ? 'Compressing & Syncing...' : 'Choose Profile File'}
                    </span>
                    <input type="file" accept="image/*" className="sr-only" onChange={(e) => void handleImageUpload(e, 'personal')} />
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Your Name</label>
                  <input required type="text" value={personalForm.name} onChange={e => setPersonalForm({ ...personalForm, name: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" />
                </div>
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Position / Role</label>
                  <input required type="text" value={personalForm.position} onChange={e => setPersonalForm({ ...personalForm, position: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="e.g. Treasurer, Secretary" />
                </div>
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Phone Number</label>
                  <input type="text" value={personalForm.phone} onChange={e => setPersonalForm({ ...personalForm, phone: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="e.g. +263 77..." />
                </div>
                <div>
                  <label className="block text-[10px] md:text-sm font-medium text-slate-300 mb-1.5 md:mb-2">Email Address</label>
                  <input type="email" value={personalForm.email} onChange={e => setPersonalForm({ ...personalForm, email: e.target.value })} className="w-full bg-midnight-950 border border-midnight-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500 text-xs md:text-sm" placeholder="e.g. leader@church.org" />
                </div>
              </div>
              <div className="flex justify-end pt-4 border-t border-midnight-800">
                <button type="submit" className="bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold px-4 py-2 md:px-5 md:py-2.5 rounded-md transition duration-150 text-xs md:text-sm">
                  Save Personal Settings
                </button>
              </div>
            </form>
          </div>

          {/* Workspace Access & PIN Lock Summary */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Key className="w-4 h-4 md:w-5 md:h-5 text-gold-500" />
                <h3 className="text-base md:text-lg font-medium text-slate-200">Workspace Session & PIN Security</h3>
              </div>
              <span className="text-[9px] md:text-[10px] px-2 md:px-2.5 py-0.5 rounded-full font-black bg-emerald-950 border border-emerald-500/20 text-emerald-400">
                {isLocalSandbox ? "LOCAL SANDBOX" : "ACCOUNT PIN ACTIVE"}
              </span>
            </div>
            <div className="p-4 md:p-6 space-y-4">
              <div className="bg-midnight-950 border border-midnight-800/40 p-4 rounded-xl flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                <div className="space-y-1.5 text-xs">
                  <p className="font-bold text-slate-200">
                    Signed in as {user?.fullName} (@{user?.username}) • {permissions.roleLabel}
                  </p>
                  <p className="text-slate-400 leading-relaxed">
                    {isLocalSandbox
                      ? "You are currently in Local Offline Sandbox mode. Create or sign into a Church Workspace to enable multi-user RBAC accounts and Cloudflare D1 cloud sync."
                      : "Your signed-in session stays active continuously across visits with a 30-day rolling session cookie until you choose to sign out. Church Admins can reset PINs or adjust roles in the User Accounts panel above."}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-2">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canWriteMembers ? 'bg-emerald-950/50 border-emerald-500/20 text-emerald-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      Members Register: {permissions.canWriteMembers ? 'Full CRUD' : 'Read-Only'}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canWriteMemberAnalysis ? 'bg-emerald-950/50 border-emerald-500/20 text-emerald-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      Contribution Analysis: {permissions.canWriteMemberAnalysis ? 'Full Access' : 'Read-Only'}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canWriteEvents ? 'bg-emerald-950/50 border-emerald-500/20 text-emerald-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      Events &amp; Targets: {permissions.canWriteEvents ? 'Full CRUD' : 'Read-Only'}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canWriteAccounting ? 'bg-emerald-950/50 border-emerald-500/20 text-emerald-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      Accounting: {permissions.canWriteAccounting ? 'Full Access' : 'Read-Only'}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canWriteNotices ? 'bg-emerald-950/50 border-emerald-500/20 text-emerald-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      Notice Board: {permissions.canWriteNotices ? 'Post & Manage' : 'Read, Like & Reply'}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canWriteBibleStudy ? 'bg-emerald-950/50 border-emerald-500/20 text-emerald-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      Bible Study: {permissions.canWriteBibleStudy ? 'Full CRUD' : 'Read-Only'}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${permissions.canManageUsers ? 'bg-gold-500/15 border-gold-500/30 text-gold-400' : 'bg-midnight-900 border-midnight-800 text-slate-500'}`}>
                      User Accounts: {permissions.canManageUsers ? (user?.role === 'admin' ? 'Full Admin' : 'Assign Non-Admin') : 'Restricted'}
                    </span>
                  </div>
                </div>
              </div>

              {!isLocalSandbox && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!/^\d{4,12}$/.test(currentPinInput)) {
                      showNotice('error', 'Please enter your current secret PIN.');
                      return;
                    }
                    if (!/^\d{6,12}$/.test(newPinInput)) {
                      showNotice('error', 'New PIN must be 6 to 12 numeric digits.');
                      return;
                    }
                    if (newPinInput !== confirmNewPinInput) {
                      showNotice('error', 'New PIN confirmation does not match.');
                      return;
                    }
                    setChangingPin(true);
                    try {
                      const res = await changeMyPin({
                        action: 'change',
                        currentPin: currentPinInput,
                        newPin: newPinInput
                      });
                      if (!res.ok) {
                        showNotice('error', res.error || 'Failed to change PIN.');
                        return;
                      }
                      setCurrentPinInput('');
                      setNewPinInput('');
                      setConfirmNewPinInput('');
                      showNotice('success', 'Your personal 6+ digit PIN has been updated securely!');
                    } finally {
                      setChangingPin(false);
                    }
                  }}
                  className="bg-midnight-950 border border-midnight-800 rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">Change My Secret PIN (6+ Digits)</h4>
                    <span className="text-[10px] text-slate-500">Synced with cloud account</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Current PIN *</label>
                      <input
                        required
                        type="password"
                        inputMode="numeric"
                        minLength={4}
                        maxLength={12}
                        value={currentPinInput}
                        onChange={(e) => setCurrentPinInput(e.target.value.replace(/\D/g, '').slice(0, 12))}
                        placeholder="••••••"
                        className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-xs text-center font-black tracking-[0.3em] text-slate-200 focus:outline-none focus:ring-1 focus:ring-gold-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">New 6+ Digit PIN *</label>
                      <input
                        required
                        type="password"
                        inputMode="numeric"
                        minLength={6}
                        maxLength={12}
                        value={newPinInput}
                        onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 12))}
                        placeholder="••••••"
                        className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-xs text-center font-black tracking-[0.3em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Confirm New PIN *</label>
                      <input
                        required
                        type="password"
                        inputMode="numeric"
                        minLength={6}
                        maxLength={12}
                        value={confirmNewPinInput}
                        onChange={(e) => setConfirmNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 12))}
                        placeholder="••••••"
                        className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-xs text-center font-black tracking-[0.3em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={changingPin}
                      className="px-4 py-2 bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold text-xs rounded-lg transition disabled:opacity-50 cursor-pointer"
                    >
                      {changingPin ? 'Updating...' : 'Update My PIN'}
                    </button>
                  </div>
                </form>
              )}

              <div className="bg-midnight-950 border border-rose-500/20 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs">
                  <p className="font-bold text-slate-200">Device Offline Cache &amp; Security</p>
                  <p className="text-[11px] text-slate-400">
                    Sign out and wipe this church&apos;s IndexedDB store, cached offline accounts, and browser storage from this device.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const count = await getPendingUnsyncedCount();
                    setPurgeUnsyncedCount(count);
                    setShowPurgeModal(true);
                  }}
                  className="px-3.5 py-2 rounded-lg bg-rose-950/50 hover:bg-rose-900/70 border border-rose-500/35 text-rose-300 font-bold text-xs transition cursor-pointer shrink-0"
                >
                  Log out and remove data from this device
                </button>
              </div>
            </div>
          </div>

          {/* Database Backup & Restore */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
            <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 md:w-5 md:h-5 text-emerald-500" />
                <h3 className="text-base md:text-lg font-medium text-slate-200">Data Backup & Recovery</h3>
              </div>
              <span className="text-[9px] md:text-[10px] bg-emerald-950 text-emerald-400 px-2 md:px-2.5 py-0.5 rounded-full font-bold">JSON ARCHIVE</span>
            </div>
            <div className="p-4 md:p-6 space-y-4 md:space-y-6">
              <p className="text-[10px] md:text-xs text-slate-400 leading-relaxed">
                Export and download your workspace tables (members, events, transactions, bible study topics & notes) to an offline JSON file, or restore a backup as an Admin.
              </p>

              {restoreSuccess && (
                <div className="bg-emerald-950/30 border border-emerald-500/20 text-emerald-400 p-3 md:p-4 rounded-lg text-[10px] md:text-xs leading-relaxed font-bold">
                  {restoreSuccess}
                </div>
              )}
              {restoreError && (
                <div className="bg-rose-950/30 border border-rose-500/25 text-rose-400 p-3 md:p-4 rounded-lg text-[10px] md:text-xs leading-relaxed font-bold">
                  {restoreError}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                <div className="p-3 md:p-4 bg-midnight-950 border border-midnight-800/45 rounded-xl text-center space-y-3 md:space-y-4">
                  <Download className="w-6 h-6 md:w-8 md:h-8 text-blue-500 mx-auto" />
                  <div>
                    <h4 className="text-xs md:text-sm font-bold text-slate-200">Extract Database</h4>
                    <p className="text-[9px] md:text-[10px] text-slate-500 mt-1">Generate dynamic offline JSON records.</p>
                  </div>
                  <button
                    onClick={handleExportBackup}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 md:py-2 bg-midnight-900 hover:bg-midnight-800 border border-midnight-800 text-slate-200 text-[10px] md:text-xs font-bold rounded transition"
                  >
                    <Download className="w-3 h-3 md:w-3.5 md:h-3.5 text-blue-400" />
                    Download JSON Backup
                  </button>
                </div>

                <div className="p-3 md:p-4 bg-midnight-950 border border-midnight-800/45 rounded-xl text-center space-y-3 md:space-y-4">
                  <Upload className="w-6 h-6 md:w-8 md:h-8 text-emerald-500 mx-auto" />
                  <div>
                    <h4 className="text-xs md:text-sm font-bold text-slate-200">Restore Database</h4>
                    <p className="text-[9px] md:text-[10px] text-slate-500 mt-1">
                      {permissions.canRestoreBackup ? "Upload verified backup JSON archive." : "Admin permission required to restore backups."}
                    </p>
                  </div>
                  {permissions.canRestoreBackup ? (
                    <label className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 md:py-2 bg-midnight-900 hover:bg-emerald-950/40 hover:border-emerald-500/30 border border-midnight-800 text-slate-300 text-[10px] md:text-xs font-bold rounded cursor-pointer transition">
                      <Upload className="w-3 h-3 md:w-3.5 md:h-3.5 text-emerald-400" />
                      Upload & Restore Data
                      <input
                        type="file"
                        accept=".json"
                        className="sr-only"
                        ref={fileInputRef}
                        onChange={handleRestoreBackup}
                      />
                    </label>
                  ) : (
                    <div className="w-full py-1.5 md:py-2 bg-midnight-900/50 border border-midnight-800 text-slate-500 text-[10px] md:text-xs font-bold rounded flex items-center justify-center gap-1">
                      <Lock className="w-3 h-3" /> Admin Only
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Danger Zone (Admin Only) */}
          {permissions.canWipeDatabase && (
            <div className="bg-midnight-900 border border-rose-600/30 rounded-xl overflow-hidden shadow-xl">
              <div className="px-4 md:px-6 py-3 md:py-4 border-b border-rose-950/50 bg-rose-950/10 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 md:w-5 md:h-5 text-rose-500" />
                  <h3 className="text-xs md:text-sm font-bold text-rose-500 uppercase tracking-widest">DANGER ZONE</h3>
                </div>
                <span className="text-[8px] md:text-[9px] bg-rose-950 border border-rose-700/25 text-rose-400 px-1.5 md:px-2 py-0.5 rounded font-black tracking-widest">ADMIN ONLY</span>
              </div>
              <div className="p-4 md:p-6 flex flex-col md:flex-row items-center justify-between gap-4 md:gap-6 bg-rose-950/5">
                <div className="space-y-1 w-full max-w-md text-center md:text-left">
                  <h4 className="text-xs md:text-sm font-bold text-slate-100">Wipe and Reset Workspace Records</h4>
                  <p className="text-[10px] md:text-xs text-slate-400 leading-relaxed">
                    Permanently clear registries, financial transactions, events, and study records for <span className="font-mono text-rose-300">{tenant?.id}</span> in both IndexedDB and Cloudflare D1.
                  </p>
                </div>
                <button
                  onClick={() => setShowWipeModal(true)}
                  className="w-full md:w-auto px-4 md:px-5 py-2 md:py-3 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-[10px] md:text-xs tracking-wider transition uppercase shrink-0 shadow-[0_0_15px_rgba(244,63,94,0.1)]"
                >
                  Reset Workspace Data
                </button>
              </div>
            </div>
          )}

        </div>

        {/* Live Preview Column */}
        <div className="lg:col-span-1 space-y-4 md:space-y-6">
          <h3 className="text-xs md:text-sm font-medium text-slate-400 uppercase tracking-wider">Live Document Preview</h3>

          <div className="bg-slate-100 rounded-xl p-4 md:p-6 shadow-xl relative overflow-hidden text-midnight-950">
            <div className="flex items-center gap-3 md:gap-4 border-b-2 border-midnight-900 pb-3 md:pb-4 mb-3 md:mb-4">
              {churchForm.logo ? (
                <img src={churchForm.logo} alt="Logo" className="w-12 h-12 md:w-16 md:h-16 object-contain" />
              ) : (
                <div className="w-12 h-12 md:w-16 md:h-16 bg-slate-300 flex items-center justify-center rounded text-[10px] md:text-xs font-bold border border-slate-400 text-slate-500">Logo</div>
              )}
              <div className="min-w-0">
                <h4 className="font-display font-bold text-base md:text-xl uppercase tracking-wider text-midnight-950 leading-tight truncate">
                  {churchForm.name || 'Central Church Name'}
                </h4>
                <p className="text-[10px] md:text-xs font-semibold text-midnight-800 mt-1 uppercase truncate">
                  {churchForm.branch || 'Branch'} • {churchForm.district || 'District'} • {churchForm.province || 'Province'}
                </p>
              </div>
            </div>

            <div className="space-y-2.5 md:space-y-3 opacity-60">
              <div className="h-3 md:h-4 bg-slate-300 rounded w-3/4"></div>
              <div className="h-3 md:h-4 bg-slate-300 rounded w-1/2"></div>
              <div className="h-3 md:h-4 bg-slate-300 rounded w-full"></div>
            </div>

            <div className="mt-6 md:mt-8 pt-3 md:pt-4 border-t border-slate-300 flex justify-between items-end">
              <div>
                <p className="text-[10px] md:text-xs font-semibold uppercase text-slate-600 mb-1">Prepared By:</p>
                <p className="font-bold text-xs md:text-sm tracking-tight">{personalForm.name || user?.fullName || 'Your Name'}</p>
                <p className="text-[10px] md:text-xs text-slate-500">{personalForm.position || permissions.roleLabel}</p>
              </div>
              {personalForm.profileImage && (
                <img src={personalForm.profileImage} alt="" className="w-8 h-8 md:w-10 md:h-10 rounded-full object-cover border border-slate-300 shrink-0" />
              )}
            </div>

            <div className="absolute inset-0 ring-1 ring-inset ring-midnight-950/10 pointer-events-none rounded-xl"></div>
          </div>

          <p className="text-[10px] md:text-xs text-slate-500 text-center px-2 md:px-4 leading-relaxed">
            This preview depicts how your church's corporate identity is dynamically stamped on generated reports, matrices, registries, and financial ledger exports.
          </p>
        </div>
      </div>
    </div>
  );
}
