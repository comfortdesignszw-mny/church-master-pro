import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import Dexie, { type PromiseExtended, type Table } from 'dexie';
import {
  OFFLINE_AUTH_DB_EXPECTED_STORES,
  consumePendingIndexedDbBackup,
  ensureCompatibleIndexedDbSchema
} from '@/lib/idbRepair';
import {
  switchActiveDatabase,
  deleteTenantDatabasePermanently,
  setApplyingRemoteSync,
  setOutboxChangeListener,
  getTenantDatabase,
  migrateLegacyDataIntoActiveDb,
  ensureDurableDeviceStorage,
  type ChurchNotice,
  type NoticeReply,
  type SyncTableName
} from '@/db';
import { fetchWithRetry } from '@/lib/api';
import { dispatchPushNotification } from '@/lib/notifications';
import {
  runCloudSync,
  SYNC_BROADCAST_CHANNEL,
  type SyncStatusState
} from '@/lib/sync';

export type UserRole = 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'welfare_officer' | 'standard';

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
  pinLength?: number | null;
  requiresPinUpgrade?: boolean;
  pinUpdatedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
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
  canWriteNotices: boolean;
  canWipeDatabase: boolean;
  canRestoreBackup: boolean;
  roleLabel: string;
}

export function getAllowedSyncTablesForRole(role: UserRole): SyncTableName[] {
  if (role === 'admin') {
    return [
      'settings_church',
      'settings_personal',
      'members',
      'events',
      'transactions',
      'bible_interactions',
      'study_notes',
      'study_topics',
      'reading_progress',
      'bible_versions',
      'church_notices',
      'notice_replies'
    ];
  }
  if (role === 'secretary') {
    return [
      'settings_church',
      'settings_personal',
      'members',
      'events',
      'bible_interactions',
      'study_notes',
      'study_topics',
      'reading_progress',
      'bible_versions',
      'church_notices',
      'notice_replies'
    ];
  }
  if (role === 'finance_secretary') {
    return ['settings_personal', 'events', 'transactions', 'bible_versions', 'church_notices', 'notice_replies'];
  }
  if (role === 'accountant') {
    return ['settings_personal', 'transactions', 'bible_versions', 'notice_replies'];
  }
  if (role === 'welfare_officer') {
    return ['settings_personal', 'transactions', 'bible_versions', 'church_notices', 'notice_replies'];
  }
  return ['settings_personal', 'bible_versions', 'notice_replies'];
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
        canWriteNotices: true,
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
        canWriteNotices: true,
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
        canWriteNotices: true,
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
        canWriteNotices: false,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Treasurer'
      };
    case 'welfare_officer':
      return {
        canManageUsers: false,
        canManageChurchProfile: false,
        canWriteMembers: false,
        canWriteMemberAnalysis: true,
        canWriteEvents: false,
        canWriteAccounting: true,
        canWriteBibleStudy: false,
        canWriteNotices: true,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Welfare Officer'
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
        canWriteNotices: false,
        canWipeDatabase: false,
        canRestoreBackup: false,
        roleLabel: 'Standard Member (Read-Only)'
      };
  }
}

const OFFLINE_ACCESS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const IDLE_AUTO_LOCK_MS = 5 * 60 * 1000;
const PIN_NEW_REGEX = /^\d{6,12}$/;
const PIN_VERIFY_REGEX = /^\d{4,12}$/;

interface OfflineAccountRecord {
  key: string; // `${tenantId}:${username}`
  tenantId: string;
  tenantName: string;
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  profileImage?: string;
  phone?: string;
  email?: string;
  position?: string;
  mustChangePin?: boolean;
  pinLength?: number | null;
  pinVerifier: string; // saltHex:hashHex
  lastServerContactAt?: string;
  updatedAt: string;
}

function isOfflineRecordExpired(record: OfflineAccountRecord, nowMs = Date.now()): boolean {
  const contactIso = record.lastServerContactAt || record.updatedAt;
  if (!contactIso) return true;
  const contactMs = Date.parse(contactIso);
  if (Number.isNaN(contactMs)) return true;
  return nowMs - contactMs > OFFLINE_ACCESS_MAX_AGE_MS;
}

class OfflineAuthDatabase extends Dexie {
  offline_accounts!: Table<OfflineAccountRecord, string>;

  constructor() {
    super('ChurchMasterOfflineAuthDB');
    this.version(1).stores({
      offline_accounts: 'key, tenantId, username'
    });
    this.version(2).stores({
      offline_accounts: 'key, tenantId, username'
    });

    this.on('ready', async () => {
      const backup = consumePendingIndexedDbBackup(this.name);
      if (!backup || !Array.isArray(backup.offline_accounts) || backup.offline_accounts.length === 0) return;
      try {
        const valid = (backup.offline_accounts as OfflineAccountRecord[]).filter(
          rec => rec && typeof rec.key === 'string' && rec.key.length > 0
        );
        if (valid.length > 0) {
          await this.offline_accounts.bulkPut(valid);
        }
      } catch {
        // safe ignore
      }
    });
  }

  private pendingOpenPromise: PromiseExtended<this> | null = null;

  override open(): PromiseExtended<this> {
    if (this.isOpen()) {
      return super.open() as PromiseExtended<this>;
    }
    if (this.pendingOpenPromise) {
      return this.pendingOpenPromise;
    }
    const run = async (): Promise<this> => {
      try {
        await ensureCompatibleIndexedDbSchema(this.name, OFFLINE_AUTH_DB_EXPECTED_STORES);
        try {
          return (await super.open()) as this;
        } catch (err: unknown) {
          const errObj = err as { name?: string; message?: string };
          const msg = String(errObj?.message || err || '');
          if (errObj?.name === 'UpgradeError' || msg.includes('changing primary key') || msg.includes('UpgradeError')) {
            await ensureCompatibleIndexedDbSchema(this.name, OFFLINE_AUTH_DB_EXPECTED_STORES, true);
            this.close({ disableAutoOpen: false });
            return (await super.open()) as this;
          }
          throw err;
        }
      } finally {
        this.pendingOpenPromise = null;
      }
    };
    this.pendingOpenPromise = Dexie.Promise.resolve(run()) as PromiseExtended<this>;
    return this.pendingOpenPromise;
  }
}

const offlineAuthDb = new OfflineAuthDatabase();

async function upsertOfflineAccountRecord(
  tenantObj: WorkspaceTenant,
  userObj: WorkspaceUser,
  pinVerifierOverride?: string,
  options?: { touchedServerContact?: boolean }
): Promise<void> {
  const key = `${tenantObj.id}:${userObj.username.toLowerCase()}`;
  const existing = await offlineAuthDb.offline_accounts.get(key);
  const pinVerifier = pinVerifierOverride || existing?.pinVerifier || '';
  if (!pinVerifier) return;
  const nowIso = new Date().toISOString();
  const lastServerContactAt =
    options?.touchedServerContact !== false
      ? nowIso
      : existing?.lastServerContactAt || existing?.updatedAt || nowIso;
  await offlineAuthDb.offline_accounts.put({
    key,
    tenantId: tenantObj.id,
    tenantName: tenantObj.name,
    userId: userObj.id,
    username: userObj.username.toLowerCase(),
    fullName: userObj.fullName,
    role: userObj.role,
    profileImage: userObj.profileImage ?? existing?.profileImage ?? '',
    phone: userObj.phone ?? existing?.phone ?? '',
    email: userObj.email ?? existing?.email ?? '',
    position: userObj.position ?? existing?.position ?? '',
    mustChangePin: Boolean(userObj.mustChangePin),
    pinLength: userObj.pinLength !== undefined ? userObj.pinLength : existing?.pinLength ?? null,
    pinVerifier,
    lastServerContactAt,
    updatedAt: nowIso
  });
}

export async function updateCachedOfflineAccountMetadata(
  tenantId: string,
  userPartial: {
    userId?: string;
    username: string;
    fullName?: string;
    role?: UserRole;
    profileImage?: string;
    phone?: string;
    email?: string;
    position?: string;
    mustChangePin?: boolean;
  }
): Promise<void> {
  try {
    const nextUsername = userPartial.username.toLowerCase();
    const targetKey = `${tenantId}:${nextUsername}`;
    let existing = await offlineAuthDb.offline_accounts.get(targetKey);
    if (!existing && userPartial.userId) {
      const tenantRecords = await offlineAuthDb.offline_accounts
        .where('tenantId')
        .equals(tenantId)
        .toArray();
      existing = tenantRecords.find((rec) => rec.userId === userPartial.userId);
    }
    if (!existing) return;

    if (existing.key !== targetKey) {
      await offlineAuthDb.offline_accounts.delete(existing.key);
    }

    await offlineAuthDb.offline_accounts.put({
      ...existing,
      key: targetKey,
      username: nextUsername,
      fullName: userPartial.fullName ?? existing.fullName,
      role: userPartial.role ?? existing.role,
      profileImage: userPartial.profileImage ?? existing.profileImage,
      phone: userPartial.phone ?? existing.phone,
      email: userPartial.email ?? existing.email,
      position: userPartial.position ?? existing.position,
      mustChangePin:
        userPartial.mustChangePin !== undefined ? Boolean(userPartial.mustChangePin) : existing.mustChangePin,
      updatedAt: new Date().toISOString()
    });
  } catch {
    // safe ignore
  }
}

async function isolateIndexedDbPersonalProfile(tenantId: string, activeUser: WorkspaceUser): Promise<void> {
  try {
    const targetDb = getTenantDatabase(tenantId);
    const activeRoleLabel = getRolePermissions(activeUser.role).roleLabel;
    const nowIso = new Date().toISOString();
    setApplyingRemoteSync(true);
    try {
      const allPersonal = await targetDb.settings_personal.toArray();
      let currentUserRowId: number | undefined;
      let currentUserSyncId = `personal-${activeUser.id}`;

      for (const row of allPersonal) {
        if (row.userId !== activeUser.id) {
          if (row.id !== undefined) {
            await targetDb.settings_personal.delete(row.id);
          }
        } else if (currentUserRowId === undefined && row.id !== undefined) {
          currentUserRowId = row.id;
          if (row.syncId) currentUserSyncId = row.syncId;
        }
      }

      const nextRecord = {
        syncId: currentUserSyncId,
        userId: activeUser.id,
        name: activeUser.fullName || activeUser.username,
        profileImage: activeUser.profileImage || '',
        phone: activeUser.phone || '',
        email: activeUser.email || '',
        position: activeUser.position || activeRoleLabel,
        updatedAt: activeUser.updatedAt || nowIso
      };

      if (currentUserRowId !== undefined) {
        await targetDb.settings_personal.update(currentUserRowId, nextRecord);
      } else {
        await targetDb.settings_personal.put(nextRecord);
      }
    } finally {
      setApplyingRemoteSync(false);
    }
  } catch {
    // safe ignore
  }
}

async function clearIndexedDbPersonalProfile(tenantId?: string | null): Promise<void> {
  try {
    const targetDb = getTenantDatabase(tenantId);
    setApplyingRemoteSync(true);
    try {
      await targetDb.settings_personal.clear();
    } finally {
      setApplyingRemoteSync(false);
    }
  } catch {
    // safe ignore
  }
}

const KNOWN_WORKSPACES_KEY = 'cm_known_workspaces';
const ACTIVE_SESSION_KEY = 'cm_active_session';

// Notice: role is intentionally stripped from localStorage persistence so a tampered
// localStorage payload can never grant elevated UI/sync permissions.
type StoredSessionUser = Omit<WorkspaceUser, 'role'> & { role?: never };

interface StoredSession {
  user: StoredSessionUser;
  tenant: WorkspaceTenant;
  lastActiveAt: number;
}

function loadStoredSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.user && parsed.tenant && typeof parsed.lastActiveAt === 'number') {
      const sanitizedUser: StoredSessionUser = {
        id: String(parsed.user.id || ''),
        tenantId: String(parsed.user.tenantId || parsed.tenant.id || ''),
        fullName: String(parsed.user.fullName || ''),
        username: String(parsed.user.username || ''),
        profileImage: typeof parsed.user.profileImage === 'string' ? parsed.user.profileImage : '',
        phone: typeof parsed.user.phone === 'string' ? parsed.user.phone : '',
        email: typeof parsed.user.email === 'string' ? parsed.user.email : '',
        position: typeof parsed.user.position === 'string' ? parsed.user.position : '',
        isActive: parsed.user.isActive !== false,
        mustChangePin: Boolean(parsed.user.mustChangePin),
        pinLength: typeof parsed.user.pinLength === 'number' ? parsed.user.pinLength : null,
        requiresPinUpgrade: Boolean(parsed.user.requiresPinUpgrade),
        pinUpdatedAt: typeof parsed.user.pinUpdatedAt === 'string' ? parsed.user.pinUpdatedAt : null,
        createdAt: String(parsed.user.createdAt || new Date().toISOString()),
        updatedAt: typeof parsed.user.updatedAt === 'string' ? parsed.user.updatedAt : undefined
      };
      if (!sanitizedUser.id || !sanitizedUser.username || !parsed.tenant.id) return null;
      return {
        user: sanitizedUser,
        tenant: parsed.tenant,
        lastActiveAt: parsed.lastActiveAt
      };
    }
  } catch {
    // safe ignore
  }
  return null;
}

function saveStoredSession(user: WorkspaceUser, tenant: WorkspaceTenant, lastActiveAtOverride?: number) {
  try {
    const lightTenant: WorkspaceTenant = {
      ...tenant,
      logo: tenant.logo && tenant.logo.length < 140000 ? tenant.logo : ''
    };
    const { role: _omittedRole, ...userWithoutRole } = user;
    const lightUser: StoredSessionUser = {
      ...userWithoutRole,
      profileImage: user.profileImage && user.profileImage.length < 140000 ? user.profileImage : ''
    };
    const session: StoredSession = {
      user: lightUser,
      tenant: lightTenant,
      lastActiveAt: typeof lastActiveAtOverride === 'number' ? lastActiveAtOverride : Date.now()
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

function removeKnownWorkspace(tenantId: string): KnownWorkspaceMeta[] {
  const updated = loadKnownWorkspaces().filter(w => w.tenantId !== tenantId);
  try {
    localStorage.setItem(KNOWN_WORKSPACES_KEY, JSON.stringify(updated));
  } catch {
    // safe ignore
  }
  return updated;
}

function clearTenantLocalStorageKeys(tenantId: string) {
  try {
    const exactKeys = [
      `cm_notices_seeded_${tenantId}`,
      `cm_directory_${tenantId}`,
      `cm_notifications_${tenantId}`,
      `cm_unified_daily_verse_${tenantId}`,
      `cm_idle_last_active_${tenantId}`
    ];
    for (const k of exactKeys) {
      localStorage.removeItem(k);
    }
    const prefixes = [
      `event_due_24h_${tenantId}_`,
      `event_due_today_${tenantId}_`,
      `birthday_reminded_${tenantId}_`,
      `bible_study_reminded_${tenantId}_`,
      `bible_study_pushed_${tenantId}_`
    ];
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && prefixes.some(p => k.startsWith(p))) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      localStorage.removeItem(k);
    }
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
  isIdleLocked: boolean;
  roleVerifiedFromServer: boolean;
  isSessionExpired: boolean;
  needsServerReauth: boolean;
  markServerReauthNeeded: (needed?: boolean) => void;
  reverifyActiveSession: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  unlockIdleSession: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  lockSessionNow: () => void;
  expiredSessionMeta: { tenantId: string; username: string; fullName: string; reason?: string } | null;
  knownWorkspaces: KnownWorkspaceMeta[];
  syncState: SyncStatusState;
  getAuthToken: () => string | null;
  getPendingUnsyncedCount: () => Promise<number>;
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
    tenantId?: string;
    churchName?: string;
    workspace?: string;
    username: string;
    pin: string;
  }) => Promise<{ ok: boolean; error?: string; requiresChurchName?: boolean }>;
  reauthenticateExpiredSession: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  enterLocalSandbox: () => void;
  logout: () => void;
  purgeDeviceAndLogout: () => Promise<void>;
  verifyActivePin: (pin: string) => Promise<boolean>;
  verifyActivePinDetailed: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  changeMyPin: (params: {
    action: 'change' | 'keep';
    currentPin?: string;
    newPin?: string;
  }) => Promise<{ ok: boolean; error?: string; needsReauth?: boolean }>;
  firstTimePinReset: (params: {
    tenantId?: string;
    churchName?: string;
    username: string;
    currentPin: string;
    newPin: string;
  }) => Promise<{ ok: boolean; error?: string; requiresChurchName?: boolean }>;
  updateActiveUserProfile: (partial: Partial<WorkspaceUser>) => void;
  updateActiveTenantProfile: (partial: Partial<WorkspaceTenant>) => void;
  applyUpdatedSelfSession: (
    updatedUser: WorkspaceUser,
    options?: { freshToken?: string; newPin?: string }
  ) => Promise<void>;
  syncNow: (options?: { forceFull?: boolean }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const stored = loadStoredSession();
  const isStoredSandbox = Boolean(stored?.tenant?.id === 'LOCAL-SANDBOX');
  const shouldLockOnReopen = Boolean(
    stored && !isStoredSandbox && Date.now() - stored.lastActiveAt >= IDLE_AUTO_LOCK_MS
  );

  // Boot non-sandbox sessions with 'standard' until server /api/auth/me (or IndexedDB when offline) verifies role.
  const [user, setUser] = useState<WorkspaceUser | null>(() =>
    stored
      ? {
          ...stored.user,
          role: isStoredSandbox ? 'admin' : 'standard'
        }
      : null
  );
  const [tenant, setTenant] = useState<WorkspaceTenant | null>(() => stored?.tenant || null);
  const [roleVerifiedFromServer, setRoleVerifiedFromServer] = useState<boolean>(() => isStoredSandbox);
  const [isIdleLocked, setIsIdleLocked] = useState<boolean>(() => shouldLockOnReopen);
  const [isSessionExpired, setIsSessionExpired] = useState<boolean>(false);
  const [expiredSessionMeta, setExpiredSessionMeta] = useState<{
    tenantId: string;
    username: string;
    fullName: string;
    reason?: string;
  } | null>(null);

  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [isLocalSandbox, setIsLocalSandbox] = useState(() => isStoredSandbox);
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

  const isIdleLockedRef = useRef(isIdleLocked);
  isIdleLockedRef.current = isIdleLocked;
  const lastInteractionRef = useRef<number>(stored?.lastActiveAt || Date.now());
  const needsServerReauthRef = useRef(needsServerReauth);
  needsServerReauthRef.current = needsServerReauth;
  const initialAuthCheckRef = useRef<Promise<void> | null>(null);

  const markServerReauthNeeded = useCallback((needed = true) => {
    if (needed) {
      inMemoryBearerToken = null;
    }
    setNeedsServerReauth(needed);
  }, []);

  const lockSessionNow = useCallback(() => {
    if (tenantRef.current && tenantRef.current.id !== 'LOCAL-SANDBOX') {
      setIsIdleLocked(true);
    }
  }, []);

  // Initialize active DB, request durable storage, enforce 7-day offline expiry, and verify server role/session
  useEffect(() => {
    void ensureDurableDeviceStorage();
    if (!stored) return;

    if (stored.tenant.id === 'LOCAL-SANDBOX') {
      switchActiveDatabase(null);
      return;
    }

    switchActiveDatabase(stored.tenant.id);
    const activeTenantId = stored.tenant.id;
    const storedUsername = stored.user.username.toLowerCase();

    void (async () => {
      try {
        const targetDb = getTenantDatabase(activeTenantId);
        const [count, meta] = await Promise.all([
          targetDb.sync_outbox.count(),
          targetDb.sync_meta.get('lastSyncedAt')
        ]);
        setSyncState(prev => ({
          ...prev,
          status: navigator.onLine ? prev.status : 'offline',
          pendingCount: count,
          lastSyncedAt: meta?.value || prev.lastSyncedAt,
          errorMessage: navigator.onLine ? prev.errorMessage : 'Device is offline. Changes queued locally.'
        }));
      } catch {
        // safe ignore
      }
    })();

    const applyOfflineRecordOrExpire = async () => {
      try {
        const offlineRec = await offlineAuthDb.offline_accounts.get(`${activeTenantId}:${storedUsername}`);
        if (!offlineRec || isOfflineRecordExpired(offlineRec)) {
          clearStoredSession();
          inMemoryBearerToken = null;
          setExpiredSessionMeta({
            tenantId: activeTenantId,
            username: stored.user.username,
            fullName: stored.user.fullName,
            reason: 'Offline access has expired after 7 days without connecting to the server. Connect to the internet and sign in again.'
          });
          setIsSessionExpired(true);
          setUser(null);
          setTenant(null);
          userRef.current = null;
          tenantRef.current = null;
          return false;
        }
        const hydratedUser: WorkspaceUser = {
          id: offlineRec.userId,
          tenantId: offlineRec.tenantId,
          fullName: offlineRec.fullName,
          username: offlineRec.username,
          role: offlineRec.role,
          profileImage: offlineRec.profileImage || '',
          phone: offlineRec.phone || '',
          email: offlineRec.email || '',
          position: offlineRec.position || '',
          mustChangePin: Boolean(offlineRec.mustChangePin),
          pinLength: offlineRec.pinLength ?? null,
          requiresPinUpgrade: offlineRec.pinLength !== undefined && offlineRec.pinLength !== null && offlineRec.pinLength < 6,
          isActive: true,
          createdAt: offlineRec.updatedAt
        };
        setIsOfflineSession(true);
        setRoleVerifiedFromServer(false);
        setUser(hydratedUser);
        userRef.current = hydratedUser;
        return true;
      } catch {
        return false;
      }
    };

    if (!navigator.onLine) {
      void applyOfflineRecordOrExpire();
      return;
    }

    let shouldSyncAfterAuth = false;
    const authPromise = (async () => {
      try {
        const res = await fetchWithRetry('/api/auth/me', {
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(inMemoryBearerToken ? { Authorization: `Bearer ${inMemoryBearerToken}` } : {})
          }
        }, { maxAttempts: 3, baseDelayMs: 500 });

        if (res.status === 401 || res.status === 403) {
          inMemoryBearerToken = null;
          setNeedsServerReauth(true);
          setRoleVerifiedFromServer(false);
          setSyncState(prev => ({
            ...prev,
            status: 'error',
            errorMessage: 'Tap to verify your PIN and resume cloud sync.'
          }));
          return;
        }
        if (!res.ok) {
          return;
        }

        const { data } = await parseResponseJson(res);
        if (data?.token && data?.user && data?.tenant) {
          inMemoryBearerToken = data.token;
          setNeedsServerReauth(false);
          setIsOfflineSession(false);
          setRoleVerifiedFromServer(true);
          setUser(data.user);
          setTenant(data.tenant);
          userRef.current = data.user;
          tenantRef.current = data.tenant;
          saveStoredSession(data.user, data.tenant, lastInteractionRef.current);
          void upsertOfflineAccountRecord(data.tenant, data.user, undefined, { touchedServerContact: true });
          void isolateIndexedDbPersonalProfile(data.tenant.id, data.user);
          shouldSyncAfterAuth = true;
        }
      } catch {
        // Network error only: enforce 7-day offline expiry and hydrate from IndexedDB (not localStorage role)
        await applyOfflineRecordOrExpire();
      } finally {
        if (initialAuthCheckRef.current === authPromise) {
          initialAuthCheckRef.current = null;
        }
        if (shouldSyncAfterAuth && !isIdleLockedRef.current) {
          setTimeout(() => {
            void syncNow({ forceFull: true });
          }, 25);
        }
      }
    })();

    initialAuthCheckRef.current = authPromise;
  }, []);

  // Track genuine user interaction & auto-lock after 5 minutes of inactivity
  useEffect(() => {
    const updateActivity = () => {
      if (isIdleLockedRef.current) return;
      const activeUser = userRef.current;
      const activeTenant = tenantRef.current;
      if (!activeUser || !activeTenant) return;
      const now = Date.now();
      // Check if waking up after sleeping past 5 min before recording activity
      if (activeTenant.id !== 'LOCAL-SANDBOX' && now - lastInteractionRef.current >= IDLE_AUTO_LOCK_MS) {
        setIsIdleLocked(true);
        return;
      }
      lastInteractionRef.current = now;
      saveStoredSession(activeUser, activeTenant, now);
    };

    const handleVisibilityActivity = () => {
      if (!document.hidden) {
        const activeTenant = tenantRef.current;
        if (activeTenant && activeTenant.id !== 'LOCAL-SANDBOX' && Date.now() - lastInteractionRef.current >= IDLE_AUTO_LOCK_MS) {
          setIsIdleLocked(true);
          return;
        }
        updateActivity();
      }
    };

    window.addEventListener('mousemove', updateActivity, { passive: true });
    window.addEventListener('keydown', updateActivity);
    window.addEventListener('click', updateActivity);
    window.addEventListener('scroll', updateActivity, { passive: true });
    window.addEventListener('touchstart', updateActivity, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityActivity);

    const idleCheckInterval = setInterval(() => {
      const activeTenant = tenantRef.current;
      if (!activeTenant || activeTenant.id === 'LOCAL-SANDBOX' || isIdleLockedRef.current) return;
      if (Date.now() - lastInteractionRef.current >= IDLE_AUTO_LOCK_MS) {
        setIsIdleLocked(true);
      }
    }, 5000);

    return () => {
      window.removeEventListener('mousemove', updateActivity);
      window.removeEventListener('keydown', updateActivity);
      window.removeEventListener('click', updateActivity);
      window.removeEventListener('scroll', updateActivity);
      window.removeEventListener('touchstart', updateActivity);
      document.removeEventListener('visibilitychange', handleVisibilityActivity);
      clearInterval(idleCheckInterval);
    };
  }, []);

  const getAuthToken = useCallback(() => inMemoryBearerToken, []);

  const getPendingUnsyncedCount = useCallback(async () => {
    try {
      const activeTenant = tenantRef.current;
      const targetDb = getTenantDatabase(
        activeTenant && activeTenant.id !== 'LOCAL-SANDBOX' ? activeTenant.id : null
      );
      return await targetDb.sync_outbox.count();
    } catch {
      return 0;
    }
  }, []);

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

  const handleNewRemoteNotices = useCallback((notices: ChurchNotice[]) => {
    const activeTenant = tenantRef.current;
    const activeUser = userRef.current;
    if (!activeTenant) return;
    const seedKey = `cm_notices_seeded_${activeTenant.id}`;
    const wasSeeded = localStorage.getItem(seedKey) === '1';
    if (!wasSeeded) {
      localStorage.setItem(seedKey, '1');
      return;
    }

    const myId = activeUser?.id || '';
    const myUsername = (activeUser?.username || '').toLowerCase();
    for (const notice of notices.slice(0, 5)) {
      const isTagged = notice.taggedUsers?.some(
        t => (t.userId && t.userId === myId) || (t.username && t.username.toLowerCase() === myUsername)
      );
      const preview = notice.body.length > 110 ? `${notice.body.slice(0, 107)}...` : notice.body;
      void dispatchPushNotification({
        tenantId: activeTenant.id,
        title: isTagged ? `Tagged in Notice: ${notice.heading}` : `Church Notice: ${notice.heading}`,
        body: `${notice.authorName}: ${preview}`,
        category: 'notice',
        route: '/notices',
        tag: `notice-push-${activeTenant.id}-${notice.syncId}`
      });
    }
  }, []);

  const handleNewRemoteReplies = useCallback((replies: NoticeReply[]) => {
    const activeTenant = tenantRef.current;
    const activeUser = userRef.current;
    if (!activeTenant || !activeUser) return;
    const seedKey = `cm_notices_seeded_${activeTenant.id}`;
    if (localStorage.getItem(seedKey) !== '1') return;

    const myId = activeUser.id;
    const myUsername = activeUser.username.toLowerCase();
    for (const reply of replies.slice(0, 5)) {
      if (reply.authorUserId === myId) continue;
      const isTagged = reply.taggedUsers?.some(
        t => (t.userId && t.userId === myId) || (t.username && t.username.toLowerCase() === myUsername)
      );
      if (!isTagged) continue;
      const preview = reply.body.length > 100 ? `${reply.body.slice(0, 97)}...` : reply.body;
      void dispatchPushNotification({
        tenantId: activeTenant.id,
        title: `${reply.authorName} mentioned you`,
        body: preview,
        category: 'notice',
        route: '/notices',
        tag: `notice-reply-tag-${activeTenant.id}-${reply.syncId}`
      });
    }
  }, []);

  const syncNow = useCallback(async (options?: { forceFull?: boolean }) => {
    if (initialAuthCheckRef.current) {
      try {
        await initialAuthCheckRef.current;
      } catch {
        // safe ignore
      }
    }

    const activeTenant = tenantRef.current;
    const activeUser = userRef.current;
    if (!activeTenant || activeTenant.id === 'LOCAL-SANDBOX') {
      if (activeTenant) await refreshPendingCount(activeTenant.id);
      return;
    }

    if (!navigator.onLine) {
      setSyncState(prev => ({ ...prev, status: 'offline', errorMessage: 'Device is offline. Changes queued locally.' }));
      await refreshPendingCount(activeTenant.id);
      return;
    }

    if (needsServerReauthRef.current && !inMemoryBearerToken && !options?.forceFull) {
      await refreshPendingCount(activeTenant.id);
      return;
    }

    const token = inMemoryBearerToken || '';
    const allowedTables = activeUser ? getAllowedSyncTablesForRole(activeUser.role) : undefined;
    const seedKey = `cm_notices_seeded_${activeTenant.id}`;

    setSyncState(prev => ({ ...prev, status: 'syncing', errorMessage: null }));
    const res = await runCloudSync({
      tenantId: activeTenant.id,
      token,
      forceFull: Boolean(options?.forceFull),
      allowedTables,
      currentUserId: activeUser?.id,
      isAdmin: activeUser?.role === 'admin',
      onNewRemoteNotices: handleNewRemoteNotices,
      onNewRemoteReplies: handleNewRemoteReplies,
      onServerProfileUpdate: (serverTenant, serverUser) => {
        setRoleVerifiedFromServer(true);
        setTenant(serverTenant);
        setUser(serverUser);
        tenantRef.current = serverTenant;
        userRef.current = serverUser;
        saveStoredSession(serverUser, serverTenant, lastInteractionRef.current);
        void upsertOfflineAccountRecord(serverTenant, serverUser, undefined, { touchedServerContact: true });
        void isolateIndexedDbPersonalProfile(serverTenant.id, serverUser);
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
      if (localStorage.getItem(seedKey) !== '1') {
        localStorage.setItem(seedKey, '1');
      }
      setIsOfflineSession(false);
      setNeedsServerReauth(false);
      setSyncState({
        status: 'synced',
        lastSyncedAt: res.serverTime || new Date().toISOString(),
        pendingCount: res.pendingCount,
        errorMessage: res.error || null
      });
    } else {
      const isAuthError = Boolean(
        res.error && (res.error.includes('401') || res.error.toLowerCase().includes('unauthorized'))
      );
      if (isAuthError) {
        inMemoryBearerToken = null;
        setNeedsServerReauth(true);
      }
      setSyncState(prev => ({
        status: navigator.onLine ? 'error' : 'offline',
        lastSyncedAt: prev.lastSyncedAt,
        pendingCount: res.pendingCount,
        errorMessage: isAuthError
          ? 'Tap to verify your PIN and resume cloud sync.'
          : res.error || 'Sync failed'
      }));
    }
  }, [refreshPendingCount, handleNewRemoteNotices, handleNewRemoteReplies]);

  // Push queued local mutations quickly (works via Bearer token OR HttpOnly cookie)
  useEffect(() => {
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    setOutboxChangeListener(() => {
      const activeTenant = tenantRef.current;
      if (!activeTenant || activeTenant.id === 'LOCAL-SANDBOX') return;
      void refreshPendingCount(activeTenant.id);
      if (navigator.onLine && !needsServerReauthRef.current) {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          void syncNow();
        }, 450);
      }
    });

    return () => {
      setOutboxChangeListener(null);
      if (syncTimer) clearTimeout(syncTimer);
    };
  }, [refreshPendingCount, syncNow]);

  // Multi-device live two-way sync: initial pull, 10s poll, online/focus/visibility, BroadcastChannel, and SSE
  useEffect(() => {
    if (!tenant || tenant.id === 'LOCAL-SANDBOX' || needsServerReauth) return;

    const tenantId = tenant.id;
    let sse: EventSource | null = null;
    let sseErrors = 0;
    let sseDebounce: ReturnType<typeof setTimeout> | null = null;
    let channel: BroadcastChannel | null = null;

    const triggerDebouncedSync = (delayMs = 250) => {
      if (!navigator.onLine || needsServerReauthRef.current) return;
      if (sseDebounce) clearTimeout(sseDebounce);
      sseDebounce = setTimeout(() => {
        void syncNow();
      }, delayMs);
    };

    const handleOnline = () => triggerDebouncedSync(150);
    const handleOffline = () => {
      setSyncState(prev => ({ ...prev, status: 'offline', errorMessage: 'Device is offline. Changes queued locally.' }));
    };
    const handleFocus = () => triggerDebouncedSync(200);
    const handleVisibility = () => {
      if (!document.hidden) triggerDebouncedSync(200);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    // Cross-tab instant synchronization within the same browser
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
        channel.onmessage = (event) => {
          if (event.data?.tenantId === tenantId) {
            triggerDebouncedSync(180);
          }
        };
      }
    } catch {
      channel = null;
    }

    // Opportunistic tenant-scoped SSE stream for near-instant multi-device updates
    try {
      if (typeof EventSource !== 'undefined' && navigator.onLine) {
        sse = new EventSource('/api/sync/stream', { withCredentials: true });
        sse.addEventListener('connected', () => {
          sseErrors = 0;
        });
        sse.addEventListener('sync', () => {
          triggerDebouncedSync(200);
        });
        sse.onerror = () => {
          sseErrors++;
          // Stop SSE cleanly when cookies are unavailable (e.g. embedded preview) or on stateless edge hosts
          if (sseErrors >= 2 && sse) {
            sse.close();
            sse = null;
          }
        };
      }
    } catch {
      sse = null;
    }

    const interval = setInterval(() => {
      if (navigator.onLine && !document.hidden && !needsServerReauthRef.current && tenantRef.current?.id === tenantId) {
        void syncNow();
      }
    }, 10000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearInterval(interval);
      if (sseDebounce) clearTimeout(sseDebounce);
      if (sse) sse.close();
      if (channel) channel.close();
    };
  }, [tenant?.id, needsServerReauth, syncNow]);

  const createWorkspace: AuthContextValue['createWorkspace'] = async (params) => {
    if (!PIN_NEW_REGEX.test(params.pin.trim())) {
      return { ok: false, error: 'Administrator PIN must be 6 to 12 numeric digits.' };
    }
    if (!navigator.onLine) {
      return { ok: false, error: 'Internet connection is required to register a new Church Workspace on the cloud server.' };
    }
    try {
      const res = await fetchWithRetry('/api/auth/create-workspace', {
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
          pin: params.pin.trim(),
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
      setRoleVerifiedFromServer(true);
      const createdTenant = data.tenant as WorkspaceTenant;
      const createdUser = data.user as WorkspaceUser;

      const pinVerifier = await createOfflinePinVerifier(params.pin.trim());
      await upsertOfflineAccountRecord(createdTenant, createdUser, pinVerifier, { touchedServerContact: true });

      switchActiveDatabase(createdTenant.id);
      await isolateIndexedDbPersonalProfile(createdTenant.id, createdUser);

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

      lastInteractionRef.current = Date.now();
      setIsIdleLocked(false);
      setIsLocalSandbox(false);
      setIsOfflineSession(false);
      setIsSessionExpired(false);
      setExpiredSessionMeta(null);
      setTenant(createdTenant);
      setUser(createdUser);
      tenantRef.current = createdTenant;
      userRef.current = createdUser;
      saveStoredSession(createdUser, createdTenant, lastInteractionRef.current);

      await syncNow();
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error creating workspace' };
    }
  };

  const loginToWorkspace: AuthContextValue['loginToWorkspace'] = async ({ tenantId, churchName, workspace, username, pin }) => {
    const cleanTenantId = String(tenantId || '').trim().toUpperCase();
    const cleanChurchQuery = String(churchName ?? workspace ?? '').trim();
    const cleanUsername = username.trim().toLowerCase();
    const cleanPin = pin.trim();

    if (!cleanUsername || !PIN_VERIFY_REGEX.test(cleanPin)) {
      return { ok: false, error: 'Please enter a valid username and secret PIN (at least 6 digits, or 4 digits for legacy accounts).' };
    }

    if (navigator.onLine) {
      let res: Response;
      try {
        res = await fetchWithRetry('/api/auth/login', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            tenantId: cleanTenantId || undefined,
            churchName: cleanChurchQuery || undefined,
            username: cleanUsername,
            pin: cleanPin
          })
        });
      } catch {
        // Pure network failure (e.g. fetch threw): allow offline fallback check below
        res = null as unknown as Response;
      }

      if (res) {
        // Any HTTP response (200, 401, 403, 429, 500, 503...) MUST NOT fall back to offline verification.
        const { data } = await parseResponseJson(res);
        if (!res.ok) {
          return {
            ok: false,
            error:
              data?.error ||
              (res.status === 401
                ? 'Invalid username, church name, or PIN.'
                : res.status === 429
                  ? 'Too many sign-in attempts. Please wait and try again later.'
                  : `Authentication failed (HTTP ${res.status}).`),
            requiresChurchName: Boolean(data?.requiresChurchName)
          };
        }
        if (!data?.token || !data?.tenant || !data?.user) {
          return { ok: false, error: 'Invalid server authentication response.' };
        }

        inMemoryBearerToken = data.token;
        setNeedsServerReauth(false);
        setRoleVerifiedFromServer(true);
        const loggedTenant = data.tenant as WorkspaceTenant;
        const loggedUser = data.user as WorkspaceUser;

        const pinVerifier = await createOfflinePinVerifier(cleanPin);
        await upsertOfflineAccountRecord(loggedTenant, loggedUser, pinVerifier, { touchedServerContact: true });

        switchActiveDatabase(loggedTenant.id);
        await isolateIndexedDbPersonalProfile(loggedTenant.id, loggedUser);
        setKnownWorkspaces(
          saveKnownWorkspace({
            tenantId: loggedTenant.id,
            churchName: loggedTenant.name,
            lastUsername: loggedUser.username,
            lastUsedAt: new Date().toISOString()
          })
        );

        lastInteractionRef.current = Date.now();
        setIsIdleLocked(false);
        setIsLocalSandbox(false);
        setIsOfflineSession(false);
        setIsSessionExpired(false);
        setExpiredSessionMeta(null);
        setTenant(loggedTenant);
        setUser(loggedUser);
        tenantRef.current = loggedTenant;
        userRef.current = loggedUser;
        saveStoredSession(loggedUser, loggedTenant, lastInteractionRef.current);

        await syncNow({ forceFull: true });
        return { ok: true };
      }
    }

    // Offline authentication fallback (triggered ONLY when navigator is offline or network fetch failed)
    let candidateOfflineAccounts = await offlineAuthDb.offline_accounts
      .where('username')
      .equals(cleanUsername)
      .toArray();

    const workspaceFilter = cleanTenantId || cleanChurchQuery;
    if (workspaceFilter) {
      const upperFilter = workspaceFilter.toUpperCase();
      const lowerFilter = workspaceFilter.replace(/\s+/g, ' ').trim().toLowerCase();
      const exactFiltered = candidateOfflineAccounts.filter(
        (rec) =>
          rec.tenantId.toUpperCase() === upperFilter ||
          rec.tenantName.replace(/\s+/g, ' ').trim().toLowerCase() === lowerFilter
      );
      candidateOfflineAccounts =
        exactFiltered.length > 0
          ? exactFiltered
          : candidateOfflineAccounts.filter((rec) =>
              rec.tenantName.replace(/\s+/g, ' ').trim().toLowerCase().includes(lowerFilter)
            );
    }

    if (candidateOfflineAccounts.length === 0) {
      return {
        ok: false,
        error: navigator.onLine
          ? 'Unable to reach server and no offline profile cached for this account.'
          : 'Device is offline and this account has not been signed into on this device before.'
      };
    }

    const activeOfflineCandidates = candidateOfflineAccounts.filter((rec) => !isOfflineRecordExpired(rec));
    if (activeOfflineCandidates.length === 0) {
      return {
        ok: false,
        error: 'Offline access expired after 7 days without contacting the server. Connect to the internet to sign in again.'
      };
    }

    const verifiedOffline: OfflineAccountRecord[] = [];
    for (const rec of activeOfflineCandidates) {
      if (await verifyOfflinePinVerifier(cleanPin, rec.pinVerifier)) {
        verifiedOffline.push(rec);
      }
    }

    if (verifiedOffline.length === 0) {
      return { ok: false, error: 'Invalid secret PIN.' };
    }

    if (verifiedOffline.length > 1) {
      return {
        ok: false,
        requiresChurchName: true,
        error: 'Multiple cached churches match this username and PIN. Please enter your Church Name above.'
      };
    }

    const offlineRecord = verifiedOffline[0];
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
      profileImage: offlineRecord.profileImage || '',
      phone: offlineRecord.phone || '',
      email: offlineRecord.email || '',
      position: offlineRecord.position || '',
      mustChangePin: Boolean(offlineRecord.mustChangePin),
      pinLength: offlineRecord.pinLength ?? null,
      requiresPinUpgrade: offlineRecord.pinLength !== undefined && offlineRecord.pinLength !== null && offlineRecord.pinLength < 6,
      isActive: true,
      createdAt: offlineRecord.updatedAt
    };

    await isolateIndexedDbPersonalProfile(offlineRecord.tenantId, offlineUser);

    lastInteractionRef.current = Date.now();
    setIsIdleLocked(false);
    setRoleVerifiedFromServer(false);
    setIsLocalSandbox(false);
    setIsOfflineSession(true);
    setIsSessionExpired(false);
    setExpiredSessionMeta(null);
    setTenant(offlineTenant);
    setUser(offlineUser);
    tenantRef.current = offlineTenant;
    userRef.current = offlineUser;
    saveStoredSession(offlineUser, offlineTenant, lastInteractionRef.current);
    setSyncState(prev => ({ ...prev, status: 'offline' }));
    await refreshPendingCount(offlineRecord.tenantId);

    return { ok: true };
  };

  const reauthenticateExpiredSession: AuthContextValue['reauthenticateExpiredSession'] = async (pin) => {
    if (!expiredSessionMeta) {
      return { ok: false, error: 'No expired session found.' };
    }
    return loginToWorkspace({
      tenantId: expiredSessionMeta.tenantId,
      username: expiredSessionMeta.username,
      pin
    });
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
    lastInteractionRef.current = Date.now();
    setIsIdleLocked(false);
    setRoleVerifiedFromServer(true);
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
    saveStoredSession(sandboxUser, sandboxTenant, lastInteractionRef.current);
    setSyncState({ status: 'offline', lastSyncedAt: null, pendingCount: 0, errorMessage: null });
  }, []);

  const logout = useCallback(() => {
    const prevTenantId = tenantRef.current?.id;
    inMemoryBearerToken = null;
    clearStoredSession();
    void clearIndexedDbPersonalProfile(prevTenantId);
    fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    }).catch(() => {});
    setUser(null);
    setTenant(null);
    setIsIdleLocked(false);
    setRoleVerifiedFromServer(false);
    setIsOfflineSession(false);
    setIsLocalSandbox(false);
    setNeedsServerReauth(false);
    setIsSessionExpired(false);
    setExpiredSessionMeta(null);
    userRef.current = null;
    tenantRef.current = null;
    setSyncState({ status: 'idle', lastSyncedAt: null, pendingCount: 0, errorMessage: null });
  }, []);

  const purgeDeviceAndLogout = useCallback(async () => {
    const activeTenantId = tenantRef.current?.id;
    inMemoryBearerToken = null;
    clearStoredSession();

    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      });
    } catch {
      // safe ignore
    }

    if (activeTenantId && activeTenantId !== 'LOCAL-SANDBOX') {
      try {
        await deleteTenantDatabasePermanently(activeTenantId);
      } catch {
        // safe ignore
      }
      try {
        const offlineRows = await offlineAuthDb.offline_accounts
          .where('tenantId')
          .equals(activeTenantId)
          .toArray();
        for (const rec of offlineRows) {
          await offlineAuthDb.offline_accounts.delete(rec.key);
        }
      } catch {
        // safe ignore
      }
      setKnownWorkspaces(removeKnownWorkspace(activeTenantId));
      clearTenantLocalStorageKeys(activeTenantId);
    } else {
      try {
        await deleteTenantDatabasePermanently(null);
      } catch {
        // safe ignore
      }
      clearTenantLocalStorageKeys('local');
    }

    setUser(null);
    setTenant(null);
    setIsIdleLocked(false);
    setRoleVerifiedFromServer(false);
    setIsOfflineSession(false);
    setIsLocalSandbox(false);
    setNeedsServerReauth(false);
    setIsSessionExpired(false);
    setExpiredSessionMeta(null);
    userRef.current = null;
    tenantRef.current = null;
    setSyncState({ status: 'idle', lastSyncedAt: null, pendingCount: 0, errorMessage: null });
  }, []);

  const verifyActivePinDetailed = useCallback(async (pin: string): Promise<{ ok: boolean; error?: string }> => {
    const activeUser = userRef.current;
    const activeTenant = tenantRef.current;
    const cleanPin = pin.trim();
    if (!activeUser || !activeTenant) {
      return { ok: false, error: 'No active account found.' };
    }
    if (!PIN_VERIFY_REGEX.test(cleanPin)) {
      return { ok: false, error: 'Enter your secret PIN (6–12 digits, or 4 digits for legacy accounts).' };
    }

    if (activeTenant.id === 'LOCAL-SANDBOX') {
      return { ok: true };
    }

    if (navigator.onLine) {
      let res: Response | null = null;
      try {
        res = await fetchWithRetry('/api/auth/verify-pin', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(inMemoryBearerToken ? { Authorization: `Bearer ${inMemoryBearerToken}` } : {})
          },
          body: JSON.stringify({ pin: cleanPin })
        }, { maxAttempts: 3, baseDelayMs: 450 });
      } catch {
        // Pure network failure: allow offline verification below
        res = null;
      }

      if (res) {
        const { data } = await parseResponseJson(res);
        // Any HTTP response MUST NOT fall back to offline verification.
        if (res.ok) {
          if (data?.user && data?.tenant) {
            setRoleVerifiedFromServer(true);
            setUser(data.user);
            setTenant(data.tenant);
            userRef.current = data.user;
            tenantRef.current = data.tenant;
            const verifier = await createOfflinePinVerifier(cleanPin);
            await upsertOfflineAccountRecord(data.tenant, data.user, verifier, { touchedServerContact: true });
            saveStoredSession(data.user, data.tenant, Date.now());
          } else {
            const verifier = await createOfflinePinVerifier(cleanPin);
            await upsertOfflineAccountRecord(activeTenant, activeUser, verifier, { touchedServerContact: true });
          }
          setIsOfflineSession(false);
          setNeedsServerReauth(false);
          return { ok: true };
        }
        // If bearer/cookie expired while server responded 401 on verify-pin, try /api/auth/login strictly online
        if (res.status === 401) {
          return { ok: false, error: data?.error || 'Incorrect PIN.' };
        }
        return {
          ok: false,
          error:
            data?.error ||
            (res.status === 429
              ? 'Too many PIN verification attempts. Please wait and try again.'
              : `Verification failed (HTTP ${res.status}).`)
        };
      }
    }

    // Offline fallback ONLY on network failure / offline device, respecting 7-day offline expiry
    const offlineRecord = await offlineAuthDb.offline_accounts.get(
      `${activeTenant.id}:${activeUser.username.toLowerCase()}`
    );
    if (!offlineRecord) {
      return { ok: false, error: 'Offline PIN profile not found. Please connect to the internet to verify.' };
    }
    if (isOfflineRecordExpired(offlineRecord)) {
      return {
        ok: false,
        error: 'Offline access expired after 7 days without contacting the server. Connect online to verify.'
      };
    }
    const matched = await verifyOfflinePinVerifier(cleanPin, offlineRecord.pinVerifier);
    if (!matched) {
      return { ok: false, error: 'Incorrect PIN.' };
    }
    return { ok: true };
  }, []);

  const verifyActivePin = useCallback(async (pin: string): Promise<boolean> => {
    const res = await verifyActivePinDetailed(pin);
    return res.ok;
  }, [verifyActivePinDetailed]);

  const unlockIdleSession: AuthContextValue['unlockIdleSession'] = useCallback(async (pin: string) => {
    const activeUser = userRef.current;
    const activeTenant = tenantRef.current;
    if (!activeUser || !activeTenant) {
      return { ok: false, error: 'No active workspace session.' };
    }

    // First verify against server (or login if bearer expired), falling back offline ONLY on network failure
    if (navigator.onLine) {
      if (inMemoryBearerToken) {
        const res = await verifyActivePinDetailed(pin);
        if (res.ok) {
          lastInteractionRef.current = Date.now();
          saveStoredSession(userRef.current || activeUser, tenantRef.current || activeTenant, lastInteractionRef.current);
          setIsIdleLocked(false);
          return { ok: true };
        }
        return res;
      }
      // No in-memory token after tab reopen: authenticate directly with server or offline network fallback
      const loginRes = await loginToWorkspace({
        tenantId: activeTenant.id,
        username: activeUser.username,
        pin
      });
      if (loginRes.ok) {
        lastInteractionRef.current = Date.now();
        setIsIdleLocked(false);
      }
      return loginRes;
    }

    const offlineCheck = await verifyActivePinDetailed(pin);
    if (offlineCheck.ok) {
      lastInteractionRef.current = Date.now();
      saveStoredSession(activeUser, activeTenant, lastInteractionRef.current);
      setIsIdleLocked(false);
    }
    return offlineCheck;
  }, [verifyActivePinDetailed]);

  const firstTimePinReset: AuthContextValue['firstTimePinReset'] = useCallback(async ({
    tenantId,
    churchName,
    username,
    currentPin,
    newPin
  }) => {
    const cleanTenantId = String(tenantId || '').trim().toUpperCase();
    const cleanChurchQuery = String(churchName || '').trim();
    const cleanUsername = username.trim().toLowerCase();
    const cleanCurrentPin = currentPin.trim();
    const cleanNewPin = newPin.trim();

    if (!cleanUsername || !PIN_VERIFY_REGEX.test(cleanCurrentPin)) {
      return { ok: false, error: 'Please enter a valid username and your current PIN.' };
    }
    if (!PIN_NEW_REGEX.test(cleanNewPin)) {
      return { ok: false, error: 'New PIN must be 6 to 12 numeric digits.' };
    }
    if (!navigator.onLine) {
      return { ok: false, error: 'Internet connection is required to persist your PIN reset to the server.' };
    }

    try {
      const res = await fetchWithRetry('/api/auth/first-time-pin-reset', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({
          tenantId: cleanTenantId || undefined,
          churchName: cleanChurchQuery || undefined,
          username: cleanUsername,
          currentPin: cleanCurrentPin,
          newPin: cleanNewPin
        })
      }, { maxAttempts: 4, baseDelayMs: 650 });

      const { data } = await parseResponseJson(res);
      if (!res.ok) {
        return {
          ok: false,
          error:
            data?.error ||
            (res.status === 503
              ? 'Server is temporarily busy updating your PIN. Please retry in a few seconds.'
              : `Failed to update PIN (HTTP ${res.status}).`),
          requiresChurchName: Boolean(data?.requiresChurchName)
        };
      }

      if (!data?.token || !data?.tenant || !data?.user) {
        return { ok: false, error: 'Unexpected server response while updating PIN.' };
      }

      inMemoryBearerToken = data.token;
      setNeedsServerReauth(false);
      setRoleVerifiedFromServer(true);
      const updatedTenant = data.tenant as WorkspaceTenant;
      const updatedUser = data.user as WorkspaceUser;

      const pinVerifier = await createOfflinePinVerifier(cleanNewPin);
      await upsertOfflineAccountRecord(updatedTenant, updatedUser, pinVerifier, { touchedServerContact: true });

      switchActiveDatabase(updatedTenant.id);
      await isolateIndexedDbPersonalProfile(updatedTenant.id, updatedUser);
      setKnownWorkspaces(
        saveKnownWorkspace({
          tenantId: updatedTenant.id,
          churchName: updatedTenant.name,
          lastUsername: updatedUser.username,
          lastUsedAt: new Date().toISOString()
        })
      );

      lastInteractionRef.current = Date.now();
      setIsIdleLocked(false);
      setIsLocalSandbox(false);
      setIsOfflineSession(false);
      setIsSessionExpired(false);
      setExpiredSessionMeta(null);
      setTenant(updatedTenant);
      setUser(updatedUser);
      tenantRef.current = updatedTenant;
      userRef.current = updatedUser;
      saveStoredSession(updatedUser, updatedTenant, lastInteractionRef.current);

      await syncNow({ forceFull: true });
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error updating PIN.' };
    }
  }, [syncNow]);

  const changeMyPin: AuthContextValue['changeMyPin'] = useCallback(async ({ action, currentPin, newPin }) => {
    const activeUser = userRef.current;
    const activeTenant = tenantRef.current;
    if (!activeUser || !activeTenant) {
      return { ok: false, error: 'No active session found.' };
    }
    if (action === 'change' && !PIN_NEW_REGEX.test((newPin || '').trim())) {
      return { ok: false, error: 'New PIN must be 6 to 12 numeric digits.' };
    }
    if (!navigator.onLine) {
      return { ok: false, error: 'Internet connection is required to update your server-synced PIN.' };
    }

    try {
      const res = await fetchWithRetry('/api/auth/change-pin', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(inMemoryBearerToken ? { Authorization: `Bearer ${inMemoryBearerToken}` } : {})
        },
        body: JSON.stringify({ action, currentPin: currentPin?.trim(), newPin: newPin?.trim() })
      }, { maxAttempts: 4, baseDelayMs: 650 });

      const { data } = await parseResponseJson(res);
      if (!res.ok) {
        if (res.status === 401 && action === 'change' && currentPin && PIN_VERIFY_REGEX.test(currentPin.trim()) && newPin) {
          const recovered = await firstTimePinReset({
            tenantId: activeTenant.id,
            username: activeUser.username,
            currentPin: currentPin.trim(),
            newPin: newPin.trim()
          });
          if (recovered.ok) return { ok: true };
          return { ok: false, error: recovered.error || 'Could not verify current PIN.' };
        }
        if (res.status === 401) {
          setNeedsServerReauth(true);
          return {
            ok: false,
            needsReauth: true,
            error: data?.error || 'Session verification expired. Enter your current PIN below to complete your PIN reset.'
          };
        }
        return {
          ok: false,
          error:
            data?.error ||
            (res.status === 503
              ? 'Server is temporarily busy updating your PIN. Please retry in a few seconds.'
              : `Failed to update PIN (HTTP ${res.status}).`)
        };
      }

      if (data?.token) {
        inMemoryBearerToken = data.token;
      }
      setNeedsServerReauth(false);
      setRoleVerifiedFromServer(true);
      const updatedUser = (data?.user || { ...activeUser, mustChangePin: false }) as WorkspaceUser;

      if (action === 'change' && newPin) {
        const pinVerifier = await createOfflinePinVerifier(newPin.trim());
        await upsertOfflineAccountRecord(activeTenant, updatedUser, pinVerifier, { touchedServerContact: true });
      } else {
        await upsertOfflineAccountRecord(activeTenant, updatedUser, undefined, { touchedServerContact: true });
      }

      setUser(updatedUser);
      userRef.current = updatedUser;
      saveStoredSession(updatedUser, activeTenant, lastInteractionRef.current);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Network error updating PIN.' };
    }
  }, [firstTimePinReset]);

  const updateActiveUserProfile = useCallback((partial: Partial<WorkspaceUser>) => {
    setUser(prev => {
      if (!prev) return prev;
      const next = { ...prev, ...partial };
      userRef.current = next;
      if (tenantRef.current) {
        saveStoredSession(next, tenantRef.current, lastInteractionRef.current);
        void upsertOfflineAccountRecord(tenantRef.current, next, undefined, { touchedServerContact: false });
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
        saveStoredSession(userRef.current, next, lastInteractionRef.current);
      }
      return next;
    });
  }, []);

  const applyUpdatedSelfSession = useCallback<AuthContextValue['applyUpdatedSelfSession']>(
    async (updatedUser, options) => {
      const activeTenant = tenantRef.current;
      if (!activeTenant) return;
      if (options?.freshToken) {
        inMemoryBearerToken = options.freshToken;
      }
      setRoleVerifiedFromServer(true);
      setUser(updatedUser);
      userRef.current = updatedUser;
      saveStoredSession(updatedUser, activeTenant, lastInteractionRef.current);

      await updateCachedOfflineAccountMetadata(activeTenant.id, {
        userId: updatedUser.id,
        username: updatedUser.username,
        fullName: updatedUser.fullName,
        role: updatedUser.role,
        profileImage: updatedUser.profileImage,
        phone: updatedUser.phone,
        email: updatedUser.email,
        position: updatedUser.position,
        mustChangePin: updatedUser.mustChangePin
      });

      if (options?.newPin && PIN_NEW_REGEX.test(options.newPin.trim())) {
        const pinVerifier = await createOfflinePinVerifier(options.newPin.trim());
        await upsertOfflineAccountRecord(activeTenant, updatedUser, pinVerifier, { touchedServerContact: true });
      }

      await isolateIndexedDbPersonalProfile(activeTenant.id, updatedUser);
      setKnownWorkspaces(
        saveKnownWorkspace({
          tenantId: activeTenant.id,
          churchName: activeTenant.name,
          lastUsername: updatedUser.username,
          lastUsedAt: new Date().toISOString()
        })
      );
    },
    []
  );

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
        isIdleLocked,
        roleVerifiedFromServer,
        isSessionExpired,
        needsServerReauth,
        markServerReauthNeeded,
        reverifyActiveSession,
        unlockIdleSession,
        lockSessionNow,
        expiredSessionMeta,
        knownWorkspaces,
        syncState,
        getAuthToken,
        getPendingUnsyncedCount,
        createWorkspace,
        loginToWorkspace,
        reauthenticateExpiredSession,
        enterLocalSandbox,
        logout,
        purgeDeviceAndLogout,
        verifyActivePin,
        verifyActivePinDetailed,
        changeMyPin,
        firstTimePinReset,
        updateActiveUserProfile,
        updateActiveTenantProfile,
        applyUpdatedSelfSession,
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
