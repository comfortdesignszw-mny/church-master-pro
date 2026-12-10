import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import Dexie, { type Table } from 'dexie';
import {
  switchActiveDatabase,
  setOutboxChangeListener,
  getTenantDatabase,
  migrateLegacyDataIntoActiveDb
} from '@/db';
import { runCloudSync, type SyncStatusState } from '@/lib/sync';

export type UserRole = 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'standard';

export interface WorkspaceUser {
  id: string;
  tenantId: string;
  fullName: string;
  username: string;
  role: UserRole;
  profileImage?: string;
  phone?: string;
  email?: string;
  position?: string;
  isActive: boolean;
  mustChangePin?: boolean;
  createdAt: string;
}

export interface WorkspaceTenant {
  id: string;
  name: string;
  branch: string;
  district: string;
  province: string;
  phone: string;
  address: string;
  email: string;
  venue: string;
  logo: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface KnownWorkspaceMeta {
  tenantId: string;
  churchName: string;
  lastUsername: string;
  lastUsedAt: string;
}

export interface RolePermissions {
  canManageUsers: boolean;
  canManageChurchProfile: boolean;
  canWriteMembers: boolean;
  canWriteMemberAnalysis: boolean;
  canWriteEvents: boolean;
  canWriteAccounting: boolean;
  canWriteBibleStudy: boolean;
  canWipeDatabase: boolean;
  canRestoreBackup: boolean;
  roleLabel: string;
}

export function getRolePermissions(role: UserRole): RolePermissions {
  switch (role) {
    case 'admin':
      return {
        canManageUsers: true,
        canManageChurchProfile: true,
        canWriteMembers: true,
        canWriteMemberAnalysis: true,
        canWriteEvents: true,
        canWriteAccounting: true,
        canWriteBibleStudy: true,
        canWipeDatabase: true,
        canRestoreBackup: true,
        roleLabel: 'Church Admin'
      };
    case 'secretary':
      return {
        canManageUsers: true,
        canManageChurchProfile: true,
        canWriteMembers: true,
        canWriteMemberAnalysis: true,
        canWriteEvents: true,
        canWriteAccounting: false,
        canWriteBibleStudy: true,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Secretary'
      };
    case 'finance_secretary':
      return {
        canManageUsers: false,
        canManageChurchProfile: false,
        canWriteMembers: false,
        canWriteMemberAnalysis: true,
        canWriteEvents: true,
        canWriteAccounting: true,
        canWriteBibleStudy: false,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Finance Secretary'
      };
    case 'accountant':
      return {
        canManageUsers: false,
        canManageChurchProfile: false,
        canWriteMembers: false,
        canWriteMemberAnalysis: false,
        canWriteEvents: false,
        canWriteAccounting: true,
        canWriteBibleStudy: false,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Treasurer'
      };
    case 'standard':
    default:
      return {
        canManageUsers: false,
        canManageChurchProfile: false,
        canWriteMembers: false,
        canWriteMemberAnalysis: false,
        canWriteEvents: false,
        canWriteAccounting: false,
        canWriteBibleStudy: false,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Standard Member (Read-Only)'
      };
  }
}

interface OfflineAccountRecord {
  key: string; // `${tenantId}:${username}`
  tenantId: string;
  tenantName: string;
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  pinVerifier: string; // saltHex:hashHex
  updatedAt: string;
}

class OfflineAuthDatabase extends Dexie {
  offline_accounts!: Table<OfflineAccountRecord, string>;

  constructor() {
    super('ChurchMasterOfflineAuthDB');
    this.version(1).stores({
      offline_accounts: 'key, tenantId, username'
    });
  }
}

const offlineAuthDb = new OfflineAuthDatabase();

const KNOWN_WORKSPACES_KEY = 'cm_known_workspaces';
const ACTIVE_SESSION_KEY = 'cm_active_session';

interface StoredSession {
  user: WorkspaceUser;
  tenant: WorkspaceTenant;
  lastActiveAt: number;
}

function loadStoredSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.user && parsed.tenant && typeof parsed.lastActiveAt === 'number') {
      return parsed;
    }
  } catch {
    // safe ignore
  }
  return null;
}

function saveStoredSession(user: WorkspaceUser, tenant: WorkspaceTenant) {
  try {
    const lightTenant: WorkspaceTenant = {
      ...tenant,
      logo: tenant.logo && tenant.logo.length < 140000 ? tenant.logo : ''
    };
    const lightUser: WorkspaceUser = {
      ...user,
      profileImage: user.profileImage && user.profileImage.length < 140000 ? user.profileImage : ''
    };
    const session: StoredSession = {
      user: lightUser,
      tenant: lightTenant,
      lastActiveAt: Date.now()
    };
    localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));
  } catch {
    // safe ignore
  }
}

function clearStoredSession() {
  try {
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // safe ignore
  }
}

function loadKnownWorkspaces(): KnownWorkspaceMeta[] {
  try {
    const raw = localStorage.getItem(KNOWN_WORKSPACES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveKnownWorkspace(meta: KnownWorkspaceMeta): KnownWorkspaceMeta[] {
  const current = loadKnownWorkspaces().filter(w => w.tenantId !== meta.tenantId);
  const updated = [meta, ...current].slice(0, 12);
  localStorage.setItem(KNOWN_WORKSPACES_KEY, JSON.stringify(updated));
  return updated;
}

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function createOfflinePinVerifier(pin: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(pin), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 50000, hash: 'SHA-256' },
    key,
    256
  );
  return `${bytesToHex(salt)}:${bytesToHex(new Uint8Array(bits))}`;
}

async function verifyOfflinePinVerifier(pin: string, verifier: string): Promise<boolean> {
  const parts = verifier.split(':');
  if (parts.length !== 2) return false;
  try {
    const salt = hexToBytes(parts[0]);
    const expected = hexToBytes(parts[1]);
    const key = await crypto.subtle.importKey('raw', textEncoder.encode(pin), { name: 'PBKDF2' }, false, ['deriveBits']);
    const bits = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: salt as BufferSource, iterations: 50000, hash: 'SHA-256' }, key, 256)
    );
    if (bits.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}

let inMemoryBearerToken: string | null = null;

async function parseResponseJson<T = Record<string, any>>(
  res: Response
): Promise<{ data: T | null; rawText: string; isJson: boolean }> {
  const rawText = await res.text();
  if (!rawText) {
    return { data: null, rawText: '', isJson: false };
  }
  try {
    return { data: JSON.parse(rawText) as T, rawText, isJson: true };
  } catch {
    return { data: null, rawText, isJson: false };
  }
}

interface AuthContextValue {
  user: WorkspaceUser | null;
  tenant: WorkspaceTenant | null;
  permissions: RolePermissions;
  isAuthenticated: boolean;
  isOfflineSession: boolean;
  isLocalSandbox: boolean;
  isSessionExpired: boolean;
  needsServerReauth: boolean;
  markServerReauthNeeded: (needed?: boolean) => void;
  reverifyActiveSession: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  expiredSessionMeta: { tenantId: string; username: string; fullName: string } | null;
  knownWorkspaces: KnownWorkspaceMeta[];
  syncState: SyncStatusState;
  getAuthToken: () => string | null;
  createWorkspace: (params: {
    churchName: string;
    branch: string;
    district: string;
    province: string;
    venue: string;
    fullName: string;
    username: string;
    pin: string;
    customTenantId?: string;
    migrateLegacyData?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  loginToWorkspace: (params: {
    tenantId: string;
    username: string;
    pin: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  reauthenticateExpiredSession: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  enterLocalSandbox: () => void;
  logout: () => void;
  verifyActivePin: (pin: string) => Promise<boolean>;
  changeMyPin: (params: {
    action: 'change' | 'keep';
    currentPin?: string;
    newPin?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  updateActiveUserProfile: (partial: Partial<WorkspaceUser>) => void;
  updateActiveTenantProfile: (partial: Partial<WorkspaceTenant>) => void;
  syncNow: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const stored = loadStoredSession();
  const SIXTY_MINUTES_MS = 60 * 60 * 1000;
  const isExpired = stored ? (Date.now() - stored.lastActiveAt > SIXTY_MINUTES_MS) : false;

  const [user, setUser] = useState<WorkspaceUser | null>(isExpired ? null : (stored?.user || null));
  const [tenant, setTenant] = useState<WorkspaceTenant | null>(isExpired ? null : (stored?.tenant || null));
  const [isSessionExpired, setIsSessionExpired] = useState<boolean>(isExpired);
  const [expiredSessionMeta, setExpiredSessionMeta] = useState<{ tenantId: string; username: string; fullName: string } | null>(
    isExpired && stored ? { tenantId: stored.tenant.id, username: stored.user.username, fullName: stored.user.fullName } : null
  );

  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [isLocalSandbox, setIsLocalSandbox] = useState(() => Boolean(!isExpired && stored?.tenant?.id === 'LOCAL-SANDBOX'));
  const [needsServerReauth, setNeedsServerReauth] = useState(false);
  const [knownWorkspaces, setKnownWorkspaces] = useState<KnownWorkspaceMeta[]>(() => loadKnownWorkspaces());

  const [syncState, setSyncState] = useState<SyncStatusState>({
    status: 'idle',
    lastSyncedAt: null,
    pendingCount: 0,
    errorMessage: null
  });

  const userRef = useRef<WorkspaceUser | null>(user);
  const tenantRef = useRef<WorkspaceTenant | null>(tenant);
  userRef.current = user;
  tenantRef.current = tenant;

  const markServerReauthNeeded = useCallback((needed = true) => {
    if (needed) {
      inMemoryBearerToken = null;
    }
    setNeedsServerReauth(needed);
  }, []);

  // Initialize active DB & restore server session token from HttpOnly cookie if active session exists
  useEffect(() => {
    if (isExpired) {
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      }).catch(() => {});
      return;
    }

    if (stored) {
      if (stored.tenant.id === 'LOCAL-SANDBOX') {
        switchActiveDatabase(null);
      } else {
        switchActiveDatabase(stored.tenant.id);
        if (navigator.onLine) {
          fetch('/api/auth/me', {
            credentials: 'include',
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
              ...(inMemoryBearerToken ? { Authorization: `Bearer ${inMemoryBearerToken}` } : {})
            }
          })
            .then(async (res) => {
              if (res.status === 401) {
                inMemoryBearerToken = null;
                setNeedsServerReauth(true);
                return;
              }
              if (!res.ok) return;
              const { data } = await parseResponseJson(res);
              if (data?.token && data?.user && data?.tenant) {
                inMemoryBearerToken = data.token;
                setNeedsServerReauth(false);
                setUser(data.user);
                setTenant(data.tenant);
                userRef.current = data.user;
                tenantRef.current = data.tenant;
                saveStoredSession(data.user, data.tenant);
                setTimeout(() => {
                  void syncNow();
                }, 50);
              }
            })
            .catch(() => {});
        }
      }
    }
  }, []);

  // Continuously update lastActiveAt on user actions / visibility changes
  useEffect(() => {
    const updateActivity = () => {
      if (userRef.current && tenantRef.current) {
        saveStoredSession(userRef.current, tenantRef.current);
      }
    };

    window.addEventListener('mousemove', updateActivity);
    window.addEventListener('keydown', updateActivity);
    window.addEventListener('click', updateActivity);
    window.addEventListener('scroll', updateActivity);
    window.addEventListener('touchstart', updateActivity);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) updateActivity();
    });

    const interval = setInterval(updateActivity, 30000);

    return () => {
      window.removeEventListener('mousemove', updateActivity);
      window.removeEventListener('keydown', updateActivity);
      window.removeEventListener('click', updateActivity);
      window.removeEventListener('scroll', updateActivity);
      window.removeEventListener('touchstart', updateActivity);
      clearInterval(interval);
    };
  }, []);

  const getAuthToken = useCallback(() => inMemoryBearerToken, []);

  const refreshPendingCount = useCallback(async (tenantId?: string | null) => {
    try {
      const targetDb = getTenantDatabase(tenantId);
      const count = await targetDb.sync_outbox.count();
      const meta = await targetDb.sync_meta.get('lastSyncedAt');
      setSyncState(prev => ({
        ...prev,
        pendingCount: count,
        lastSyncedAt: meta?.value || prev.lastSyncedAt
      }));
    } catch {
      // safe ignore
    }
  }, []);

  const syncNow = useCallback(async () => {
    const activeTenant = tenantRef.current;
    if (!activeTenant || activeTenant.id === 'LOCAL-SANDBOX') {
      if (activeTenant) await refreshPendingCount(activeTenant.id);
      return;
    }
    const token = inMemoryBearerToken || '';
    if (!token && !navigator.onLine) {
      await refreshPendingCount(activeTenant.id);
      return;
    }

    if (!navigator.onLine) {
      setSyncState(prev => ({ ...prev, status: 'offline', errorMessage: 'Device is offline. Changes queued locally.' }));
      await refreshPendingCount(activeTenant.id);
      return;
    }

    setSyncState(prev => ({ ...prev, status: 'syncing', errorMessage: null }));
    const res = await runCloudSync({
      tenantId: activeTenant.id,
      token,
      onServerProfileUpdate: (serverTenant, serverUser) => {
        setTenant(serverTenant);
        setUser(serverUser);
        saveStoredSession(serverUser, serverTenant);
        setKnownWorkspaces(
          saveKnownWorkspace({
            tenantId: serverTenant.id,
            churchName: serverTenant.name,
            lastUsername: serverUser.username,
            lastUsedAt: new Date().toISOString()
          })
        );
      }
    });

    if (res.ok) {
      setNeedsServerReauth(false);
      setSyncState({
        status: 'synced',
        lastSyncedAt: res.serverTime || new Date().toISOString(),
        pendingCount: res.pendingCount,
        errorMessage: null
      });
    } else {
      if (res.error && (res.error.includes('401') || res.error.toLowerCase().includes('unauthorized'))) {
        inMemoryBearerToken = null;
        setNeedsServerReauth(true);
      }
      setSyncState(prev => ({
        status: navigator.onLine ? 'error' : 'offline',
        lastSyncedAt: prev.lastSyncedAt,
        pendingCount: res.pendingCount,
        errorMessage: res.error || 'Sync failed'
      }));
    }
  }, [refreshPendingCount]);

  useEffect(() => {
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    setOutboxChangeListener(() => {
      if (tenantRef.current) {
        void refreshPendingCount(tenantRef.current.id);
      }
      if (inMemoryBearerToken && tenantRef.current && navigator.onLine) {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          void syncNow();
        }, 600);
      }
    });

    return () => {
      setOutboxChangeListener(null);
      if (syncTimer) clearTimeout(syncTimer);
    };
  }, [refreshPendingCount, syncNow]);

  useEffect(() => {
    if (!tenant || !inMemoryBearerToken) return;

    const handleOnline = () => {
      void syncNow();
    };
    const handleOffline = () => {
      setSyncState(prev => ({ ...prev, status: 'offline' }));
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const interval = setInterval(() => {
      if (navigator.onLine && inMemoryBearerToken && tenantRef.current) {
        void syncNow();
      }
    }, 15000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearInterval(interval);
    };
  }, [tenant, syncNow]);

  const createWorkspace: AuthContextValue['createWorkspace'] = async (params) => {
    if (!navigator.onLine) {
      return { ok: false, error: 'Internet connection is required to register a new Church Workspace on the cloud server.' };
    }
    try {
      const res = await fetch('/api/auth/create-workspace', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({
          churchName: params.churchName,
          branch: params.branch,
          district: params.district,
          province: params.province,
          venue: params.venue,
          fullName: params.fullName,
          username: params.username,
          pin: params.pin,
          customTenantId: params.customTenantId
        })
      });

      const { data } = await parseResponseJson(res);
      if (!res.ok || !data?.token || !data?.tenant || !data?.user) {
        return {
          ok: false,
          error: data?.error || `Server error creating workspace (HTTP ${res.status})`
        };
      }

      inMemoryBearerToken = data.token;
      setNeedsServerReauth(false);
      const createdTenant = data.tenant as WorkspaceTenant;
      const createdUser = data.user as WorkspaceUser;

      const pinVerifier = await createOfflinePinVerifier(params.pin);
      await offlineAuthDb.offline_accounts.put({
        key: `${createdTenant.id}:${createdUser.username}`,
        tenantId: createdTenant.id,
        tenantName: createdTenant.name,
        userId: createdUser.id,
        username: createdUser.username,
        fullName: createdUser.fullName,
        role: createdUser.role,
        pinVerifier,
        updatedAt: new Date().toISOString()
      });

      switchActiveDatabase(createdTenant.id);

      if (params.migrateLegacyData) {
        await migrateLegacyDataIntoActiveDb(createdTenant.id);
      }

      setKnownWorkspaces(
        saveKnownWorkspace({
          tenantId: createdTenant.id,
          churchName: createdTenant.name,
          lastUsername: createdUser.username,
          lastUsedAt: new Date().toISOString()
        })
      );

      setIsLocalSandbox(false);
      setIsOfflineSession(false);
      setIsSessionExpired(false);
      setExpiredSessionMeta(null);
      setTenant(createdTenant);
      setUser(createdUser);
      tenantRef.current = createdTenant;
      userRef.current = createdUser;
      saveStoredSession(createdUser, createdTenant);

      await syncNow();
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error creating workspace' };
    }
  };

  const loginToWorkspace: AuthContextValue['loginToWorkspace'] = async ({ tenantId, username, pin }) => {
    const cleanTenantId = tenantId.trim().toUpperCase();
    const cleanUsername = username.trim().toLowerCase();
    const cleanPin = pin.trim();

    if (!cleanTenantId || !cleanUsername || !/^\d{4}$/.test(cleanPin)) {
      return { ok: false, error: 'Please enter a valid Workspace ID, username, and 4-digit PIN.' };
    }

    if (navigator.onLine) {
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            tenantId: cleanTenantId,
            username: cleanUsername,
            pin: cleanPin
          })
        });

        const { data, isJson } = await parseResponseJson(res);
        if (!res.ok) {
          if (res.status >= 500 && !isJson) {
            throw new Error(`Server temporarily unavailable (${res.status})`);
          }
          return {
            ok: false,
            error: data?.error || (res.status === 401 ? 'Invalid Workspace ID, username, or PIN.' : `Authentication failed (HTTP ${res.status})`)
          };
        }
        if (!data?.token || !data?.tenant || !data?.user) {
          return { ok: false, error: 'Invalid server authentication response.' };
        }

        inMemoryBearerToken = data.token;
        setNeedsServerReauth(false);
        const loggedTenant = data.tenant as WorkspaceTenant;
        const loggedUser = data.user as WorkspaceUser;

        const pinVerifier = await createOfflinePinVerifier(cleanPin);
        await offlineAuthDb.offline_accounts.put({
          key: `${loggedTenant.id}:${loggedUser.username}`,
          tenantId: loggedTenant.id,
          tenantName: loggedTenant.name,
          userId: loggedUser.id,
          username: loggedUser.username,
          fullName: loggedUser.fullName,
          role: loggedUser.role,
          pinVerifier,
          updatedAt: new Date().toISOString()
        });

        switchActiveDatabase(loggedTenant.id);
        setKnownWorkspaces(
          saveKnownWorkspace({
            tenantId: loggedTenant.id,
            churchName: loggedTenant.name,
            lastUsername: loggedUser.username,
            lastUsedAt: new Date().toISOString()
          })
        );

        setIsLocalSandbox(false);
        setIsOfflineSession(false);
        setIsSessionExpired(false);
        setExpiredSessionMeta(null);
        setTenant(loggedTenant);
        setUser(loggedUser);
        tenantRef.current = loggedTenant;
        userRef.current = loggedUser;
        saveStoredSession(loggedUser, loggedTenant);

        await syncNow();
        return { ok: true };
      } catch {
        // Fall through to offline check
      }
    }

    const offlineRecord = await offlineAuthDb.offline_accounts.get(`${cleanTenantId}:${cleanUsername}`);
    if (!offlineRecord) {
      return {
        ok: false,
        error: navigator.onLine
          ? 'Unable to reach server and no offline profile cached for this account.'
          : 'Device is offline and this account has not been signed into on this device before.'
      };
    }

    const validOffline = await verifyOfflinePinVerifier(cleanPin, offlineRecord.pinVerifier);
    if (!validOffline) {
      return { ok: false, error: 'Invalid 4-digit PIN.' };
    }

    inMemoryBearerToken = null;
    switchActiveDatabase(offlineRecord.tenantId);

    const activeDb = getTenantDatabase(offlineRecord.tenantId);
    const localChurch = await activeDb.settings_church.toCollection().last();

    const offlineTenant: WorkspaceTenant = {
      id: offlineRecord.tenantId,
      name: localChurch?.name || offlineRecord.tenantName,
      branch: localChurch?.branch || '',
      district: localChurch?.district || '',
      province: localChurch?.province || '',
      phone: localChurch?.phone || '',
      address: localChurch?.address || '',
      email: localChurch?.email || '',
      venue: localChurch?.venue || '',
      logo: localChurch?.logo || ''
    };

    const offlineUser: WorkspaceUser = {
      id: offlineRecord.userId,
      tenantId: offlineRecord.tenantId,
      fullName: offlineRecord.fullName,
      username: offlineRecord.username,
      role: offlineRecord.role,
      isActive: true,
      createdAt: offlineRecord.updatedAt
    };

    setIsLocalSandbox(false);
    setIsOfflineSession(true);
    setIsSessionExpired(false);
    setExpiredSessionMeta(null);
    setTenant(offlineTenant);
    setUser(offlineUser);
    tenantRef.current = offlineTenant;
    userRef.current = offlineUser;
    saveStoredSession(offlineUser, offlineTenant);
    setSyncState(prev => ({ ...prev, status: 'offline' }));
    await refreshPendingCount(offlineRecord.tenantId);

    return { ok: true };
  };

  const reauthenticateExpiredSession: AuthContextValue['reauthenticateExpiredSession'] = async (pin) => {
    if (!expiredSessionMeta) {
      return { ok: false, error: 'No expired session found.' };
    }
    const result = await loginToWorkspace({
      tenantId: expiredSessionMeta.tenantId,
      username: expiredSessionMeta.username,
      pin
    });
    return result;
  };

  const reverifyActiveSession: AuthContextValue['reverifyActiveSession'] = async (pin) => {
    const activeUser = userRef.current;
    const activeTenant = tenantRef.current;
    if (!activeUser || !activeTenant || activeTenant.id === 'LOCAL-SANDBOX') {
      return { ok: false, error: 'No cloud workspace session active.' };
    }
    const result = await loginToWorkspace({
      tenantId: activeTenant.id,
      username: activeUser.username,
      pin
    });
    if (result.ok) {
      setNeedsServerReauth(false);
    }
    return result;
  };

  const enterLocalSandbox = useCallback(() => {
    inMemoryBearerToken = null;
    switchActiveDatabase(null);
    setIsLocalSandbox(true);
    setIsOfflineSession(true);
    setIsSessionExpired(false);
    setExpiredSessionMeta(null);
    const sandboxTenant: WorkspaceTenant = {
      id: 'LOCAL-SANDBOX',
      name: 'Local Offline Sandbox',
      branch: 'Offline Mode',
      district: '',
      province: '',
      phone: '',
      address: '',
      email: '',
      venue: '',
      logo: ''
    };
    const sandboxUser: WorkspaceUser = {
      id: 'local-admin',
      tenantId: 'LOCAL-SANDBOX',
      fullName: 'Local Administrator',
      username: 'local',
      role: 'admin',
      isActive: true,
      createdAt: new Date().toISOString()
    };
    setTenant(sandboxTenant);
    setUser(sandboxUser);
    tenantRef.current = sandboxTenant;
    userRef.current = sandboxUser;
    saveStoredSession(sandboxUser, sandboxTenant);
    setSyncState({ status: 'offline', lastSyncedAt: null, pendingCount: 0, errorMessage: null });
  }, []);

  const logout = useCallback(() => {
    inMemoryBearerToken = null;
    clearStoredSession();
    fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    }).catch(() => {});
    setUser(null);
    setTenant(null);
    setIsOfflineSession(false);
    setIsLocalSandbox(false);
    setIsSessionExpired(false);
    setExpiredSessionMeta(null);
    userRef.current = null;
    tenantRef.current = null;
    setSyncState({ status: 'idle', lastSyncedAt: null, pendingCount: 0, errorMessage: null });
  }, []);

  const verifyActivePin = useCallback(async (pin: string): Promise<boolean> => {
    const activeUser = userRef.current;
    const activeTenant = tenantRef.current;
    if (!activeUser || !activeTenant) return false;
    if (!/^\d{4}$/.test(pin)) return false;

    if (navigator.onLine) {
      try {
        const res = await fetch('/api/auth/verify-pin', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(inMemoryBearerToken ? { Authorization: `Bearer ${inMemoryBearerToken}` } : {})
          },
          body: JSON.stringify({ pin })
        });
        if (res.ok) return true;
        if (res.status === 401) return false;
      } catch {
        // Fallback to offline verifier
      }
    }

    const offlineRecord = await offlineAuthDb.offline_accounts.get(`${activeTenant.id}:${activeUser.username}`);
    if (offlineRecord) {
      return verifyOfflinePinVerifier(pin, offlineRecord.pinVerifier);
    }
    return false;
  }, []);

  const changeMyPin: AuthContextValue['changeMyPin'] = useCallback(async ({ action, currentPin, newPin }) => {
    const activeUser = userRef.current;
    const activeTenant = tenantRef.current;
    if (!activeUser || !activeTenant) {
      return { ok: false, error: 'No active session found.' };
    }
    if (action === 'change' && !/^\d{4}$/.test(newPin || '')) {
      return { ok: false, error: 'New PIN must be exactly 4 numeric digits.' };
    }
    if (!navigator.onLine) {
      return { ok: false, error: 'Internet connection is required to update your server-synced PIN.' };
    }

    try {
      const res = await fetch('/api/auth/change-pin', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(inMemoryBearerToken ? { Authorization: `Bearer ${inMemoryBearerToken}` } : {})
        },
        body: JSON.stringify({ action, currentPin, newPin })
      });
      const { data } = await parseResponseJson(res);
      if (!res.ok) {
        if (res.status === 401) {
          setNeedsServerReauth(true);
        }
        return { ok: false, error: data?.error || `Failed to update PIN (HTTP ${res.status}).` };
      }

      const updatedUser = (data.user || { ...activeUser, mustChangePin: false }) as WorkspaceUser;

      if (action === 'change' && newPin) {
        const pinVerifier = await createOfflinePinVerifier(newPin);
        await offlineAuthDb.offline_accounts.put({
          key: `${activeTenant.id}:${activeUser.username}`,
          tenantId: activeTenant.id,
          tenantName: activeTenant.name,
          userId: updatedUser.id,
          username: updatedUser.username,
          fullName: updatedUser.fullName,
          role: updatedUser.role,
          pinVerifier,
          updatedAt: new Date().toISOString()
        });
      }

      setUser(updatedUser);
      userRef.current = updatedUser;
      saveStoredSession(updatedUser, activeTenant);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error updating PIN.' };
    }
  }, []);

  const updateActiveUserProfile = useCallback((partial: Partial<WorkspaceUser>) => {
    setUser(prev => {
      if (!prev) return prev;
      const next = { ...prev, ...partial };
      userRef.current = next;
      if (tenantRef.current) {
        saveStoredSession(next, tenantRef.current);
      }
      return next;
    });
  }, []);

  const updateActiveTenantProfile = useCallback((partial: Partial<WorkspaceTenant>) => {
    setTenant(prev => {
      if (!prev) return prev;
      const next = { ...prev, ...partial };
      tenantRef.current = next;
      if (userRef.current) {
        saveStoredSession(userRef.current, next);
      }
      return next;
    });
  }, []);

  const permissions = getRolePermissions(user?.role || 'standard');

  return (
    <AuthContext.Provider
      value={{
        user,
        tenant,
        permissions,
        isAuthenticated: Boolean(user && tenant && !isSessionExpired),
        isOfflineSession,
        isLocalSandbox,
        isSessionExpired,
        needsServerReauth,
        markServerReauthNeeded,
        reverifyActiveSession,
        expiredSessionMeta,
        knownWorkspaces,
        syncState,
        getAuthToken,
        createWorkspace,
        loginToWorkspace,
        reauthenticateExpiredSession,
        enterLocalSandbox,
        logout,
        verifyActivePin,
        changeMyPin,
        updateActiveUserProfile,
        updateActiveTenantProfile,
        syncNow
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
