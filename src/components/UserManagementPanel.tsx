import React, { useState, useEffect, useCallback } from 'react';
import { useAuth, type UserRole, type WorkspaceUser } from '@/lib/auth';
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
    summary: 'Full CRUD across all modules + create/manage user accounts & workspace wipe'
  },
  {
    value: 'secretary',
    label: 'Secretary',
    summary: 'Read all + Write Members, Events, Bible Study & Church Profile (no user accounts)'
  },
  {
    value: 'accountant',
    label: 'Accountant / Treasurer',
    summary: 'Read all + Full Write access to Accounting & Treasury transactions'
  },
  {
    value: 'standard',
    label: 'Standard User',
    summary: 'Read-only access across all workspace modules'
  }
];

function roleBadgeStyle(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'bg-gold-500/15 border-gold-500/30 text-gold-400';
    case 'secretary':
      return 'bg-blue-500/15 border-blue-500/30 text-blue-400';
    case 'accountant':
      return 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400';
    default:
      return 'bg-slate-700/30 border-slate-600/30 text-slate-300';
  }
}

export function UserManagementPanel() {
  const { user, tenant, permissions, isLocalSandbox, getAuthToken, syncState } = useAuth();

  const [usersList, setUsersList] = useState<WorkspaceUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<UserRole>('secretary');

  const [resetPinUserId, setResetPinUserId] = useState<string | null>(null);
  const [newPinValue, setNewPinValue] = useState('');

  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const fetchUsers = useCallback(async () => {
    const token = getAuthToken();
    if (!token || isLocalSandbox) return;
    setLoading(true);
    try {
      const res = await fetch('/api/users', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setUsersList(data.users || []);
      }
    } catch {
      // offline or error
    } finally {
      setLoading(false);
    }
  }, [getAuthToken, isLocalSandbox]);

  useEffect(() => {
    void fetchUsers();
  }, [fetchUsers, syncState.lastSyncedAt, user?.profileImage]);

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

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const token = getAuthToken();
    if (!token) {
      setFeedback({ text: 'Online cloud session required to create user accounts.', type: 'error' });
      return;
    }

    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ fullName, username, pin, role })
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ text: data.error || 'Failed to create user.', type: 'error' });
        return;
      }

      setFullName('');
      setUsername('');
      setPin('');
      setRole('secretary');
      setShowCreateForm(false);
      setFeedback({ text: `Account @${data.user.username} created with role "${data.user.role}".`, type: 'success' });
      await fetchUsers();
    } catch {
      setFeedback({ text: 'Network error creating user account.', type: 'error' });
    }
  };

  const handleUpdateRole = async (target: WorkspaceUser, nextRole: UserRole) => {
    setFeedback(null);
    const token = getAuthToken();
    if (!token) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ role: nextRole })
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ text: data.error || 'Failed to update role.', type: 'error' });
        return;
      }
      setFeedback({ text: `Updated ${target.fullName}'s role to ${nextRole}.`, type: 'success' });
      await fetchUsers();
    } catch {
      setFeedback({ text: 'Network error updating role.', type: 'error' });
    }
  };

  const handleToggleActive = async (target: WorkspaceUser) => {
    setFeedback(null);
    const token = getAuthToken();
    if (!token) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ isActive: !target.isActive })
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ text: data.error || 'Failed to update status.', type: 'error' });
        return;
      }
      await fetchUsers();
    } catch {
      setFeedback({ text: 'Network error updating user status.', type: 'error' });
    }
  };

  const handleResetPinSubmit = async (targetId: string) => {
    setFeedback(null);
    const token = getAuthToken();
    if (!token) return;
    if (!/^\d{4}$/.test(newPinValue)) {
      setFeedback({ text: 'PIN must be exactly 4 numeric digits.', type: 'error' });
      return;
    }
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(targetId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ pin: newPinValue })
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ text: data.error || 'Failed to reset PIN.', type: 'error' });
        return;
      }
      setResetPinUserId(null);
      setNewPinValue('');
      setFeedback({ text: 'User 4-digit PIN updated securely.', type: 'success' });
    } catch {
      setFeedback({ text: 'Network error updating PIN.', type: 'error' });
    }
  };

  const handleDeleteUser = async (target: WorkspaceUser) => {
    setFeedback(null);
    const token = getAuthToken();
    if (!token) return;
    if (!window.confirm(`Remove user @${target.username} (${target.fullName}) from this church workspace?`)) {
      return;
    }
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ text: data.error || 'Failed to delete user.', type: 'error' });
        return;
      }
      setFeedback({ text: `Removed account @${target.username}.`, type: 'success' });
      await fetchUsers();
    } catch {
      setFeedback({ text: 'Network error deleting user.', type: 'error' });
    }
  };

  return (
    <div className="bg-midnight-900 border border-midnight-800 rounded-xl overflow-hidden neon-glow">
      <div className="px-4 md:px-6 py-4 md:py-5 border-b border-midnight-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Users className="w-4 h-4 md:w-5 md:h-5 text-gold-500" />
          <div>
            <h3 className="text-base md:text-lg font-medium text-slate-200">
              Church Workspace & RBAC Access
            </h3>
            <p className="text-[10px] md:text-xs text-slate-400">
              Multi-tenant organization identity and role-based team credentials.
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
              Only a <strong className="text-gold-400">Church Admin</strong> can create or modify user accounts and role
              permissions in this workspace.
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
                      {ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      4-Digit Login PIN *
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

                <p className="text-[11px] text-slate-400">
                  {ROLE_OPTIONS.find((r) => r.value === role)?.summary}
                </p>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold px-4 py-2 rounded-lg text-xs transition cursor-pointer"
                  >
                    Create Credentials
                  </button>
                </div>
              </form>
            )}

            {/* User List */}
            <div className="space-y-2.5">
              {usersList.map((u) => (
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
                    <select
                      value={u.role}
                      onChange={(e) => void handleUpdateRole(u, e.target.value as UserRole)}
                      className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border bg-midnight-900 focus:outline-none ${roleBadgeStyle(
                        u.role
                      )}`}
                    >
                      <option value="admin">Church Admin</option>
                      <option value="secretary">Secretary</option>
                      <option value="accountant">Accountant / Treasurer</option>
                      <option value="standard">Standard User (Read-Only)</option>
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
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
