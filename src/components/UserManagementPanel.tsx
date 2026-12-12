import React, { useState, useEffect, useCallback } from 'react';
import { updateCachedOfflineAccountMetadata, useAuth, type UserRole, type WorkspaceUser } from '@/lib/auth';
import { fetchWithRetry } from '@/lib/api';
import {
  Users,
  UserPlus,
  ShieldCheck,
  KeyRound,
  Copy,
  Check,
  Trash2,
  UserCheck,
  UserX,
  RefreshCw,
  AlertCircle
} from 'lucide-react';

const ROLE_OPTIONS: Array<{ value: UserRole; label: string; summary: string }> = [
  {
    value: 'admin',
    label: 'Church Admin (Leader)',
    summary: 'Full CRUD across all modules + create/manage all users & workspace wipe'
  },
  {
    value: 'secretary',
    label: 'Secretary',
    summary: 'Full CRUD (Members, Events, Bible Study, Church Profile & add/assign users) + Read-only on Accounts'
  },
  {
    value: 'finance_secretary',
    label: 'Finance Secretary',
    summary: 'Full access on Accounts, Events, Event Contribution Targets, Member Contribution Analysis & all reports (no user creation)'
  },
  {
    value: 'accountant',
    label: 'Treasurer',
    summary: 'Full access to Accounts only + Read-only across Members, Events & Bible Study'
  },
  {
    value: 'standard',
    label: 'Standard Member',
    summary: 'Read-only access across all workspace modules'
  }
];

function roleBadgeStyle(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'bg-gold-500/15 border-gold-500/30 text-gold-400';
    case 'secretary':
      return 'bg-blue-500/15 border-blue-500/30 text-blue-400';
    case 'finance_secretary':
      return 'bg-purple-500/15 border-purple-500/30 text-purple-300';
    case 'accountant':
      return 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400';
    default:
      return 'bg-slate-700/30 border-slate-600/30 text-slate-300';
  }
}

async function parseJsonSafely(res: Response): Promise<{ data: Record<string, any> | null; isJson: boolean }> {
  const raw = await res.text();
  if (!raw) return { data: null, isJson: false };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { data: parsed as Record<string, any>, isJson: true };
    }
    return { data: null, isJson: false };
  } catch {
    return { data: null, isJson: false };
  }
}

export function UserManagementPanel() {
  const {
    user,
    tenant,
    permissions,
    isLocalSandbox,
    getAuthToken,
    syncState,
    needsServerReauth,
    markServerReauthNeeded,
    reverifyActiveSession
  } = useAuth();

  const [usersList, setUsersList] = useState<WorkspaceUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [submittingCreate, setSubmittingCreate] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<UserRole>('finance_secretary');

  const [resetPinUserId, setResetPinUserId] = useState<string | null>(null);
  const [newPinValue, setNewPinValue] = useState('');

  const [reconnectPin, setReconnectPin] = useState('');
  const [reconnecting, setReconnecting] = useState(false);

  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const availableRoleOptions =
    user?.role === 'admin'
      ? ROLE_OPTIONS
      : ROLE_OPTIONS.filter((opt) => opt.value !== 'admin');

  const buildAuthHeaders = useCallback((withJsonBody = false): Record<string, string> => {
    const token = getAuthToken();
    const headers: Record<string, string> = {
      'X-Requested-With': 'XMLHttpRequest'
    };
    if (withJsonBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }, [getAuthToken]);

  const fetchUsers = useCallback(async () => {
    if (isLocalSandbox || !navigator.onLine) return;
    setLoading(true);
    try {
      const res = await fetchWithRetry('/api/users', {
        credentials: 'include',
        headers: buildAuthHeaders(false)
      });
      const { data } = await parseJsonSafely(res);
      if (res.status === 401) {
        markServerReauthNeeded(true);
        return;
      }
      if (!res.ok) {
        setFeedback({
          text: data?.error || `Could not load team directory (HTTP ${res.status}).`,
          type: 'error'
        });
        return;
      }
      markServerReauthNeeded(false);
      const serverUsers = Array.isArray(data?.users) ? (data.users as WorkspaceUser[]) : [];
      setUsersList(serverUsers);
      if (tenant?.id) {
        for (const u of serverUsers) {
          void updateCachedOfflineAccountMetadata(tenant.id, {
            username: u.username,
            fullName: u.fullName,
            role: u.role,
            profileImage: u.profileImage || '',
            phone: u.phone || '',
            email: u.email || '',
            position: u.position || ''
          });
        }
      }
    } catch (err: any) {
      setFeedback({
        text: navigator.onLine
          ? `Unable to reach server directory (${err?.message || 'connection error'}).`
          : 'You appear to be offline.',
        type: 'error'
      });
    } finally {
      setLoading(false);
    }
  }, [buildAuthHeaders, isLocalSandbox, markServerReauthNeeded, tenant?.id]);

  useEffect(() => {
    void fetchUsers();
  }, [fetchUsers, syncState.lastSyncedAt, user?.profileImage, user?.mustChangePin]);

  const handleCopyTenantId = async () => {
    if (!tenant) return;
    try {
      await navigator.clipboard.writeText(tenant.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      // safe ignore
    }
  };

  const handleReconnectSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!/^\d{4}$/.test(reconnectPin)) {
      setFeedback({ text: 'Please enter your valid 4-digit PIN to reconnect your server session.', type: 'error' });
      return;
    }
    setReconnecting(true);
    try {
      const res = await reverifyActiveSession(reconnectPin);
      if (!res.ok) {
        setFeedback({ text: res.error || 'Could not reconnect server session.', type: 'error' });
        return;
      }
      setReconnectPin('');
      setFeedback({ text: 'Cloud workspace server session reconnected!', type: 'success' });
      await fetchUsers();
    } finally {
      setReconnecting(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingCreate) return;
    setFeedback(null);

    if (!navigator.onLine) {
      setFeedback({ text: 'Internet connection is required to sync new user accounts to the database server.', type: 'error' });
      return;
    }

    const cleanFullName = fullName.trim();
    const cleanUsername = username.trim().toLowerCase();
    const cleanPin = pin.trim();

    if (cleanFullName.length < 2) {
      setFeedback({ text: 'Full name must be at least 2 characters.', type: 'error' });
      return;
    }
    if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
      setFeedback({ text: 'Username must be 3–32 characters (letters, numbers, dot, underscore, or hyphen).', type: 'error' });
      return;
    }
    if (!/^\d{4}$/.test(cleanPin)) {
      setFeedback({ text: 'Initial login PIN must be exactly 4 numeric digits.', type: 'error' });
      return;
    }

    setSubmittingCreate(true);
    try {
      const res = await fetchWithRetry('/api/users', {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({
          fullName: cleanFullName,
          username: cleanUsername,
          pin: cleanPin,
          role
        })
      });
      const { data } = await parseJsonSafely(res);

      if (res.status === 401) {
        markServerReauthNeeded(true);
        setFeedback({
          text: 'Your server session needs PIN verification before creating accounts. Enter your 4-digit PIN above to reconnect.',
          type: 'error'
        });
        return;
      }

      if (!res.ok) {
        setFeedback({
          text: data?.error || `Server error creating user account (HTTP ${res.status}).`,
          type: 'error'
        });
        return;
      }

      if (!data?.user) {
        setFeedback({ text: 'Unexpected server response while creating user account. Please refresh.', type: 'error' });
        return;
      }

      const createdUser = data.user as WorkspaceUser;
      const roleLabel = ROLE_OPTIONS.find(r => r.value === createdUser.role)?.label || createdUser.role;
      setFullName('');
      setUsername('');
      setPin('');
      setRole('finance_secretary');
      setShowCreateForm(false);
      setUsersList((prev) => [...prev.filter(u => u.id !== createdUser.id), createdUser]);
      setFeedback({
        text: `Account @${createdUser.username} (${roleLabel}) synced to server! Share their username and initial PIN so they can sign in directly to ${tenant?.name || 'the church workspace'} and set their secret PIN.`,
        type: 'success'
      });
      await fetchUsers();
    } catch (err: any) {
      setFeedback({
        text: `Unable to reach the server to create user account (${err?.message || 'connection failed'}). Please check your connection and try again.`,
        type: 'error'
      });
    } finally {
      setSubmittingCreate(false);
    }
  };

  const handleUpdateRole = async (target: WorkspaceUser, nextRole: UserRole) => {
    setFeedback(null);
    try {
      const res = await fetchWithRetry(`/api/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ role: nextRole })
      });
      const { data } = await parseJsonSafely(res);
      if (res.status === 401) {
        markServerReauthNeeded(true);
        setFeedback({ text: 'Server session expired. Re-enter your 4-digit PIN above to update roles.', type: 'error' });
        return;
      }
      if (!res.ok) {
        setFeedback({ text: data?.error || `Failed to update role (HTTP ${res.status}).`, type: 'error' });
        return;
      }
      const roleLabel = ROLE_OPTIONS.find(r => r.value === nextRole)?.label || nextRole;
      setFeedback({ text: `Updated ${target.fullName}'s role to ${roleLabel}.`, type: 'success' });
      await fetchUsers();
    } catch (err: any) {
      setFeedback({ text: `Unable to reach server while updating role (${err?.message || 'connection failed'}).`, type: 'error' });
    }
  };

  const handleToggleActive = async (target: WorkspaceUser) => {
    setFeedback(null);
    try {
      const res = await fetchWithRetry(`/api/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ isActive: !target.isActive })
      });
      const { data } = await parseJsonSafely(res);
      if (res.status === 401) {
        markServerReauthNeeded(true);
        setFeedback({ text: 'Server session expired. Re-enter your 4-digit PIN above to continue.', type: 'error' });
        return;
      }
      if (!res.ok) {
        setFeedback({ text: data?.error || `Failed to update status (HTTP ${res.status}).`, type: 'error' });
        return;
      }
      await fetchUsers();
    } catch (err: any) {
      setFeedback({ text: `Unable to reach server while updating status (${err?.message || 'connection failed'}).`, type: 'error' });
    }
  };

  const handleResetPinSubmit = async (targetId: string) => {
    setFeedback(null);
    if (!/^\d{4}$/.test(newPinValue)) {
      setFeedback({ text: 'PIN must be exactly 4 numeric digits.', type: 'error' });
      return;
    }
    try {
      const res = await fetchWithRetry(`/api/users/${encodeURIComponent(targetId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ pin: newPinValue })
      });
      const { data } = await parseJsonSafely(res);
      if (res.status === 401) {
        markServerReauthNeeded(true);
        setFeedback({ text: 'Server session expired. Re-enter your 4-digit PIN above to reset PINs.', type: 'error' });
        return;
      }
      if (!res.ok) {
        setFeedback({ text: data?.error || `Failed to reset PIN (HTTP ${res.status}).`, type: 'error' });
        return;
      }
      setResetPinUserId(null);
      setNewPinValue('');
      setFeedback({
        text: 'User 4-digit PIN reset on server. They will be prompted to set a personal secret PIN on next sign-in.',
        type: 'success'
      });
      await fetchUsers();
    } catch (err: any) {
      setFeedback({ text: `Unable to reach server while resetting PIN (${err?.message || 'connection failed'}).`, type: 'error' });
    }
  };

  const handleDeleteUser = async (target: WorkspaceUser) => {
    setFeedback(null);
    if (!window.confirm(`Remove user @${target.username} (${target.fullName}) from this church workspace?`)) {
      return;
    }
    try {
      const res = await fetchWithRetry(`/api/users/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders(false)
      });
      const { data } = await parseJsonSafely(res);
      if (res.status === 401) {
        markServerReauthNeeded(true);
        setFeedback({ text: 'Server session expired. Re-enter your 4-digit PIN above to remove accounts.', type: 'error' });
        return;
      }
      if (!res.ok) {
        setFeedback({ text: data?.error || `Failed to delete user (HTTP ${res.status}).`, type: 'error' });
        return;
      }
      setFeedback({ text: `Removed account @${target.username}.`, type: 'success' });
      await fetchUsers();
    } catch (err: any) {
      setFeedback({ text: `Unable to reach server while deleting user (${err?.message || 'connection failed'}).`, type: 'error' });
    }
  };

  return (
    <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
      <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Users className="w-4 h-4 md:w-5 md:h-5 text-gold-500" />
          <div>
            <h3 className="text-base md:text-lg font-medium text-slate-200">
              Church Workspace &amp; RBAC Access
            </h3>
            <p className="text-[10px] md:text-xs text-slate-400">
              Server-synced multi-tenant accounts and role-based permissions.
            </p>
          </div>
        </div>

        {tenant && (
          <button
            type="button"
            onClick={handleCopyTenantId}
            className="inline-flex items-center gap-2 px-3 py-1.5 bg-midnight-950 border border-gold-500/30 rounded-lg text-xs font-mono text-gold-400 hover:bg-gold-500/10 transition cursor-pointer"
            title="Share this Workspace ID with church staff and members to join"
          >
            <span>ID: {tenant.id}</span>
            {copiedId ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>

      <div className="p-4 md:p-6 space-y-5">
        {/* Current Active Role Summary */}
        <div className="bg-midnight-950/70 border border-midnight-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">Signed-In Account</p>
            <p className="text-sm font-bold text-slate-100 mt-0.5">
              {user?.fullName}{' '}
              <span className="text-xs font-mono text-slate-400 font-normal">(@{user?.username})</span>
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border self-start sm:self-center ${roleBadgeStyle(
              user?.role || 'standard'
            )}`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{permissions.roleLabel}</span>
          </span>
        </div>

        {isLocalSandbox ? (
          <div className="bg-amber-950/20 border border-amber-500/20 rounded-xl p-4 text-xs text-amber-300 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              You are currently in the Local Offline Sandbox. Sign out and create or sign into a Cloud Church Workspace to
              manage team accounts and sync with Cloudflare D1.
            </span>
          </div>
        ) : !permissions.canManageUsers ? (
          <div className="space-y-4">
            <div className="bg-midnight-950/50 border border-midnight-800 rounded-xl p-4 text-xs text-slate-400">
              Only a <strong className="text-gold-400">Church Admin</strong> or{' '}
              <strong className="text-blue-400">Secretary</strong> can create or assign user accounts in this workspace.
            </div>
            {usersList.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Workspace Team Directory ({usersList.length})
                  </h4>
                  <button
                    type="button"
                    onClick={() => void fetchUsers()}
                    className="p-1.5 bg-midnight-950 border border-midnight-800 rounded-lg text-slate-400 hover:text-white transition cursor-pointer"
                    title="Refresh directory"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {usersList.map((u) => (
                    <div key={u.id} className="bg-midnight-950/60 border border-midnight-800 rounded-xl p-3 flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full border border-midnight-700 overflow-hidden bg-midnight-900 flex items-center justify-center shrink-0">
                        {u.profileImage ? (
                          <img src={u.profileImage} alt={u.fullName} className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-xs font-bold text-gold-400 uppercase">{u.fullName.charAt(0)}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-slate-100 truncate">{u.fullName}</span>
                          {u.id === user?.id && (
                            <span className="text-[8px] uppercase font-black px-1.5 py-0.5 rounded bg-gold-500/15 text-gold-400">You</span>
                          )}
                        </div>
                        <p className="text-[10px] font-mono text-slate-400 truncate">
                          @{u.username}{u.position ? ` • ${u.position}` : ''}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {needsServerReauth && (
              <form
                onSubmit={handleReconnectSession}
                className="bg-amber-950/30 border border-amber-500/35 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="text-xs text-amber-200 space-y-0.5">
                  <p className="font-bold text-amber-300">Server Session Verification Needed</p>
                  <p className="text-[11px] text-amber-200/80">
                    Re-enter your 4-digit PIN for <span className="font-mono font-bold">@{user?.username}</span> to authorize account creation &amp; cloud sync.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    required
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={reconnectPin}
                    onChange={(e) => setReconnectPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                    className="w-20 bg-midnight-950 border border-amber-500/40 rounded-lg px-2 py-1.5 text-xs text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                  <button
                    type="submit"
                    disabled={reconnecting}
                    className="px-3.5 py-1.5 bg-gold-500 hover:bg-gold-600 disabled:opacity-50 text-midnight-950 font-bold text-xs rounded-lg transition cursor-pointer"
                  >
                    {reconnecting ? 'Verifying...' : 'Reconnect'}
                  </button>
                </div>
              </form>
            )}

            {feedback && (
              <div
                className={`p-3 rounded-lg text-xs font-semibold border ${
                  feedback.type === 'success'
                    ? 'bg-emerald-950/30 border-emerald-500/25 text-emerald-400'
                    : 'bg-rose-950/30 border-rose-500/25 text-rose-400'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className="text-xs md:text-sm font-bold text-slate-200 uppercase tracking-wider">
                Workspace Team Accounts ({usersList.length})
              </h4>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void fetchUsers()}
                  className="p-2 bg-midnight-950 border border-midnight-800 rounded-lg text-slate-400 hover:text-white transition cursor-pointer"
                  title="Refresh user directory"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateForm(!showCreateForm)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold text-xs rounded-lg transition cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{showCreateForm ? 'Cancel' : 'Create User Account'}</span>
                </button>
              </div>
            </div>

            {showCreateForm && (
              <form
                onSubmit={handleCreateUser}
                className="bg-midnight-950 border border-gold-500/25 rounded-xl p-4 space-y-4 animate-in fade-in slide-in-from-top-2"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Full Name *
                    </label>
                    <input
                      required
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Sister Grace Moyo"
                      className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Username *
                    </label>
                    <input
                      required
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toLowerCase())}
                      placeholder="e.g. grace.moyo"
                      className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      RBAC Role *
                    </label>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as UserRole)}
                      className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-xs text-slate-100 font-semibold focus:outline-none focus:ring-1 focus:ring-gold-500"
                    >
                      {availableRoleOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Initial 4-Digit Login PIN *
                    </label>
                    <input
                      required
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="••••"
                      className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-sm text-center font-black tracking-[0.4em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="text-[11px] text-slate-300">
                    {ROLE_OPTIONS.find((r) => r.value === role)?.summary}
                  </p>
                  <p className="text-[10px] text-gold-400/90">
                    The new user can sign in right away using just their <strong className="text-gold-300">Username</strong> and this <strong className="text-gold-300">4-digit PIN</strong> (or Church Name <span className="font-semibold">{tenant?.name}</span>) — no Workspace ID needed — then set their own secret PIN.
                  </p>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submittingCreate}
                    className="bg-gold-500 hover:bg-gold-600 disabled:opacity-50 text-midnight-950 font-bold px-4 py-2 rounded-lg text-xs transition cursor-pointer"
                  >
                    {submittingCreate ? 'Creating Account...' : 'Create & Sync Credentials'}
                  </button>
                </div>
              </form>
            )}

            {/* User List */}
            <div className="space-y-2.5">
              {usersList.map((u) => {
                const isProtectedAdminForSecretary = user?.role === 'secretary' && u.role === 'admin';
                return (
                  <div
                    key={u.id}
                    className="bg-midnight-950/60 border border-midnight-800 rounded-xl p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full border border-midnight-700 overflow-hidden bg-midnight-900 flex items-center justify-center shrink-0">
                        {u.profileImage ? (
                          <img src={u.profileImage} alt={u.fullName} className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-xs font-bold text-gold-400 uppercase">{u.fullName.charAt(0)}</span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-slate-100">{u.fullName}</span>
                          <span className="text-xs font-mono text-slate-400">@{u.username}</span>
                          {u.position && (
                            <span className="text-[10px] text-slate-400 font-medium">• {u.position}</span>
                          )}
                          {u.mustChangePin && (
                            <span className="text-[9px] uppercase font-bold px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/25 text-amber-300">
                              Initial PIN Pending Change
                            </span>
                          )}
                          {!u.isActive && (
                            <span className="text-[9px] uppercase font-black px-2 py-0.5 rounded bg-rose-950/60 border border-rose-500/20 text-rose-400">
                              Suspended
                            </span>
                          )}
                          {u.id === user?.id && (
                            <span className="text-[9px] uppercase font-black px-2 py-0.5 rounded bg-gold-500/15 text-gold-400">
                              You
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isProtectedAdminForSecretary ? (
                        <span className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border ${roleBadgeStyle(u.role)}`}>
                          Church Admin (Protected)
                        </span>
                      ) : (
                        <>
                          <select
                            value={u.role}
                            onChange={(e) => void handleUpdateRole(u, e.target.value as UserRole)}
                            className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border bg-midnight-900 focus:outline-none ${roleBadgeStyle(
                              u.role
                            )}`}
                          >
                            {user?.role === 'admin' && <option value="admin">Church Admin</option>}
                            <option value="secretary">Secretary</option>
                            <option value="finance_secretary">Finance Secretary</option>
                            <option value="accountant">Treasurer</option>
                            <option value="standard">Standard Member (Read-Only)</option>
                          </select>

                          {resetPinUserId === u.id ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="password"
                                inputMode="numeric"
                                maxLength={4}
                                value={newPinValue}
                                onChange={(e) => setNewPinValue(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                placeholder="PIN"
                                className="w-16 bg-midnight-900 border border-gold-500/40 rounded px-2 py-1 text-xs text-center font-mono text-gold-400"
                              />
                              <button
                                type="button"
                                onClick={() => void handleResetPinSubmit(u.id)}
                                className="px-2 py-1 bg-gold-500 text-midnight-950 rounded text-[10px] font-bold cursor-pointer"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setResetPinUserId(null);
                                  setNewPinValue('');
                                }}
                                className="px-1.5 py-1 text-[10px] text-slate-400 hover:text-white cursor-pointer"
                              >
                                ✕
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setResetPinUserId(u.id);
                                setNewPinValue('');
                              }}
                              className="p-1.5 bg-midnight-900 border border-midnight-800 rounded-lg text-slate-400 hover:text-gold-400 transition cursor-pointer"
                              title="Reset 4-digit PIN"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {u.id !== user?.id && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleToggleActive(u)}
                                className="p-1.5 bg-midnight-900 border border-midnight-800 rounded-lg text-slate-400 hover:text-white transition cursor-pointer"
                                title={u.isActive ? 'Suspend account' : 'Activate account'}
                              >
                                {u.isActive ? (
                                  <UserX className="w-3.5 h-3.5 text-amber-400" />
                                ) : (
                                  <UserCheck className="w-3.5 h-3.5 text-emerald-400" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteUser(u)}
                                className="p-1.5 bg-midnight-900 border border-midnight-800 rounded-lg text-slate-400 hover:text-rose-400 transition cursor-pointer"
                                title="Delete user"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
