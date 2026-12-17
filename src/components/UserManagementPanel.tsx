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
  AlertCircle,
  Pencil,
  Eye,
  EyeOff,
  Wand2,
  X
} from 'lucide-react';

const ROLE_OPTIONS: Array<{ value: UserRole; label: string; summary: string }> = [
  {
    value: 'admin',
    label: 'Church Admin (Leader)',
    summary: 'Full CRUD across all modules + edit user names, usernames, PIN resets & workspace wipe'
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
    value: 'welfare_officer',
    label: 'Welfare Officer',
    summary: 'Manages welfare helping hand funds (Charity for the Needy, Funeral Help, Health & Injuries) & welfare reports'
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
    case 'welfare_officer':
      return 'bg-amber-500/15 border-amber-500/30 text-amber-300';
    default:
      return 'bg-slate-700/30 border-slate-600/30 text-slate-300';
  }
}

function generateSixDigitPin(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(bytes[0] % 1000000).padStart(6, '0');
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
    reverifyActiveSession,
    applyUpdatedSelfSession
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

  // Edit User & Enhanced PIN Reset modal state
  const [editingUser, setEditingUser] = useState<WorkspaceUser | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('standard');
  const [includePinReset, setIncludePinReset] = useState(false);
  const [editPin, setEditPin] = useState('');
  const [editConfirmPin, setEditConfirmPin] = useState('');
  const [showEditPin, setShowEditPin] = useState(false);
  const [editRequirePinChange, setEditRequirePinChange] = useState(true);
  const [editError, setEditError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // One-time credential summary strip after Admin creates or resets credentials
  const [recentCredentialBanner, setRecentCredentialBanner] = useState<{
    fullName: string;
    username: string;
    pin?: string;
    requirePinChange?: boolean;
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  const [reconnectPin, setReconnectPin] = useState('');
  const [reconnecting, setReconnecting] = useState(false);

  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const isAdmin = user?.role === 'admin';
  const availableRoleOptions = isAdmin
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
            userId: u.id,
            username: u.username,
            fullName: u.fullName,
            role: u.role,
            profileImage: u.profileImage || '',
            phone: u.phone || '',
            email: u.email || '',
            position: u.position || '',
            mustChangePin: u.mustChangePin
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

  const handleCopyCredentials = async () => {
    if (!recentCredentialBanner) return;
    const lines = [
      tenant?.name ? `Church: ${tenant.name}` : '',
      `Name: ${recentCredentialBanner.fullName}`,
      `Username: ${recentCredentialBanner.username}`,
      recentCredentialBanner.pin ? `Temporary 6-Digit PIN: ${recentCredentialBanner.pin}` : ''
    ].filter(Boolean);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 2000);
    } catch {
      // safe ignore
    }
  };

  const handleReconnectSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!/^\d{4,12}$/.test(reconnectPin)) {
      setFeedback({ text: 'Please enter your valid secret PIN to reconnect your server session.', type: 'error' });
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
    if (!/^\d{6,12}$/.test(cleanPin)) {
      setFeedback({ text: 'Initial login PIN must be 6 to 12 numeric digits.', type: 'error' });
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
          text: 'Your server session needs PIN verification before creating accounts. Enter your PIN above to reconnect.',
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
      setRecentCredentialBanner({
        fullName: createdUser.fullName,
        username: createdUser.username,
        pin: cleanPin,
        requirePinChange: true
      });
      setFeedback({
        text: `Account @${createdUser.username} (${roleLabel}) synced to server!`,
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

  const openEditModal = (target: WorkspaceUser, focusPinReset = false) => {
    setEditingUser(target);
    setEditFullName(target.fullName);
    setEditUsername(target.username);
    setEditRole(target.role);
    setIncludePinReset(focusPinReset);
    setEditPin('');
    setEditConfirmPin('');
    setShowEditPin(false);
    setEditRequirePinChange(target.id !== user?.id);
    setEditError('');
  };

  const closeEditModal = () => {
    if (savingEdit) return;
    setEditingUser(null);
    setEditError('');
    setEditPin('');
    setEditConfirmPin('');
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser || savingEdit) return;
    setEditError('');
    setFeedback(null);

    if (!navigator.onLine) {
      setEditError('An internet connection is required to update user credentials on the server.');
      return;
    }

    const payload: Record<string, unknown> = {};

    if (isAdmin) {
      const cleanName = editFullName.trim();
      const cleanUser = editUsername.trim().toLowerCase();
      if (cleanName.length < 2) {
        setEditError('Full name must be at least 2 characters.');
        return;
      }
      if (!/^[a-z0-9._-]{3,32}$/.test(cleanUser)) {
        setEditError('Username must be 3–32 characters (letters, numbers, dot, underscore, or hyphen).');
        return;
      }
      payload.fullName = cleanName;
      payload.username = cleanUser;
      payload.role = editRole;
    }

    if (includePinReset) {
      if (!/^\d{6,12}$/.test(editPin)) {
        setEditError('New PIN must be 6 to 12 numeric digits.');
        return;
      }
      if (editPin !== editConfirmPin) {
        setEditError('PIN confirmation does not match.');
        return;
      }
      payload.pin = editPin;
      payload.requirePinChange = editRequirePinChange;
    }

    if (Object.keys(payload).length === 0) {
      setEditError('Enable PIN reset or make a change before saving.');
      return;
    }

    setSavingEdit(true);
    try {
      const res = await fetchWithRetry(`/api/users/${encodeURIComponent(editingUser.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify(payload)
      });
      const { data } = await parseJsonSafely(res);

      if (res.status === 401) {
        markServerReauthNeeded(true);
        closeEditModal();
        setFeedback({ text: 'Server session expired. Re-enter your PIN above to save user updates.', type: 'error' });
        return;
      }
      if (!res.ok) {
        setEditError(data?.error || `Failed to update user account (HTTP ${res.status}).`);
        return;
      }

      const updatedUser = data?.user as WorkspaceUser | undefined;
      if (updatedUser) {
        setUsersList((prev) => prev.map((item) => (item.id === updatedUser.id ? updatedUser : item)));

        if (updatedUser.id === user?.id) {
          await applyUpdatedSelfSession(updatedUser, {
            freshToken: typeof data?.token === 'string' ? data.token : undefined,
            newPin: includePinReset ? editPin : undefined
          });
        } else if (tenant?.id) {
          await updateCachedOfflineAccountMetadata(tenant.id, {
            userId: updatedUser.id,
            username: updatedUser.username,
            fullName: updatedUser.fullName,
            role: updatedUser.role,
            profileImage: updatedUser.profileImage || '',
            phone: updatedUser.phone || '',
            email: updatedUser.email || '',
            position: updatedUser.position || '',
            mustChangePin: updatedUser.mustChangePin
          });
        }

        if (includePinReset) {
          setRecentCredentialBanner({
            fullName: updatedUser.fullName,
            username: updatedUser.username,
            pin: updatedUser.id === user?.id ? undefined : editPin,
            requirePinChange: editRequirePinChange
          });
        }

        const changesSummary: string[] = [];
        if (updatedUser.fullName !== editingUser.fullName) changesSummary.push('name');
        if (updatedUser.username !== editingUser.username) changesSummary.push('username');
        if (updatedUser.role !== editingUser.role) changesSummary.push('role');
        if (includePinReset) changesSummary.push('secret PIN');

        setFeedback({
          text: `Updated ${updatedUser.fullName} (@${updatedUser.username})${
            changesSummary.length > 0 ? ` — saved ${changesSummary.join(', ')}` : ''
          }.`,
          type: 'success'
        });
      }

      setEditingUser(null);
      setEditPin('');
      setEditConfirmPin('');
      await fetchUsers();
    } catch (err: any) {
      setEditError(`Unable to reach server while updating account (${err?.message || 'connection failed'}).`);
    } finally {
      setSavingEdit(false);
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
      if (data?.user && data.user.id === user?.id) {
        await applyUpdatedSelfSession(data.user as WorkspaceUser, {
          freshToken: typeof data?.token === 'string' ? data.token : undefined
        });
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
          <Users className="w-4 h-4 md:w-5 md:h-5 text-gold-500 shrink-0" />
          <div>
            <h3 className="text-base md:text-lg font-medium text-slate-200">
              Church Workspace &amp; RBAC Access
            </h3>
            <p className="text-[10px] md:text-xs text-slate-400">
              Server-synced multi-tenant accounts, usernames, PIN resets, and role permissions.
            </p>
          </div>
        </div>

        {tenant && (
          <button
            type="button"
            onClick={handleCopyTenantId}
            className="inline-flex items-center gap-2 px-3 py-1.5 bg-midnight-950 border border-gold-500/30 rounded-lg text-xs font-mono text-gold-400 hover:bg-gold-500/10 transition cursor-pointer whitespace-nowrap shrink-0"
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
            <p className="text-[11px] text-slate-400 font-medium">Signed-In Account</p>
            <p className="text-sm font-bold text-slate-100 mt-0.5">
              {user?.fullName}{' '}
              <span className="text-xs font-mono text-slate-400 font-normal">@{user?.username}</span>
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-bold border self-start sm:self-center whitespace-nowrap shrink-0 ${roleBadgeStyle(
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
              <strong className="text-blue-400">Secretary</strong> can create or manage user accounts in this workspace.
            </div>
            {usersList.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider tabular-nums">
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
                          <img src={u.profileImage} alt={u.fullName} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                        ) : (
                          <span className="text-xs font-bold text-gold-400 uppercase">{u.fullName.charAt(0)}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-xs">
                          <span className="font-bold text-slate-100 truncate">{u.fullName}</span>
                          {u.id === user?.id && (
                            <span className="text-[11px] font-semibold text-gold-400 shrink-0">· You</span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-slate-400 truncate">
                          @{u.username}{u.position ? ` · ${u.position}` : ''}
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
                    Re-enter your PIN for <span className="font-mono font-bold">@{user?.username}</span> to authorize account updates &amp; cloud sync.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    required
                    type="password"
                    inputMode="numeric"
                    minLength={4}
                    maxLength={12}
                    value={reconnectPin}
                    onChange={(e) => setReconnectPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    placeholder="••••••"
                    className="w-28 bg-midnight-950 border border-amber-500/40 rounded-lg px-2 py-1.5 text-xs text-center font-black tracking-[0.25em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                  />
                  <button
                    type="submit"
                    disabled={reconnecting}
                    className="px-3.5 py-1.5 bg-gold-500 hover:bg-gold-600 disabled:opacity-50 text-midnight-950 font-bold text-xs rounded-lg transition cursor-pointer whitespace-nowrap shrink-0"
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

            {recentCredentialBanner && (
              <div className="p-3.5 rounded-xl bg-midnight-950 border border-gold-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs">
                  <p className="font-bold text-gold-400">Updated Sign-In Credentials Ready to Share</p>
                  <p className="text-slate-300 font-mono text-[11px] tabular-nums">
                    {recentCredentialBanner.fullName} · @{recentCredentialBanner.username}
                    {recentCredentialBanner.pin ? ` · PIN: ${recentCredentialBanner.pin}` : ''}
                    {recentCredentialBanner.requirePinChange ? ' · Must change PIN on next login' : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyCredentials()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gold-500/15 border border-gold-500/30 text-gold-300 hover:bg-gold-500/25 text-[11px] font-bold transition cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedCreds ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCreds ? 'Copied' : 'Copy Details'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecentCredentialBanner(null)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-midnight-900 transition cursor-pointer"
                    aria-label="Dismiss credential summary"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className="text-xs md:text-sm font-bold text-slate-200 uppercase tracking-wider tabular-nums">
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
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-gold-500 hover:bg-gold-600 text-midnight-950 font-bold text-xs rounded-lg transition cursor-pointer whitespace-nowrap shrink-0"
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
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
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
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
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
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Workspace Role *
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
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Initial 6+ Digit Login PIN *
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        required
                        type="password"
                        inputMode="numeric"
                        minLength={6}
                        maxLength={12}
                        value={pin}
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                        placeholder="••••••"
                        className="w-full bg-midnight-900 border border-midnight-700 rounded-md px-3 py-2 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500"
                      />
                      <button
                        type="button"
                        onClick={() => setPin(generateSixDigitPin())}
                        className="px-2.5 py-2 bg-midnight-900 border border-midnight-700 hover:border-gold-500/40 rounded-md text-xs text-slate-300 hover:text-gold-400 transition cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1"
                        title="Generate random 6-digit PIN"
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                        <span>Auto</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="text-[11px] text-slate-300">
                    {ROLE_OPTIONS.find((r) => r.value === role)?.summary}
                  </p>
                  <p className="text-[11px] text-gold-400/90">
                    The user can sign in with their <strong className="text-gold-300">Username</strong> and this{' '}
                    <strong className="text-gold-300">6-digit PIN</strong> (or Church Name <span className="font-semibold">{tenant?.name}</span>), then set their own secret PIN.
                  </p>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submittingCreate}
                    className="bg-gold-500 hover:bg-gold-600 disabled:opacity-50 text-midnight-950 font-bold px-4 py-2 rounded-lg text-xs transition cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {submittingCreate ? 'Creating Account...' : 'Create & Sync Credentials'}
                  </button>
                </div>
              </form>
            )}

            {/* User Directory */}
            <div className="divide-y divide-midnight-800/80 border border-midnight-800 rounded-xl bg-midnight-950/60 overflow-hidden">
              {usersList.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  {loading ? 'Loading workspace team accounts...' : 'No user accounts found in this workspace.'}
                </div>
              ) : (
                usersList.map((u) => {
                  const isProtectedAdminForSecretary = user?.role === 'secretary' && u.role === 'admin';
                  return (
                    <div
                      key={u.id}
                      className="p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-midnight-900/40 transition-colors"
                    >
                      <div className="min-w-0 flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full border border-midnight-700 overflow-hidden bg-midnight-900 flex items-center justify-center shrink-0">
                          {u.profileImage ? (
                            <img src={u.profileImage} alt={u.fullName} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                          ) : (
                            <span className="text-xs font-bold text-gold-400 uppercase">{u.fullName.charAt(0)}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-slate-100 truncate">{u.fullName}</span>
                            {u.id === user?.id && (
                              <span className="text-xs font-semibold text-gold-400">· You</span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 mt-0.5">
                            <span className="font-mono text-slate-300">@{u.username}</span>
                            {u.position && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{u.position}</span>
                              </>
                            )}
                            {u.mustChangePin && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-300 font-medium">Initial PIN pending change</span>
                              </>
                            )}
                            {!u.isActive && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-rose-400 font-semibold">Suspended</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isProtectedAdminForSecretary ? (
                          <span className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border whitespace-nowrap shrink-0 ${roleBadgeStyle(u.role)}`}>
                            Church Admin (Protected)
                          </span>
                        ) : (
                          <>
                            <select
                              aria-label={`Role for ${u.fullName}`}
                              value={u.role}
                              onChange={(e) => void handleUpdateRole(u, e.target.value as UserRole)}
                              className={`text-[11px] font-bold px-2.5 py-1.5 rounded-lg border bg-midnight-900 focus:outline-none cursor-pointer ${roleBadgeStyle(
                                u.role
                              )}`}
                            >
                              {isAdmin && <option value="admin">Church Admin</option>}
                              <option value="secretary">Secretary</option>
                              <option value="finance_secretary">Finance Secretary</option>
                              <option value="accountant">Treasurer</option>
                              <option value="welfare_officer">Welfare Officer</option>
                              <option value="standard">Standard Member (Read-Only)</option>
                            </select>

                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => openEditModal(u, false)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-midnight-900 border border-midnight-800 hover:border-gold-500/40 rounded-lg text-[11px] font-semibold text-slate-300 hover:text-gold-400 transition cursor-pointer whitespace-nowrap shrink-0"
                                title="Edit Name, Username, Role or PIN"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                <span>Edit</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => openEditModal(u, true)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-midnight-900 border border-midnight-800 hover:border-gold-500/40 rounded-lg text-[11px] font-semibold text-slate-300 hover:text-gold-400 transition cursor-pointer whitespace-nowrap shrink-0"
                              title="Reset 4-digit PIN"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>Reset PIN</span>
                            </button>

                            {u.id !== user?.id && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleActive(u)}
                                  className="p-1.5 bg-midnight-900 border border-midnight-800 rounded-lg text-slate-400 hover:text-white transition cursor-pointer shrink-0"
                                  title={u.isActive ? 'Suspend account' : 'Activate account'}
                                  aria-label={u.isActive ? `Suspend ${u.fullName}` : `Activate ${u.fullName}`}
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
                                  className="p-1.5 bg-midnight-900 border border-midnight-800 rounded-lg text-slate-400 hover:text-rose-400 transition cursor-pointer shrink-0"
                                  title="Delete user"
                                  aria-label={`Delete ${u.fullName}`}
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
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Edit User Details & Enhanced PIN Reset Modal */}
      {editingUser && (
        <div
          className="fixed inset-0 z-[330] bg-midnight-950/80 backdrop-blur-md flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit User Account and Reset PIN"
        >
          <div className="w-full max-w-lg bg-midnight-900 border border-midnight-700 rounded-2xl shadow-[0_25px_70px_rgba(0,0,0,0.85)] overflow-hidden">
            <div className="px-5 py-4 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-gold-500/15 border border-gold-500/30 flex items-center justify-center shrink-0">
                  {includePinReset && !isAdmin ? (
                    <KeyRound className="w-4 h-4 text-gold-400" />
                  ) : (
                    <Pencil className="w-4 h-4 text-gold-400" />
                  )}
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white truncate">
                    {isAdmin ? 'Edit User Account & PIN' : `Reset PIN for ${editingUser.fullName}`}
                  </h3>
                  <p className="text-[11px] text-slate-400 font-mono truncate">
                    {editingUser.fullName} · @{editingUser.username}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeEditModal}
                disabled={savingEdit}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-midnight-800 transition cursor-pointer"
                aria-label="Close edit user dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveUserEdit} className="p-5 space-y-4">
              {editError && (
                <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-300 text-xs font-semibold">
                  {editError}
                </div>
              )}

              {isAdmin && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                      Full Name *
                    </label>
                    <input
                      required
                      type="text"
                      minLength={2}
                      maxLength={100}
                      value={editFullName}
                      onChange={(e) => setEditFullName(e.target.value)}
                      placeholder="Full display name"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                      Username *
                    </label>
                    <input
                      required
                      type="text"
                      value={editUsername}
                      onChange={(e) => setEditUsername(e.target.value.toLowerCase().replace(/\s+/g, ''))}
                      placeholder="username"
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:ring-1 focus:ring-gold-500"
                    />
                    <p className="text-[10px] text-slate-500 mt-1">
                      3–32 chars (letters, numbers, dot, _, -)
                    </p>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                      Workspace Role
                    </label>
                    <select
                      value={editRole}
                      onChange={(e) => setEditRole(e.target.value as UserRole)}
                      className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-semibold focus:outline-none focus:ring-1 focus:ring-gold-500"
                    >
                      {availableRoleOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* Enhanced PIN Reset Section */}
              <div className="pt-3 border-t border-midnight-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includePinReset}
                      onChange={(e) => {
                        setIncludePinReset(e.target.checked);
                        if (!e.target.checked) {
                          setEditPin('');
                          setEditConfirmPin('');
                        }
                      }}
                      className="w-4 h-4 rounded border-midnight-700 bg-midnight-950 text-gold-500 focus:ring-gold-500"
                    />
                    <span>Reset Login PIN (6+ Digits)</span>
                  </label>
                  {includePinReset && (
                    <button
                      type="button"
                      onClick={() => {
                        const generated = generateSixDigitPin();
                        setEditPin(generated);
                        setEditConfirmPin(generated);
                        setShowEditPin(true);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-midnight-950 border border-midnight-700 hover:border-gold-500/40 text-[11px] font-semibold text-gold-400 transition cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Wand2 className="w-3 h-3" />
                      <span>Generate 6-Digit PIN</span>
                    </button>
                  )}
                </div>

                {includePinReset && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                          New 6+ Digit PIN *
                        </label>
                        <div className="relative">
                          <input
                            required
                            type={showEditPin ? 'text' : 'password'}
                            inputMode="numeric"
                            minLength={6}
                            maxLength={12}
                            value={editPin}
                            onChange={(e) => setEditPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                            placeholder="••••••"
                            className="w-full bg-midnight-950 border border-midnight-700 rounded-lg pl-3 pr-9 py-2 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500 tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => setShowEditPin((prev) => !prev)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                            aria-label={showEditPin ? 'Hide PIN' : 'Show PIN'}
                          >
                            {showEditPin ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                          Confirm New PIN *
                        </label>
                        <input
                          required
                          type={showEditPin ? 'text' : 'password'}
                          inputMode="numeric"
                          minLength={6}
                          maxLength={12}
                          value={editConfirmPin}
                          onChange={(e) => setEditConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                          placeholder="••••••"
                          className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3 py-2 text-sm text-center font-black tracking-[0.35em] text-gold-400 focus:outline-none focus:ring-1 focus:ring-gold-500 tabular-nums"
                        />
                      </div>
                    </div>

                    {editingUser.id !== user?.id && (
                      <label className="flex items-start gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={editRequirePinChange}
                          onChange={(e) => setEditRequirePinChange(e.target.checked)}
                          className="w-3.5 h-3.5 mt-0.5 rounded border-midnight-700 bg-midnight-950 text-gold-500 focus:ring-gold-500"
                        />
                        <span>Require user to choose a personal secret PIN on their next sign-in</span>
                      </label>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-midnight-800">
                <button
                  type="button"
                  onClick={closeEditModal}
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-midnight-950 border border-midnight-800 text-slate-300 hover:text-white transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-gold-500 hover:bg-gold-400 text-midnight-950 transition disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {savingEdit && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {savingEdit
                      ? 'Saving...'
                      : includePinReset && !isAdmin
                        ? 'Reset PIN'
                        : includePinReset
                          ? 'Save & Reset PIN'
                          : 'Save Changes'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

