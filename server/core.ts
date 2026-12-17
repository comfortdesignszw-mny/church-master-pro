// Runtime-agnostic multi-tenant Cloudflare D1 / SQLite API engine
// Compatible with both Cloudflare Pages Functions / Workers (env.DB) and Node.js Express (node:sqlite / D1 REST API)
import { buildSecurityHeaders } from './securityHeaders.ts';

export type UserRole = 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'welfare_officer' | 'standard';

export type SyncTableName =
  | 'members'
  | 'events'
  | 'transactions'
  | 'settings_church'
  | 'settings_personal'
  | 'bible_interactions'
  | 'study_notes'
  | 'study_topics'
  | 'reading_progress'
  | 'bible_versions'
  | 'church_notices'
  | 'notice_replies';

const VALID_SYNC_TABLES: ReadonlySet<string> = new Set<SyncTableName>([
  'members',
  'events',
  'transactions',
  'settings_church',
  'settings_personal',
  'bible_interactions',
  'study_notes',
  'study_topics',
  'reading_progress',
  'bible_versions',
  'church_notices',
  'notice_replies'
]);

const NON_WELFARE_PROTECTED_CATEGORIES: ReadonlySet<string> = new Set([
  'church rent',
  'gifts',
  'pledges',
  'sunday collections',
  'fundraisings',
  'charity contributions',
  'charity work',
  'funeral',
  'church rent, bills and utilities',
  'other emergencies'
]);

export function isWelfareTransactionCategoryAllowed(categoryRaw: unknown, eventSyncId?: unknown): boolean {
  if (eventSyncId !== null && eventSyncId !== undefined && String(eventSyncId).trim() !== '') {
    return false;
  }
  const clean = String(categoryRaw || '').trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (NON_WELFARE_PROTECTED_CATEGORIES.has(lower)) {
    return false;
  }
  if (lower.endsWith(' contribution') || lower.endsWith(' outgoing funds')) {
    return false;
  }
  return true;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface ServerRuntimeContext {
  db: D1DatabaseLike;
  engine: 'cloudflare-d1' | 'cloudflare-d1-http' | 'sqlite-local';
  sessionSecret?: string;
  cspMode?: string;
  now?: () => number;
  onTenantDataChanged?: (tenantId: string, kind: string) => void;
}

export interface AuthSessionClaims {
  userId: string;
  tenantId: string;
  username: string;
  fullName: string;
  role: UserRole;
  exp: number;
}

const VALID_ROLES: ReadonlySet<string> = new Set(['admin', 'secretary', 'finance_secretary', 'accountant', 'welfare_officer', 'standard']);
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days persistent sliding session
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const SESSION_RENEW_THRESHOLD_MS = 1000 * 60 * 60 * 24 * 25; // Renew rolling token/cookie when < 25 days left
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const ACCOUNT_MAX_FAILURES = 5;
const IP_MAX_FAILURES = 15;
const IP_MAX_BURST_REQUESTS = 60;
const IP_BURST_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const BASE_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes (doubles per strike up to 60 min)

// Cached runtime signing secret (sourced from env.SESSION_SECRET or persisted in server_secrets)
let cachedRuntimeSecret: string | null = null;
async function resolveSigningSecret(db: D1DatabaseLike, provided?: string): Promise<string> {
  if (provided && provided.trim().length >= 16) {
    return provided.trim();
  }
  if (cachedRuntimeSecret) {
    return cachedRuntimeSecret;
  }

  try {
    const existing = await db
      .prepare('SELECT value FROM server_secrets WHERE key = ?')
      .bind('session_signing_secret')
      .first<{ value?: string }>();
    if (existing?.value && existing.value.length >= 32) {
      cachedRuntimeSecret = existing.value;
      return cachedRuntimeSecret;
    }

    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const generated = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    await db
      .prepare('INSERT OR IGNORE INTO server_secrets (key, value, created_at) VALUES (?, ?, ?)')
      .bind('session_signing_secret', generated, new Date().toISOString())
      .run();

    const stored = await db
      .prepare('SELECT value FROM server_secrets WHERE key = ?')
      .bind('session_signing_secret')
      .first<{ value?: string }>();
    cachedRuntimeSecret = stored?.value && stored.value.length >= 32 ? stored.value : generated;
    return cachedRuntimeSecret;
  } catch {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    cachedRuntimeSecret = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return cachedRuntimeSecret;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function hashPin(pin: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(pin),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );
  return `${toHex(salt)}:${toHex(new Uint8Array(derivedBits))}`;
}

async function verifyPinHash(pin: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) return false;
  try {
    const salt = fromHex(saltHex);
    const expected = fromHex(hashHex);
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      encoder.encode(pin),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt as BufferSource,
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      256
    );
    return constantTimeEqual(new Uint8Array(derivedBits), expected);
  } catch {
    return false;
  }
}

async function signSessionToken(claims: AuthSessionClaims, secret: string): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

async function verifySessionToken(token: string, secret: string): Promise<AuthSessionClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sigB64] = parts;
  if (!payload || !sigB64) return null;

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
    const actualSig = fromBase64Url(sigB64);
    if (!constantTimeEqual(expectedSig, actualSig)) {
      return null;
    }
    const claims = JSON.parse(decoder.decode(fromBase64Url(payload))) as AuthSessionClaims;
    if (!claims || typeof claims.exp !== 'number' || Date.now() > claims.exp) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function canWriteNotices(role: UserRole): boolean {
  return role === 'admin' || role === 'secretary' || role === 'finance_secretary' || role === 'welfare_officer';
}

export function canMutateTable(role: UserRole, table: SyncTableName): boolean {
  if (role === 'admin') return true;
  if (table === 'settings_personal') return true;
  if (table === 'bible_versions') return true;
  if (table === 'notice_replies') return true; // All workspace members may reply; edit/delete ownership enforced per row
  if (role === 'secretary') {
    return table !== 'transactions';
  }
  if (role === 'finance_secretary') {
    return table === 'events' || table === 'transactions' || table === 'church_notices';
  }
  if (role === 'accountant') {
    return table === 'transactions';
  }
  if (role === 'welfare_officer') {
    return table === 'transactions' || table === 'church_notices';
  }
  return false; // 'standard' is read-only on church administration, notices publishing & accounting records
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {})
  };
  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

function isHttpsRequest(request: Request): boolean {
  const proto = (request.headers.get('x-forwarded-proto') || '').toLowerCase();
  if (proto.includes('https')) return true;
  const cfVisitor = (request.headers.get('cf-visitor') || '').toLowerCase();
  if (cfVisitor.includes('"https"')) return true;
  const origin = (request.headers.get('origin') || request.headers.get('referer') || '').toLowerCase();
  if (origin.startsWith('https://')) return true;
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

function buildSessionCookieHeader(request: Request, token: string, maxAgeSeconds: number): string {
  const secure = isHttpsRequest(request);
  if (secure) {
    return `cm_session=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  return `cm_session=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax`;
}

function extractCookieValue(request: Request, cookieName: string): string | null {
  const raw = request.headers.get('Cookie');
  if (!raw) return null;
  const parts = raw.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === cookieName) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

function hasValidCookieMutationCsrf(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (request.headers.get('X-Requested-With') === 'XMLHttpRequest') return true;
  const origin = request.headers.get('Origin');
  const host = request.headers.get('X-Forwarded-Host') || request.headers.get('Host');
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

function generateTenantId(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return `CMP-${code}`;
}

function normalizeTenantIdInput(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

function validateUsername(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(trimmed)) return null;
  return trimmed;
}

function validateNewPin(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!/^\d{6,12}$/.test(trimmed)) return null;
  return trimmed;
}

function validateLoginOrCurrentPin(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  // Accept legacy 4-5 digit PINs ONLY for verification/migration; all new/reset PINs must be 6–12 digits
  if (!/^\d{4,12}$/.test(trimmed)) return null;
  return trimmed;
}

function extractClientIp(request: Request): string {
  const cfIp = (request.headers.get('cf-connecting-ip') || '').trim();
  if (cfIp) return cfIp.slice(0, 64);
  const realIp = (request.headers.get('x-real-ip') || '').trim();
  if (realIp) return realIp.slice(0, 64);
  const xff = (request.headers.get('x-forwarded-for') || '').split(',')[0]?.trim();
  if (xff) return xff.slice(0, 64);
  return 'unknown-ip';
}

async function checkRateLimitLock(
  db: D1DatabaseLike,
  rateKey: string,
  nowMs: number
): Promise<{ blocked: boolean; retryAfterSeconds: number }> {
  try {
    const row = await db
      .prepare('SELECT locked_until FROM auth_rate_limits WHERE rate_key = ?')
      .bind(rateKey)
      .first<{ locked_until?: number | null }>();
    if (row && typeof row.locked_until === 'number' && row.locked_until > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((row.locked_until - nowMs) / 1000));
      return { blocked: true, retryAfterSeconds };
    }
    return { blocked: false, retryAfterSeconds: 0 };
  } catch {
    return { blocked: false, retryAfterSeconds: 0 };
  }
}

async function recordRateLimitAttempt(
  db: D1DatabaseLike,
  rateKey: string,
  nowMs: number,
  options: { maxAttempts: number; windowMs: number; lockoutMs: number }
): Promise<{ locked: boolean; retryAfterSeconds: number; remainingAttempts: number }> {
  const existing = await db
    .prepare('SELECT failures, window_start, locked_until, lock_level FROM auth_rate_limits WHERE rate_key = ?')
    .bind(rateKey)
    .first<{ failures?: number; window_start?: number; locked_until?: number | null; lock_level?: number }>();

  const nowIso = new Date(nowMs).toISOString();
  if (existing && typeof existing.locked_until === 'number' && existing.locked_until > nowMs) {
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.locked_until - nowMs) / 1000)),
      remainingAttempts: 0
    };
  }

  const windowExpired = !existing || nowMs - Number(existing.window_start || 0) > options.windowMs;
  const previousFailures = windowExpired ? 0 : Number(existing.failures || 0);
  const nextFailures = previousFailures + 1;
  const windowStart = windowExpired ? nowMs : Number(existing.window_start || nowMs);
  const prevLockLevel = existing ? Number(existing.lock_level || 0) : 0;

  if (nextFailures >= options.maxAttempts) {
    const multiplier = Math.min(4, 1 << Math.min(2, prevLockLevel));
    const lockedUntil = nowMs + options.lockoutMs * multiplier;
    const nextLockLevel = prevLockLevel + 1;
    await db
      .prepare(
        `INSERT OR REPLACE INTO auth_rate_limits (rate_key, failures, window_start, locked_until, lock_level, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(rateKey, nextFailures, windowStart, lockedUntil, nextLockLevel, nowIso)
      .run();
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - nowMs) / 1000)),
      remainingAttempts: 0
    };
  }

  await db
    .prepare(
      `INSERT OR REPLACE INTO auth_rate_limits (rate_key, failures, window_start, locked_until, lock_level, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?)`
    )
    .bind(rateKey, nextFailures, windowStart, prevLockLevel, nowIso)
    .run();

  return {
    locked: false,
    retryAfterSeconds: 0,
    remainingAttempts: Math.max(0, options.maxAttempts - nextFailures)
  };
}

async function clearRateLimit(db: D1DatabaseLike, rateKey: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM auth_rate_limits WHERE rate_key = ?').bind(rateKey).run();
  } catch {
    // Non-fatal cleanup
  }
}

function tooManyRequestsResponse(retryAfterSeconds: number, message: string): Response {
  return jsonResponse(
    {
      error: message,
      retryAfterSeconds
    },
    429,
    { 'Retry-After': String(Math.max(1, retryAfterSeconds)) }
  );
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS server_secrets (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_rate_limits (
    rate_key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL,
    locked_until INTEGER DEFAULT NULL,
    lock_level INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    branch TEXT DEFAULT '',
    district TEXT DEFAULT '',
    province TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    address TEXT DEFAULT '',
    email TEXT DEFAULT '',
    venue TEXT DEFAULT '',
    logo TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    username TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'secretary', 'finance_secretary', 'accountant', 'welfare_officer', 'standard')),
    profile_image TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    position TEXT DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    must_change_pin INTEGER NOT NULL DEFAULT 0,
    pin_length INTEGER DEFAULT NULL,
    pin_updated_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(tenant_id, username)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id)`,
  `CREATE TABLE IF NOT EXISTS pin_resets (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    reset_type TEXT NOT NULL CHECK(reset_type IN ('first_login_reset', 'first_login_kept', 'user_self_change', 'admin_reset')),
    initiated_by_user_id TEXT DEFAULT NULL,
    status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('pending', 'completed')),
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pin_resets_tenant_user ON pin_resets(tenant_id, user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS members (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    position TEXT DEFAULT '',
    gender TEXT DEFAULT 'Male',
    member_group TEXT DEFAULT 'Adult',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    address TEXT DEFAULT '',
    dob TEXT DEFAULT '',
    contribution_eligible INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_members_tenant_updated ON members(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS events (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    venue TEXT DEFAULT '',
    date TEXT DEFAULT '',
    end_date TEXT DEFAULT '',
    time TEXT DEFAULT '',
    expected_contribution REAL NOT NULL DEFAULT 0,
    reminder_set INTEGER NOT NULL DEFAULT 0,
    rsvps_json TEXT DEFAULT '{}',
    category TEXT DEFAULT 'Service',
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_tenant_updated ON events(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS transactions (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
    category TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    event_sync_id TEXT DEFAULT NULL,
    member_sync_id TEXT DEFAULT NULL,
    family_member_sync_ids_json TEXT DEFAULT '[]',
    family_label TEXT DEFAULT '',
    date TEXT NOT NULL,
    notes TEXT DEFAULT '',
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_tenant_updated ON transactions(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS settings_church (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    name TEXT DEFAULT '',
    logo TEXT DEFAULT '',
    branch TEXT DEFAULT '',
    district TEXT DEFAULT '',
    province TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    address TEXT DEFAULT '',
    email TEXT DEFAULT '',
    venue TEXT DEFAULT '',
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_settings_church_tenant_updated ON settings_church(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS bible_interactions (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    version TEXT NOT NULL,
    book TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    verse INTEGER NOT NULL,
    type TEXT NOT NULL,
    color TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bible_interactions_tenant_updated ON bible_interactions(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS study_notes (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    title TEXT NOT NULL,
    raw_content TEXT DEFAULT '',
    html_content TEXT DEFAULT '',
    linked_verses_json TEXT DEFAULT '[]',
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_study_notes_tenant_updated ON study_notes(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS study_topics (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    category TEXT DEFAULT '',
    verses_json TEXT DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_study_topics_tenant_updated ON study_topics(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS reading_progress (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    topic_sync_id TEXT NOT NULL,
    completed_verses_json TEXT DEFAULT '[]',
    progress_percent INTEGER NOT NULL DEFAULT 0,
    last_updated TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reading_progress_tenant_updated ON reading_progress(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS settings_personal (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    user_id TEXT DEFAULT '',
    name TEXT DEFAULT '',
    profile_image TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    position TEXT DEFAULT '',
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_settings_personal_tenant_updated ON settings_personal(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS bible_versions (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    version_abbreviation TEXT NOT NULL,
    version_name TEXT NOT NULL,
    language TEXT DEFAULT 'English',
    books_json TEXT DEFAULT '{}',
    chunk_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bible_versions_tenant_updated ON bible_versions(tenant_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS bible_version_chunks (
    tenant_id TEXT NOT NULL,
    version_sync_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    chunk_data TEXT NOT NULL,
    PRIMARY KEY (tenant_id, version_sync_id, chunk_index)
  )`,
  `CREATE TABLE IF NOT EXISTS church_notices (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    heading TEXT NOT NULL,
    body TEXT NOT NULL,
    banner_image TEXT DEFAULT '',
    attachments_json TEXT DEFAULT '[]',
    tagged_users_json TEXT DEFAULT '[]',
    likes_json TEXT DEFAULT '[]',
    author_user_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL,
    author_avatar TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    edited_at TEXT DEFAULT NULL,
    edited_by_user_id TEXT DEFAULT NULL,
    edited_by_name TEXT DEFAULT NULL,
    edited_by_role TEXT DEFAULT NULL,
    is_admin_edited INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_church_notices_tenant_updated ON church_notices(tenant_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_church_notices_tenant_created ON church_notices(tenant_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS notice_replies (
    sync_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    notice_sync_id TEXT NOT NULL,
    body TEXT NOT NULL,
    tagged_users_json TEXT DEFAULT '[]',
    author_user_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL,
    author_avatar TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL,
    PRIMARY KEY (tenant_id, sync_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notice_replies_tenant_updated ON notice_replies(tenant_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_notice_replies_notice ON notice_replies(tenant_id, notice_sync_id)`
];

const SCHEMA_MIGRATIONS = [
  `ALTER TABLE users ADD COLUMN profile_image TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN phone TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN email TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN position TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN must_change_pin INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN pin_length INTEGER DEFAULT NULL`,
  `ALTER TABLE users ADD COLUMN pin_updated_at TEXT DEFAULT NULL`,
  `ALTER TABLE bible_versions ADD COLUMN chunk_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE members ADD COLUMN contribution_eligible INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE transactions ADD COLUMN family_member_sync_ids_json TEXT DEFAULT '[]'`,
  `ALTER TABLE transactions ADD COLUMN family_label TEXT DEFAULT ''`
];

const initializedDbs = new WeakSet<D1DatabaseLike>();
export async function ensureSchema(db: D1DatabaseLike): Promise<void> {
  if (initializedDbs.has(db)) return;
  for (const sql of SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
  for (const migrationSql of SCHEMA_MIGRATIONS) {
    try {
      await db.prepare(migrationSql).run();
    } catch {
      // Column already exists
    }
  }

  // Ensure existing users table CHECK constraint allows 'finance_secretary' & 'welfare_officer' and carries pin_updated_at & pin_length
  try {
    const tableInfo = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .first<{ sql?: string }>();
    const sqlText = String(tableInfo?.sql || '');
    if (sqlText && (!sqlText.includes('finance_secretary') || !sqlText.includes('welfare_officer'))) {
      await db.prepare(`DROP TABLE IF EXISTS users_migrated`).run();
      await db
        .prepare(
          `CREATE TABLE users_migrated (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            full_name TEXT NOT NULL,
            username TEXT NOT NULL,
            pin_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin', 'secretary', 'finance_secretary', 'accountant', 'welfare_officer', 'standard')),
            profile_image TEXT DEFAULT '',
            phone TEXT DEFAULT '',
            email TEXT DEFAULT '',
            position TEXT DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1,
            must_change_pin INTEGER NOT NULL DEFAULT 0,
            pin_length INTEGER DEFAULT NULL,
            pin_updated_at TEXT DEFAULT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, username)
          )`
        )
        .run();
      await db
        .prepare(
          `INSERT OR IGNORE INTO users_migrated (
            id, tenant_id, full_name, username, pin_hash, role,
            profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at, updated_at
          )
          SELECT
            id, tenant_id, full_name, username, pin_hash, role,
            COALESCE(profile_image, ''), COALESCE(phone, ''), COALESCE(email, ''), COALESCE(position, ''),
            is_active, COALESCE(must_change_pin, 0), pin_length, pin_updated_at, created_at, updated_at
          FROM users`
        )
        .run();
      await db.prepare(`DROP TABLE users`).run();
      await db.prepare(`ALTER TABLE users_migrated RENAME TO users`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id)`).run();
    }
  } catch (err) {
    console.warn('[ensureSchema users table check migration warning]', err);
  }

  initializedDbs.add(db);
}

async function authenticateRequest(
  request: Request,
  ctx: ServerRuntimeContext
): Promise<{ claims: AuthSessionClaims; dbUser: Record<string, unknown>; dbTenant: Record<string, unknown>; token: string } | null> {
  const authHeader = request.headers.get('Authorization') || '';
  let token = '';
  let usedCookie = false;

  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookieTok = extractCookieValue(request, 'cm_session');
    if (cookieTok) {
      if (!hasValidCookieMutationCsrf(request)) {
        return null;
      }
      token = cookieTok;
      usedCookie = true;
    }
  }

  if (!token) return null;

  const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
  const claims = await verifySessionToken(token, secret);
  if (!claims) return null;

  const dbUser = await ctx.db
    .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
    .bind(claims.userId, claims.tenantId)
    .first<Record<string, unknown>>();

  if (!dbUser || Number(dbUser.is_active) !== 1) return null;

  const dbTenant = await ctx.db
    .prepare('SELECT id, name, branch, district, province, phone, address, email, venue, logo, created_at, updated_at FROM tenants WHERE id = ?')
    .bind(claims.tenantId)
    .first<Record<string, unknown>>();

  if (!dbTenant) return null;

  // Always trust live role from database
  claims.role = String(dbUser.role) as UserRole;
  void usedCookie;
  return { claims, dbUser, dbTenant, token };
}

export async function verifyRequestAuth(
  request: Request,
  ctx: ServerRuntimeContext
): Promise<{ claims: AuthSessionClaims } | null> {
  await ensureSchema(ctx.db);
  const auth = await authenticateRequest(request, ctx);
  if (!auth) return null;
  return { claims: auth.claims };
}

interface SanitizedNoticeAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'document';
  dataUrl: string;
}

interface SanitizedTaggedUser {
  userId: string;
  username: string;
  fullName: string;
}

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv'
]);
const BASE64_BODY_RE = /^[A-Za-z0-9+/]+=*$/;
const MAX_BANNER_DATA_URL_LEN = 1_200_000;
const MAX_IMAGE_ATTACHMENT_LEN = 1_200_000;
const MAX_DOC_ATTACHMENT_LEN = 3_400_000;
const MAX_ATTACHMENTS_PER_NOTICE = 6;

function safeParseJson<T>(raw: unknown, fallback: T): T {
  try {
    if (typeof raw !== 'string' || !raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeBannerImage(raw: unknown): { value: string; error?: string } {
  if (raw === null || raw === undefined || raw === '') return { value: '' };
  if (typeof raw !== 'string') return { value: '', error: 'Invalid banner image format.' };
  const trimmed = raw.trim();
  if (!trimmed) return { value: '' };
  if (trimmed.length > MAX_BANNER_DATA_URL_LEN) {
    return { value: '', error: 'Banner image is too large even after compression. Please choose a smaller image.' };
  }
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match || !ALLOWED_IMAGE_MIMES.has(match[1].toLowerCase())) {
    return { value: '', error: 'Banner image must be a JPEG, PNG, or WebP file.' };
  }
  return { value: `data:${match[1].toLowerCase()};base64,${match[2]}` };
}

function sanitizeAttachments(raw: unknown): { value: SanitizedNoticeAttachment[]; error?: string } {
  if (raw === null || raw === undefined) return { value: [] };
  if (!Array.isArray(raw)) return { value: [], error: 'Attachments must be an array.' };
  if (raw.length > MAX_ATTACHMENTS_PER_NOTICE) {
    return { value: [], error: `Maximum ${MAX_ATTACHMENTS_PER_NOTICE} attachments allowed per notice.` };
  }
  const result: SanitizedNoticeAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawMime = String(rec.mimeType || '').trim().toLowerCase().split(';')[0];
    if (!ALLOWED_ATTACHMENT_MIMES.has(rawMime)) {
      return { value: [], error: `Unsupported or disallowed file type: ${rawMime || 'unknown'}.` };
    }
    const rawDataUrl = typeof rec.dataUrl === 'string' ? rec.dataUrl.trim() : '';
    const commaIdx = rawDataUrl.indexOf(',');
    if (commaIdx === -1) {
      return { value: [], error: 'Malformed file attachment encoding.' };
    }
    const header = rawDataUrl.slice(0, commaIdx).toLowerCase();
    const base64Body = rawDataUrl.slice(commaIdx + 1);
    if (header !== `data:${rawMime};base64` || !base64Body || !BASE64_BODY_RE.test(base64Body)) {
      return { value: [], error: 'Attachment payload does not match its declared file type.' };
    }
    const isImage = ALLOWED_IMAGE_MIMES.has(rawMime);
    const maxLen = isImage ? MAX_IMAGE_ATTACHMENT_LEN : MAX_DOC_ATTACHMENT_LEN;
    if (rawDataUrl.length > maxLen) {
      return {
        value: [],
        error: isImage
          ? 'Attached image exceeds maximum compressed size limit.'
          : 'Document attachment exceeds the 2.4 MB limit.'
      };
    }
    const cleanName = String(rec.name || 'attachment')
      .replace(/[/\\<>:"|?*\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 140) || 'attachment';
    const cleanId = String(rec.id || crypto.randomUUID()).trim().slice(0, 64);
    const approxBytes = Math.floor((base64Body.length * 3) / 4);
    const size = Number.isFinite(Number(rec.size)) && Number(rec.size) > 0 ? Math.min(Number(rec.size), approxBytes + 16) : approxBytes;
    result.push({
      id: cleanId,
      name: cleanName,
      mimeType: rawMime,
      size,
      kind: isImage ? 'image' : 'document',
      dataUrl: `data:${rawMime};base64,${base64Body}`
    });
  }
  return { value: result };
}

function sanitizeTaggedUsers(raw: unknown): SanitizedTaggedUser[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SanitizedTaggedUser[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const username = String(rec.username || '')
      .trim()
      .replace(/^@+/, '')
      .toLowerCase()
      .slice(0, 48);
    const fullName = String(rec.fullName || username).trim().slice(0, 80);
    const userId = String(rec.userId || '').trim().slice(0, 64);
    if (!username && !fullName) continue;
    const key = userId || username || fullName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ userId, username: username || fullName.toLowerCase().replace(/\s+/g, '.'), fullName });
    if (out.length >= 30) break;
  }
  return out;
}

function formatNoticeRow(r: Record<string, unknown>) {
  const likes = safeParseJson<string[]>(r.likes_json, []).filter(x => typeof x === 'string' && x.length > 0);
  return {
    syncId: String(r.sync_id),
    heading: String(r.heading || ''),
    body: String(r.body || ''),
    bannerImage: String(r.banner_image || ''),
    attachments: safeParseJson<SanitizedNoticeAttachment[]>(r.attachments_json, []),
    taggedUsers: safeParseJson<SanitizedTaggedUser[]>(r.tagged_users_json, []),
    likes,
    authorUserId: String(r.author_user_id || ''),
    authorName: String(r.author_name || 'Church Member'),
    authorRole: String(r.author_role || 'standard') as UserRole,
    authorAvatar: String(r.author_avatar || ''),
    createdAt: String(r.created_at || r.updated_at || ''),
    editedAt: r.edited_at ? String(r.edited_at) : null,
    editedByUserId: r.edited_by_user_id ? String(r.edited_by_user_id) : null,
    editedByName: r.edited_by_name ? String(r.edited_by_name) : null,
    editedByRole: r.edited_by_role ? (String(r.edited_by_role) as UserRole) : null,
    isAdminEdited: Number(r.is_admin_edited) === 1,
    updatedAt: String(r.updated_at || ''),
    deletedAt: r.deleted_at ? String(r.deleted_at) : null
  };
}

function formatNoticeReplyRow(r: Record<string, unknown>) {
  return {
    syncId: String(r.sync_id),
    noticeSyncId: String(r.notice_sync_id || ''),
    body: String(r.body || ''),
    taggedUsers: safeParseJson<SanitizedTaggedUser[]>(r.tagged_users_json, []),
    authorUserId: String(r.author_user_id || ''),
    authorName: String(r.author_name || 'Church Member'),
    authorRole: String(r.author_role || 'standard') as UserRole,
    authorAvatar: String(r.author_avatar || ''),
    createdAt: String(r.created_at || r.updated_at || ''),
    updatedAt: String(r.updated_at || ''),
    deletedAt: r.deleted_at ? String(r.deleted_at) : null
  };
}

function formatPublicUser(row: Record<string, unknown>) {
  const pinLen = row.pin_length !== null && row.pin_length !== undefined ? Number(row.pin_length) : null;
  const requiresPinUpgrade = pinLen !== null && pinLen < 6;
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    fullName: String(row.full_name),
    username: String(row.username),
    role: String(row.role) as UserRole,
    profileImage: String(row.profile_image || ''),
    phone: String(row.phone || ''),
    email: String(row.email || ''),
    position: String(row.position || ''),
    isActive: Number(row.is_active) === 1,
    mustChangePin: Number(row.must_change_pin) === 1 || requiresPinUpgrade,
    pinLength: pinLen,
    requiresPinUpgrade,
    pinUpdatedAt: row.pin_updated_at ? String(row.pin_updated_at) : null,
    createdAt: String(row.created_at || '')
  };
}

async function recordPinResetAudit(
  db: D1DatabaseLike,
  params: {
    tenantId: string;
    userId: string;
    resetType: 'first_login_reset' | 'first_login_kept' | 'user_self_change' | 'admin_reset';
    initiatedByUserId?: string | null;
    status?: 'pending' | 'completed';
    createdAt?: string;
  }
): Promise<{ id: string; resetType: string; status: string; createdAt: string } | null> {
  const id = crypto.randomUUID();
  const createdAt = params.createdAt || new Date().toISOString();
  const status = params.status || 'completed';
  try {
    await db
      .prepare(
        `INSERT INTO pin_resets (id, tenant_id, user_id, reset_type, initiated_by_user_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        params.tenantId,
        params.userId,
        params.resetType,
        params.initiatedByUserId || null,
        status,
        createdAt
      )
      .run();
    return { id, resetType: params.resetType, status, createdAt };
  } catch (err) {
    console.warn('[recordPinResetAudit warning]', err);
    return null;
  }
}

function formatTenant(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    name: String(row.name || ''),
    branch: String(row.branch || ''),
    district: String(row.district || ''),
    province: String(row.province || ''),
    phone: String(row.phone || ''),
    address: String(row.address || ''),
    email: String(row.email || ''),
    venue: String(row.venue || ''),
    logo: String(row.logo || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || '')
  };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function attachSecurityHeaders(response: Response, ctx: ServerRuntimeContext): Response {
  const secHeaders = buildSecurityHeaders({ cspMode: ctx.cspMode });
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(secHeaders)) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export async function handleApiRequest(request: Request, ctx: ServerRuntimeContext): Promise<Response> {
  const rawResponse = await routeApiRequest(request, ctx);
  return attachSecurityHeaders(rawResponse, ctx);
}

async function routeApiRequest(request: Request, ctx: ServerRuntimeContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const getNowMs = () => (ctx.now ? ctx.now() : Date.now());

  try {
    await ensureSchema(ctx.db);

    // 0. CSP Violation Report Collector (used during Report-Only rollout & monitoring)
    if (path === '/api/csp-report' && method === 'POST') {
      try {
        const text = await request.text();
        if (text && text.length <= 16384) {
          console.warn('[CSP Report]', text.slice(0, 600));
        }
      } catch {
        // Ignore malformed report payload
      }
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }

    // 1. Health Check
    if (path === '/api/health' && method === 'GET') {
      return jsonResponse({
        ok: true,
        engine: ctx.engine,
        databaseName: 'church-master-pro',
        databaseId: '14261a7e-4fab-4853-8dc9-68708d34ce18',
        timestamp: new Date().toISOString()
      });
    }

    // 2. Create New Church Workspace (First User = Admin)
    if (path === '/api/auth/create-workspace' && method === 'POST') {
      const nowMs = getNowMs();
      const clientIp = extractClientIp(request);
      const ipCreateKey = `ip:${clientIp}:create-workspace`;
      const createBurst = await recordRateLimitAttempt(ctx.db, ipCreateKey, nowMs, {
        maxAttempts: 10,
        windowMs: 60 * 60 * 1000,
        lockoutMs: 30 * 60 * 1000
      });
      if (createBurst.locked) {
        return tooManyRequestsResponse(
          createBurst.retryAfterSeconds,
          `Too many workspace creation attempts from this network. Try again in ${Math.ceil(createBurst.retryAfterSeconds / 60)} minute(s).`
        );
      }

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const churchName = String(body.churchName || '').trim();
      const branch = String(body.branch || '').trim();
      const district = String(body.district || '').trim();
      const province = String(body.province || '').trim();
      const venue = String(body.venue || '').trim();
      const fullName = String(body.fullName || '').trim();
      const username = validateUsername(String(body.username || ''));
      const pin = validateNewPin(String(body.pin || ''));
      const requestedTenantId = body.customTenantId ? normalizeTenantIdInput(String(body.customTenantId)) : '';

      if (!churchName || churchName.length < 2) {
        return jsonResponse({ error: 'Church organization name is required (min 2 characters).' }, 400);
      }
      if (!fullName || fullName.length < 2) {
        return jsonResponse({ error: 'Administrator full name is required.' }, 400);
      }
      if (!username) {
        return jsonResponse({ error: 'Username must be 3–32 characters (letters, numbers, dot, underscore, hyphen).' }, 400);
      }
      if (!pin) {
        return jsonResponse({ error: 'Security PIN must be at least 6 numeric digits (6–12 digits).' }, 400);
      }
      if (requestedTenantId && (requestedTenantId.length < 4 || requestedTenantId.length > 24)) {
        return jsonResponse({ error: 'Custom Workspace ID must be 4–24 alphanumeric characters.' }, 400);
      }

      let tenantId = requestedTenantId || generateTenantId();
      if (requestedTenantId) {
        const existingTenant = await ctx.db
          .prepare('SELECT id FROM tenants WHERE id = ?')
          .bind(tenantId)
          .first();
        if (existingTenant) {
          return jsonResponse({ error: `Workspace ID "${tenantId}" is already registered. Choose another or leave blank.` }, 409);
        }
      } else {
        for (let attempt = 0; attempt < 5; attempt++) {
          const exists = await ctx.db.prepare('SELECT id FROM tenants WHERE id = ?').bind(tenantId).first();
          if (!exists) break;
          tenantId = generateTenantId();
        }
      }

      const now = new Date(nowMs).toISOString();
      const adminId = crypto.randomUUID();
      const pinHash = await hashPin(pin);

      await ctx.db
        .prepare(
          `INSERT INTO tenants (id, name, branch, district, province, phone, address, email, venue, logo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, '', '', '', ?, '', ?, ?)`
        )
        .bind(tenantId, churchName, branch, district, province, venue, now, now)
        .run();

      // Seed settings_church record for client sync parity
      const settingsSyncId = crypto.randomUUID();
      await ctx.db
        .prepare(
          `INSERT INTO settings_church (sync_id, tenant_id, name, logo, branch, district, province, phone, address, email, venue, updated_at, deleted_at)
           VALUES (?, ?, ?, '', ?, ?, ?, '', '', '', ?, ?, NULL)`
        )
        .bind(settingsSyncId, tenantId, churchName, branch, district, province, venue, now)
        .run();

      await ctx.db
        .prepare(
          `INSERT INTO users (id, tenant_id, full_name, username, pin_hash, role, is_active, must_change_pin, pin_length, pin_updated_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 1, 0, ?, ?, ?, ?)`
        )
        .bind(adminId, tenantId, fullName, username, pinHash, pin.length, now, now, now)
        .run();

      const claims: AuthSessionClaims = {
        userId: adminId,
        tenantId,
        username,
        fullName,
        role: 'admin',
        exp: nowMs + SESSION_TTL_MS
      };
      const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
      const token = await signSessionToken(claims, secret);

      return jsonResponse({
        token,
        user: {
          id: adminId,
          tenantId,
          fullName,
          username,
          role: 'admin' as UserRole,
          profileImage: '',
          phone: '',
          email: '',
          position: 'Church Admin',
          isActive: true,
          mustChangePin: false,
          pinLength: pin.length,
          requiresPinUpgrade: false,
          pinUpdatedAt: now,
          createdAt: now
        },
        tenant: {
          id: tenantId,
          name: churchName,
          branch,
          district,
          province,
          phone: '',
          address: '',
          email: '',
          venue,
          logo: '',
          createdAt: now,
          updatedAt: now
        }
      }, 201, {
        'Set-Cookie': buildSessionCookieHeader(request, token, SESSION_TTL_SECONDS)
      });
    }

    // 3. Login into Existing Church Workspace (Rate-Limited per IP & Account, supports 4-digit legacy migration)
    if (path === '/api/auth/login' && method === 'POST') {
      const nowMs = getNowMs();
      const clientIp = extractClientIp(request);
      const ipBurstKey = `ip:${clientIp}:auth-burst`;
      const ipFailKey = `ip:${clientIp}:auth-fail`;

      const ipLockCheck = await checkRateLimitLock(ctx.db, ipFailKey, nowMs);
      if (ipLockCheck.blocked) {
        return tooManyRequestsResponse(
          ipLockCheck.retryAfterSeconds,
          `Too many failed sign-in attempts from this network. Locked for ${Math.ceil(ipLockCheck.retryAfterSeconds / 60)} minute(s).`
        );
      }
      const burstCheck = await recordRateLimitAttempt(ctx.db, ipBurstKey, nowMs, {
        maxAttempts: IP_MAX_BURST_REQUESTS,
        windowMs: IP_BURST_WINDOW_MS,
        lockoutMs: 5 * 60 * 1000
      });
      if (burstCheck.locked) {
        return tooManyRequestsResponse(
          burstCheck.retryAfterSeconds,
          'Too many authentication requests from this IP. Please wait a few minutes before trying again.'
        );
      }

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const explicitTenantIdRaw = String(body.tenantId || '').trim();
      const workspaceQueryRaw = String(body.churchName || body.workspace || explicitTenantIdRaw || '').trim();
      const username = validateUsername(String(body.username || ''));
      const pin = validateLoginOrCurrentPin(String(body.pin || ''));

      if (!username || !pin) {
        return jsonResponse({ error: 'Valid username and numeric PIN (minimum 6 digits, or legacy 4 digits) are required.' }, 400);
      }

      const acctScope = workspaceQueryRaw ? normalizeTenantIdInput(workspaceQueryRaw) || workspaceQueryRaw.toLowerCase().slice(0, 48) : 'global';
      const acctRateKey = `acct:login:${acctScope}:${username}`;
      const acctUserWideKey = `acct:login:user:${username}`;

      const [acctLock1, acctLock2] = await Promise.all([
        checkRateLimitLock(ctx.db, acctRateKey, nowMs),
        checkRateLimitLock(ctx.db, acctUserWideKey, nowMs)
      ]);
      if (acctLock1.blocked || acctLock2.blocked) {
        const waitSec = Math.max(acctLock1.retryAfterSeconds, acctLock2.retryAfterSeconds);
        return tooManyRequestsResponse(
          waitSec,
          `Account temporarily locked due to repeated invalid PIN attempts. Try again in ${Math.ceil(waitSec / 60)} minute(s).`
        );
      }

      // Query all active user accounts matching username joined with their tenant workspace
      const candidateRes = await ctx.db
        .prepare(
          `SELECT
             u.id, u.tenant_id, u.full_name, u.username, u.pin_hash, u.role, u.profile_image,
             u.phone, u.email, u.position, u.is_active, u.must_change_pin, u.pin_length, u.pin_updated_at, u.created_at,
             t.id AS t_id, t.name AS t_name, t.branch AS t_branch, t.district AS t_district,
             t.province AS t_province, t.phone AS t_phone, t.address AS t_address,
             t.email AS t_email, t.venue AS t_venue, t.logo AS t_logo,
             t.created_at AS t_created_at, t.updated_at AS t_updated_at
           FROM users u
           JOIN tenants t ON t.id = u.tenant_id
           WHERE LOWER(u.username) = ? AND u.is_active = 1
           LIMIT 25`
        )
        .bind(username)
        .all<Record<string, unknown>>();

      let candidates = candidateRes.results || [];

      if (workspaceQueryRaw) {
        const normalizedIdQuery = normalizeTenantIdInput(workspaceQueryRaw);
        const lowerNameQuery = workspaceQueryRaw.replace(/\s+/g, ' ').trim().toLowerCase();

        const exactMatches = candidates.filter((row) => {
          const tId = String(row.t_id || '').toUpperCase();
          const tName = String(row.t_name || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return (normalizedIdQuery && tId === normalizedIdQuery) || tName === lowerNameQuery;
        });

        if (exactMatches.length > 0) {
          candidates = exactMatches;
        } else {
          candidates = candidates.filter((row) => {
            const tName = String(row.t_name || '').replace(/\s+/g, ' ').trim().toLowerCase();
            return tName.includes(lowerNameQuery);
          });
        }
      }

      const verifiedMatches: Record<string, unknown>[] = [];
      for (const row of candidates) {
        const ok = await verifyPinHash(pin, String(row.pin_hash || ''));
        if (ok) {
          verifiedMatches.push(row);
        }
      }

      if (verifiedMatches.length === 0) {
        const [ipRes, acctRes] = await Promise.all([
          recordRateLimitAttempt(ctx.db, ipFailKey, nowMs, {
            maxAttempts: IP_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          }),
          recordRateLimitAttempt(ctx.db, acctRateKey, nowMs, {
            maxAttempts: ACCOUNT_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          }),
          recordRateLimitAttempt(ctx.db, acctUserWideKey, nowMs, {
            maxAttempts: ACCOUNT_MAX_FAILURES + 2,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          })
        ]);
        if (acctRes.locked || ipRes.locked) {
          const waitSec = Math.max(acctRes.retryAfterSeconds, ipRes.retryAfterSeconds);
          return tooManyRequestsResponse(
            waitSec,
            `Too many invalid PIN attempts. Account access temporarily locked for ${Math.ceil(waitSec / 60)} minute(s).`
          );
        }
        return jsonResponse({ error: 'Invalid username, church name, or PIN.' }, 401);
      }

      if (verifiedMatches.length > 1) {
        return jsonResponse(
          {
            error: 'Multiple church workspaces matched this username and PIN. Please enter your Church Name above to sign in to the right church.',
            requiresChurchName: true
          },
          409
        );
      }

      await Promise.all([clearRateLimit(ctx.db, acctRateKey), clearRateLimit(ctx.db, acctUserWideKey)]);

      const matched = verifiedMatches[0];
      const tenantId = String(matched.t_id);
      const isLegacyPin = pin.length < 6;
      const now = new Date(nowMs).toISOString();

      // Track PIN length and force mandatory 6+ digit upgrade for legacy (<6 digit) users
      if (isLegacyPin || matched.pin_length === null || matched.pin_length === undefined || Number(matched.pin_length) !== pin.length) {
        await ctx.db
          .prepare(
            `UPDATE users
             SET pin_length = ?, must_change_pin = CASE WHEN ? = 1 THEN 1 ELSE must_change_pin END, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(pin.length, isLegacyPin ? 1 : 0, now, String(matched.id), tenantId)
          .run();
      }

      const dbUser: Record<string, unknown> = {
        id: matched.id,
        tenant_id: matched.tenant_id,
        full_name: matched.full_name,
        username: matched.username,
        role: matched.role,
        profile_image: matched.profile_image,
        phone: matched.phone,
        email: matched.email,
        position: matched.position,
        is_active: matched.is_active,
        must_change_pin: isLegacyPin ? 1 : matched.must_change_pin,
        pin_length: pin.length,
        pin_updated_at: matched.pin_updated_at,
        created_at: matched.created_at
      };
      const dbTenant: Record<string, unknown> = {
        id: matched.t_id,
        name: matched.t_name,
        branch: matched.t_branch,
        district: matched.t_district,
        province: matched.t_province,
        phone: matched.t_phone,
        address: matched.t_address,
        email: matched.t_email,
        venue: matched.t_venue,
        logo: matched.t_logo,
        created_at: matched.t_created_at,
        updated_at: matched.t_updated_at
      };

      const role = String(dbUser.role) as UserRole;
      const claims: AuthSessionClaims = {
        userId: String(dbUser.id),
        tenantId,
        username: String(dbUser.username),
        fullName: String(dbUser.full_name),
        role,
        exp: nowMs + SESSION_TTL_MS
      };
      const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
      const token = await signSessionToken(claims, secret);

      return jsonResponse({
        token,
        user: formatPublicUser(dbUser),
        tenant: formatTenant(dbTenant)
      }, 200, {
        'Set-Cookie': buildSessionCookieHeader(request, token, SESSION_TTL_SECONDS)
      });
    }

    // 4. Verify Current PIN (Rate-Limited, unlocks idle screen & detects legacy <6 digit PIN migration)
    if (path === '/api/auth/verify-pin' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const nowMs = getNowMs();
      const clientIp = extractClientIp(request);
      const acctRateKey = `acct:uid:${auth.claims.tenantId}:${auth.claims.userId}`;
      const ipFailKey = `ip:${clientIp}:auth-fail`;

      const [acctLock, ipLock] = await Promise.all([
        checkRateLimitLock(ctx.db, acctRateKey, nowMs),
        checkRateLimitLock(ctx.db, ipFailKey, nowMs)
      ]);
      if (acctLock.blocked || ipLock.blocked) {
        const waitSec = Math.max(acctLock.retryAfterSeconds, ipLock.retryAfterSeconds);
        return tooManyRequestsResponse(
          waitSec,
          `Too many failed PIN attempts. Verification locked for ${Math.ceil(waitSec / 60)} minute(s).`
        );
      }

      const body = await readJsonBody(request);
      const pin = validateLoginOrCurrentPin(String(body?.pin || ''));
      if (!pin) return jsonResponse({ error: 'Valid numeric PIN is required.' }, 400);

      const row = await ctx.db
        .prepare('SELECT pin_hash, pin_length, must_change_pin FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      if (!row) return jsonResponse({ error: 'User not found' }, 404);
      const ok = await verifyPinHash(pin, String(row.pin_hash || ''));
      if (!ok) {
        const [acctRes, ipRes] = await Promise.all([
          recordRateLimitAttempt(ctx.db, acctRateKey, nowMs, {
            maxAttempts: ACCOUNT_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          }),
          recordRateLimitAttempt(ctx.db, ipFailKey, nowMs, {
            maxAttempts: IP_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          })
        ]);
        if (acctRes.locked || ipRes.locked) {
          const waitSec = Math.max(acctRes.retryAfterSeconds, ipRes.retryAfterSeconds);
          return tooManyRequestsResponse(
            waitSec,
            `Too many invalid PIN attempts. Locked for ${Math.ceil(waitSec / 60)} minute(s).`
          );
        }
        return jsonResponse({ error: 'Invalid security PIN.' }, 401);
      }

      await clearRateLimit(ctx.db, acctRateKey);

      const isLegacyPin = pin.length < 6;
      const now = new Date(nowMs).toISOString();
      if (isLegacyPin || row.pin_length === null || Number(row.pin_length) !== pin.length) {
        await ctx.db
          .prepare(
            `UPDATE users
             SET pin_length = ?, must_change_pin = CASE WHEN ? = 1 THEN 1 ELSE must_change_pin END, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(pin.length, isLegacyPin ? 1 : 0, now, auth.claims.userId, auth.claims.tenantId)
          .run();
      }

      const freshUser = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      return jsonResponse({
        ok: true,
        user: freshUser ? formatPublicUser(freshUser) : formatPublicUser(auth.dbUser),
        requiresPinUpgrade: isLegacyPin
      });
    }

    // 5. Current Session Profile (+ sliding 30-day session renewal from HttpOnly cookie or Bearer token)
    if (path === '/api/auth/me' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      let responseToken = auth.token;
      const extraHeaders: Record<string, string> = {};
      const remainingMs = auth.claims.exp - Date.now();
      if (remainingMs < SESSION_RENEW_THRESHOLD_MS) {
        const renewedClaims: AuthSessionClaims = {
          userId: String(auth.dbUser.id),
          tenantId: auth.claims.tenantId,
          username: String(auth.dbUser.username),
          fullName: String(auth.dbUser.full_name),
          role: String(auth.dbUser.role) as UserRole,
          exp: Date.now() + SESSION_TTL_MS
        };
        const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
        responseToken = await signSessionToken(renewedClaims, secret);
        extraHeaders['Set-Cookie'] = buildSessionCookieHeader(request, responseToken, SESSION_TTL_SECONDS);
      }

      return jsonResponse({
        token: responseToken,
        user: formatPublicUser(auth.dbUser),
        tenant: formatTenant(auth.dbTenant)
      }, 200, extraHeaders);
    }

    // 5b. Logout (clears HttpOnly session cookie)
    if (path === '/api/auth/logout' && method === 'POST') {
      if (!hasValidCookieMutationCsrf(request)) {
        return jsonResponse({ error: 'CSRF validation failed' }, 403);
      }
      return jsonResponse({ ok: true }, 200, {
        'Set-Cookie': buildSessionCookieHeader(request, '', 0)
      });
    }

    // 5c. First-Login PIN Resolution or Voluntary Self PIN Change
    if (path === '/api/auth/change-pin' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const nowMs = getNowMs();
      const clientIp = extractClientIp(request);
      const acctRateKey = `acct:uid:${auth.claims.tenantId}:${auth.claims.userId}`;
      const ipFailKey = `ip:${clientIp}:auth-fail`;

      const [acctLock, ipLock] = await Promise.all([
        checkRateLimitLock(ctx.db, acctRateKey, nowMs),
        checkRateLimitLock(ctx.db, ipFailKey, nowMs)
      ]);
      if (acctLock.blocked || ipLock.blocked) {
        const waitSec = Math.max(acctLock.retryAfterSeconds, ipLock.retryAfterSeconds);
        return tooManyRequestsResponse(
          waitSec,
          `Too many failed PIN attempts. Locked for ${Math.ceil(waitSec / 60)} minute(s).`
        );
      }

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const action = String(body.action || 'change');
      const now = new Date(nowMs).toISOString();

      const row = await ctx.db
        .prepare('SELECT pin_hash, must_change_pin, pin_length FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      if (!row) return jsonResponse({ error: 'User account not found.' }, 404);

      if (action === 'keep') {
        const storedLen = row.pin_length !== null && row.pin_length !== undefined ? Number(row.pin_length) : null;
        if (storedLen === null || storedLen < 6) {
          return jsonResponse({
            error: 'Security policy requires at least 6 numeric digits. Legacy 4-digit PINs cannot be kept; please set a new 6+ digit PIN.'
          }, 400);
        }

        await ctx.db
          .prepare('UPDATE users SET must_change_pin = 0, pin_updated_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
          .bind(now, now, auth.claims.userId, auth.claims.tenantId)
          .run();

        await ctx.db
          .prepare(`UPDATE pin_resets SET status = 'completed' WHERE tenant_id = ? AND user_id = ? AND status = 'pending'`)
          .bind(auth.claims.tenantId, auth.claims.userId)
          .run();

        const pinReset = await recordPinResetAudit(ctx.db, {
          tenantId: auth.claims.tenantId,
          userId: auth.claims.userId,
          resetType: 'first_login_kept',
          initiatedByUserId: auth.claims.userId,
          status: 'completed',
          createdAt: now
        });

        const updated = await ctx.db
          .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
          .bind(auth.claims.userId, auth.claims.tenantId)
          .first<Record<string, unknown>>();

        const claims: AuthSessionClaims = {
          userId: String(updated!.id),
          tenantId: auth.claims.tenantId,
          username: String(updated!.username),
          fullName: String(updated!.full_name),
          role: String(updated!.role) as UserRole,
          exp: nowMs + SESSION_TTL_MS
        };
        const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
        const freshToken = await signSessionToken(claims, secret);

        return jsonResponse(
          { ok: true, token: freshToken, user: formatPublicUser(updated!), pinReset },
          200,
          { 'Set-Cookie': buildSessionCookieHeader(request, freshToken, SESSION_TTL_SECONDS) }
        );
      }

      const newPin = validateNewPin(String(body.newPin || ''));
      if (!newPin) {
        return jsonResponse({ error: 'New PIN must be at least 6 numeric digits (6–12 digits).' }, 400);
      }

      const isFirstLoginPending = Number(row.must_change_pin) === 1;
      if (!isFirstLoginPending) {
        const currentPin = validateLoginOrCurrentPin(String(body.currentPin || ''));
        if (!currentPin) {
          return jsonResponse({ error: 'Current numeric PIN is required.' }, 400);
        }
        const currentMatches = await verifyPinHash(currentPin, String(row.pin_hash || ''));
        if (!currentMatches) {
          const [acctRes, ipRes] = await Promise.all([
            recordRateLimitAttempt(ctx.db, acctRateKey, nowMs, {
              maxAttempts: ACCOUNT_MAX_FAILURES,
              windowMs: RATE_LIMIT_WINDOW_MS,
              lockoutMs: BASE_LOCKOUT_MS
            }),
            recordRateLimitAttempt(ctx.db, ipFailKey, nowMs, {
              maxAttempts: IP_MAX_FAILURES,
              windowMs: RATE_LIMIT_WINDOW_MS,
              lockoutMs: BASE_LOCKOUT_MS
            })
          ]);
          if (acctRes.locked || ipRes.locked) {
            const waitSec = Math.max(acctRes.retryAfterSeconds, ipRes.retryAfterSeconds);
            return tooManyRequestsResponse(
              waitSec,
              `Too many incorrect PIN attempts. Locked for ${Math.ceil(waitSec / 60)} minute(s).`
            );
          }
          return jsonResponse({ error: 'Current PIN is incorrect.' }, 401);
        }
        await clearRateLimit(ctx.db, acctRateKey);
      }

      const newHash = await hashPin(newPin);
      await ctx.db
        .prepare('UPDATE users SET pin_hash = ?, must_change_pin = 0, pin_length = ?, pin_updated_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .bind(newHash, newPin.length, now, now, auth.claims.userId, auth.claims.tenantId)
        .run();

      await ctx.db
        .prepare(`UPDATE pin_resets SET status = 'completed' WHERE tenant_id = ? AND user_id = ? AND status = 'pending'`)
        .bind(auth.claims.tenantId, auth.claims.userId)
        .run();

      const pinReset = await recordPinResetAudit(ctx.db, {
        tenantId: auth.claims.tenantId,
        userId: auth.claims.userId,
        resetType: isFirstLoginPending ? 'first_login_reset' : 'user_self_change',
        initiatedByUserId: auth.claims.userId,
        status: 'completed',
        createdAt: now
      });

      const updated = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      const claims: AuthSessionClaims = {
        userId: String(updated!.id),
        tenantId: auth.claims.tenantId,
        username: String(updated!.username),
        fullName: String(updated!.full_name),
        role: String(updated!.role) as UserRole,
        exp: nowMs + SESSION_TTL_MS
      };
      const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
      const freshToken = await signSessionToken(claims, secret);

      return jsonResponse(
        { ok: true, token: freshToken, user: formatPublicUser(updated!), pinReset },
        200,
        { 'Set-Cookie': buildSessionCookieHeader(request, freshToken, SESSION_TTL_SECONDS) }
      );
    }

    // 5d. Credential-Verified First-Time User / Self-Service PIN Reset (Rate-Limited, supports 4-digit current PIN -> 6+ digit new PIN)
    if (path === '/api/auth/first-time-pin-reset' && method === 'POST') {
      const nowMs = getNowMs();
      const clientIp = extractClientIp(request);
      const ipBurstKey = `ip:${clientIp}:auth-burst`;
      const ipFailKey = `ip:${clientIp}:auth-fail`;

      const ipLockCheck = await checkRateLimitLock(ctx.db, ipFailKey, nowMs);
      if (ipLockCheck.blocked) {
        return tooManyRequestsResponse(
          ipLockCheck.retryAfterSeconds,
          `Too many failed attempts from this network. Try again in ${Math.ceil(ipLockCheck.retryAfterSeconds / 60)} minute(s).`
        );
      }
      const burstCheck = await recordRateLimitAttempt(ctx.db, ipBurstKey, nowMs, {
        maxAttempts: IP_MAX_BURST_REQUESTS,
        windowMs: IP_BURST_WINDOW_MS,
        lockoutMs: 5 * 60 * 1000
      });
      if (burstCheck.locked) {
        return tooManyRequestsResponse(burstCheck.retryAfterSeconds, 'Too many requests from this IP. Try again shortly.');
      }

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const explicitTenantIdRaw = String(body.tenantId || '').trim();
      const workspaceQueryRaw = String(body.churchName || body.workspace || explicitTenantIdRaw || '').trim();
      const username = validateUsername(String(body.username || ''));
      const currentPin = validateLoginOrCurrentPin(String(body.currentPin || ''));
      const newPin = validateNewPin(String(body.newPin || ''));

      if (!username || !currentPin) {
        return jsonResponse({ error: 'Valid username and current PIN are required.' }, 400);
      }
      if (!newPin) {
        return jsonResponse({ error: 'New PIN must be at least 6 numeric digits (6–12 digits).' }, 400);
      }

      const acctScope = workspaceQueryRaw ? normalizeTenantIdInput(workspaceQueryRaw) || workspaceQueryRaw.toLowerCase().slice(0, 48) : 'global';
      const acctRateKey = `acct:login:${acctScope}:${username}`;
      const acctUserWideKey = `acct:login:user:${username}`;

      const [acctLock1, acctLock2] = await Promise.all([
        checkRateLimitLock(ctx.db, acctRateKey, nowMs),
        checkRateLimitLock(ctx.db, acctUserWideKey, nowMs)
      ]);
      if (acctLock1.blocked || acctLock2.blocked) {
        const waitSec = Math.max(acctLock1.retryAfterSeconds, acctLock2.retryAfterSeconds);
        return tooManyRequestsResponse(
          waitSec,
          `Account temporarily locked due to repeated invalid PIN attempts. Try again in ${Math.ceil(waitSec / 60)} minute(s).`
        );
      }

      const candidateRes = await ctx.db
        .prepare(
          `SELECT
             u.id, u.tenant_id, u.full_name, u.username, u.pin_hash, u.role, u.profile_image,
             u.phone, u.email, u.position, u.is_active, u.must_change_pin, u.pin_length, u.pin_updated_at, u.created_at,
             t.id AS t_id, t.name AS t_name, t.branch AS t_branch, t.district AS t_district,
             t.province AS t_province, t.phone AS t_phone, t.address AS t_address,
             t.email AS t_email, t.venue AS t_venue, t.logo AS t_logo,
             t.created_at AS t_created_at, t.updated_at AS t_updated_at
           FROM users u
           JOIN tenants t ON t.id = u.tenant_id
           WHERE LOWER(u.username) = ? AND u.is_active = 1
           LIMIT 25`
        )
        .bind(username)
        .all<Record<string, unknown>>();

      let candidates = candidateRes.results || [];
      if (workspaceQueryRaw) {
        const normalizedIdQuery = normalizeTenantIdInput(workspaceQueryRaw);
        const lowerNameQuery = workspaceQueryRaw.replace(/\s+/g, ' ').trim().toLowerCase();
        const exactMatches = candidates.filter((row) => {
          const tId = String(row.t_id || '').toUpperCase();
          const tName = String(row.t_name || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return (normalizedIdQuery && tId === normalizedIdQuery) || tName === lowerNameQuery;
        });
        candidates =
          exactMatches.length > 0
            ? exactMatches
            : candidates.filter((row) =>
                String(row.t_name || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(lowerNameQuery)
              );
      }

      const verifiedMatches: Record<string, unknown>[] = [];
      for (const row of candidates) {
        if (await verifyPinHash(currentPin, String(row.pin_hash || ''))) {
          verifiedMatches.push(row);
        }
      }

      if (verifiedMatches.length === 0) {
        const [ipRes, acctRes] = await Promise.all([
          recordRateLimitAttempt(ctx.db, ipFailKey, nowMs, {
            maxAttempts: IP_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          }),
          recordRateLimitAttempt(ctx.db, acctRateKey, nowMs, {
            maxAttempts: ACCOUNT_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          }),
          recordRateLimitAttempt(ctx.db, acctUserWideKey, nowMs, {
            maxAttempts: ACCOUNT_MAX_FAILURES + 2,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          })
        ]);
        if (acctRes.locked || ipRes.locked) {
          const waitSec = Math.max(acctRes.retryAfterSeconds, ipRes.retryAfterSeconds);
          return tooManyRequestsResponse(
            waitSec,
            `Too many failed PIN attempts. Locked for ${Math.ceil(waitSec / 60)} minute(s).`
          );
        }
        return jsonResponse({ error: 'Invalid username, church name, or current PIN.' }, 401);
      }

      if (verifiedMatches.length > 1) {
        return jsonResponse(
          {
            error: 'Multiple church workspaces matched this username and PIN. Enter your Church Name to reset the right account.',
            requiresChurchName: true
          },
          409
        );
      }

      await Promise.all([clearRateLimit(ctx.db, acctRateKey), clearRateLimit(ctx.db, acctUserWideKey)]);

      const matched = verifiedMatches[0];
      const userId = String(matched.id);
      const tenantId = String(matched.t_id);
      const wasFirstLogin = Number(matched.must_change_pin) === 1;
      const now = new Date(nowMs).toISOString();
      const newHash = await hashPin(newPin);

      await ctx.db
        .prepare('UPDATE users SET pin_hash = ?, must_change_pin = 0, pin_length = ?, pin_updated_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .bind(newHash, newPin.length, now, now, userId, tenantId)
        .run();

      await ctx.db
        .prepare(`UPDATE pin_resets SET status = 'completed' WHERE tenant_id = ? AND user_id = ? AND status = 'pending'`)
        .bind(tenantId, userId)
        .run();

      const pinReset = await recordPinResetAudit(ctx.db, {
        tenantId,
        userId,
        resetType: wasFirstLogin ? 'first_login_reset' : 'user_self_change',
        initiatedByUserId: userId,
        status: 'completed',
        createdAt: now
      });

      const updatedUserRow = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(userId, tenantId)
        .first<Record<string, unknown>>();

      const dbTenant: Record<string, unknown> = {
        id: matched.t_id,
        name: matched.t_name,
        branch: matched.t_branch,
        district: matched.t_district,
        province: matched.t_province,
        phone: matched.t_phone,
        address: matched.t_address,
        email: matched.t_email,
        venue: matched.t_venue,
        logo: matched.t_logo,
        created_at: matched.t_created_at,
        updated_at: matched.t_updated_at
      };

      const role = String(updatedUserRow!.role) as UserRole;
      const claims: AuthSessionClaims = {
        userId,
        tenantId,
        username: String(updatedUserRow!.username),
        fullName: String(updatedUserRow!.full_name),
        role,
        exp: nowMs + SESSION_TTL_MS
      };
      const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
      const freshToken = await signSessionToken(claims, secret);

      return jsonResponse(
        {
          ok: true,
          token: freshToken,
          user: formatPublicUser(updatedUserRow!),
          tenant: formatTenant(dbTenant),
          pinReset
        },
        200,
        { 'Set-Cookie': buildSessionCookieHeader(request, freshToken, SESSION_TTL_SECONDS) }
      );
    }

    // 6. List Users in Tenant (Workspace Directory for Authenticated Users)
    if (path === '/api/users' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const res = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC')
        .bind(auth.claims.tenantId)
        .all<Record<string, unknown>>();

      return jsonResponse({
        users: (res.results || []).map(formatPublicUser)
      });
    }

    // 7. Create User Account in Tenant (Admin or Secretary)
    if (path === '/api/users' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      if (auth.claims.role !== 'admin' && auth.claims.role !== 'secretary') {
        return jsonResponse({ error: 'Forbidden: Only Church Admins or Secretaries can create user accounts.' }, 403);
      }

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const fullName = String(body.fullName || '').trim();
      const username = validateUsername(String(body.username || ''));
      const pin = validateNewPin(String(body.pin || ''));
      const role = String(body.role || 'standard') as UserRole;

      if (!fullName || fullName.length < 2) {
        return jsonResponse({ error: 'Full name is required.' }, 400);
      }
      if (!username) {
        return jsonResponse({ error: 'Username must be 3–32 characters (letters, numbers, dot, underscore, hyphen).' }, 400);
      }
      if (!pin) {
        return jsonResponse({ error: 'Initial login PIN must be at least 6 numeric digits (6–12 digits).' }, 400);
      }
      if (!VALID_ROLES.has(role)) {
        return jsonResponse({ error: 'Invalid role selected.' }, 400);
      }
      if (auth.claims.role === 'secretary' && role === 'admin') {
        return jsonResponse({ error: 'Forbidden: Secretaries cannot create Church Admin accounts.' }, 403);
      }

      const dup = await ctx.db
        .prepare('SELECT id FROM users WHERE tenant_id = ? AND username = ?')
        .bind(auth.claims.tenantId, username)
        .first();
      if (dup) {
        return jsonResponse({ error: `Username "${username}" already exists in this church workspace.` }, 409);
      }

      const id = crypto.randomUUID();
      const now = new Date(getNowMs()).toISOString();
      const pinHash = await hashPin(pin);

      await ctx.db
        .prepare(
          `INSERT INTO users (id, tenant_id, full_name, username, pin_hash, role, is_active, must_change_pin, pin_length, pin_updated_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, NULL, ?, ?)`
        )
        .bind(id, auth.claims.tenantId, fullName, username, pinHash, role, pin.length, now, now)
        .run();

      await recordPinResetAudit(ctx.db, {
        tenantId: auth.claims.tenantId,
        userId: id,
        resetType: 'admin_reset',
        initiatedByUserId: auth.claims.userId,
        status: 'pending',
        createdAt: now
      });

      return jsonResponse({
        user: {
          id,
          tenantId: auth.claims.tenantId,
          fullName,
          username,
          role,
          profileImage: '',
          phone: '',
          email: '',
          position: '',
          isActive: true,
          mustChangePin: true,
          pinLength: pin.length,
          requiresPinUpgrade: false,
          pinUpdatedAt: null,
          createdAt: now
        }
      }, 201);
    }

    // 8. Update or Delete User Account in Tenant (Admin or Secretary)
    if (path.startsWith('/api/users/') && (method === 'PATCH' || method === 'DELETE')) {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      if (auth.claims.role !== 'admin' && auth.claims.role !== 'secretary') {
        return jsonResponse({ error: 'Forbidden: Only Church Admins or Secretaries can modify user accounts.' }, 403);
      }

      const targetId = path.slice('/api/users/'.length).trim();
      if (!targetId) return jsonResponse({ error: 'User ID required.' }, 400);

      const targetUser = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, is_active, must_change_pin, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(targetId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      if (!targetUser) {
        return jsonResponse({ error: 'User not found in this workspace.' }, 404);
      }

      if (auth.claims.role === 'secretary' && String(targetUser.role) === 'admin') {
        return jsonResponse({ error: 'Forbidden: Secretaries cannot modify or remove Church Admin accounts.' }, 403);
      }

      if (method === 'DELETE') {
        if (targetId === auth.claims.userId) {
          return jsonResponse({ error: 'You cannot delete your own active account.' }, 400);
        }
        await ctx.db
          .prepare('DELETE FROM users WHERE id = ? AND tenant_id = ?')
          .bind(targetId, auth.claims.tenantId)
          .run();
        return jsonResponse({ deleted: true, id: targetId });
      }

      // PATCH
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const currentUsername = String(targetUser.username || '').toLowerCase();
      const nextFullName = body.fullName !== undefined
        ? String(body.fullName).trim().slice(0, 100)
        : String(targetUser.full_name);
      let nextUsername = currentUsername;

      if (body.username !== undefined) {
        const rawUsernameInput = String(body.username).trim().toLowerCase();
        if (rawUsernameInput !== currentUsername && auth.claims.role !== 'admin') {
          return jsonResponse({ error: 'Forbidden: Only Church Admins can edit account usernames.' }, 403);
        }
        const validatedUsername = validateUsername(rawUsernameInput);
        if (!validatedUsername) {
          return jsonResponse({
            error: 'Username must be 3–32 characters (letters, numbers, dot, underscore, or hyphen).'
          }, 400);
        }
        if (validatedUsername !== currentUsername) {
          const dup = await ctx.db
            .prepare('SELECT id FROM users WHERE tenant_id = ? AND LOWER(username) = ? AND id != ?')
            .bind(auth.claims.tenantId, validatedUsername, targetId)
            .first();
          if (dup) {
            return jsonResponse({
              error: `Username "${validatedUsername}" already exists in this church workspace.`
            }, 409);
          }
        }
        nextUsername = validatedUsername;
      }

      if (nextFullName !== String(targetUser.full_name || '').trim() && auth.claims.role !== 'admin') {
        return jsonResponse({ error: 'Forbidden: Only Church Admins can edit user display names.' }, 403);
      }

      const nextRole = body.role !== undefined ? String(body.role) : String(targetUser.role);
      const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : Number(targetUser.is_active);
      const now = new Date().toISOString();

      if (!nextFullName || nextFullName.length < 2) {
        return jsonResponse({ error: 'Full name must be at least 2 characters.' }, 400);
      }
      if (!VALID_ROLES.has(nextRole)) {
        return jsonResponse({ error: 'Invalid role.' }, 400);
      }
      if (auth.claims.role === 'secretary' && nextRole === 'admin') {
        return jsonResponse({ error: 'Forbidden: Secretaries cannot assign Church Admin role.' }, 403);
      }

      // Prevent locking out the last active admin
      if (String(targetUser.role) === 'admin' && (nextRole !== 'admin' || nextActive === 0)) {
        const adminsRes = await ctx.db
          .prepare("SELECT id FROM users WHERE tenant_id = ? AND role = 'admin' AND is_active = 1")
          .bind(auth.claims.tenantId)
          .all<Record<string, unknown>>();
        const activeAdmins = adminsRes.results || [];
        if (activeAdmins.length <= 1 && activeAdmins.some(a => String(a.id) === targetId)) {
          return jsonResponse({ error: 'Workspace must maintain at least one active Administrator.' }, 400);
        }
      }

      const hasPinReset = body.pin !== undefined && String(body.pin).trim() !== '';
      if (hasPinReset) {
        const nextPin = validateNewPin(String(body.pin));
        if (!nextPin) return jsonResponse({ error: 'New PIN must be at least 6 numeric digits (6–12 digits).' }, 400);
        const newHash = await hashPin(nextPin);
        const resetMustChange =
          body.requirePinChange !== undefined
            ? body.requirePinChange
              ? 1
              : 0
            : targetId === auth.claims.userId
              ? 0
              : 1;
        await ctx.db
          .prepare(
            `UPDATE users
             SET full_name = ?, username = ?, role = ?, is_active = ?, pin_hash = ?, must_change_pin = ?, pin_length = ?, pin_updated_at = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(nextFullName, nextUsername, nextRole, nextActive, newHash, resetMustChange, nextPin.length, now, now, targetId, auth.claims.tenantId)
          .run();
        await recordPinResetAudit(ctx.db, {
          tenantId: auth.claims.tenantId,
          userId: targetId,
          resetType: targetId === auth.claims.userId ? 'user_self_change' : 'admin_reset',
          initiatedByUserId: auth.claims.userId,
          status: resetMustChange === 1 ? 'pending' : 'completed',
          createdAt: now
        });
      } else {
        await ctx.db
          .prepare(
            `UPDATE users
             SET full_name = ?, username = ?, role = ?, is_active = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(nextFullName, nextUsername, nextRole, nextActive, now, targetId, auth.claims.tenantId)
          .run();
      }

      if (nextFullName !== String(targetUser.full_name || '').trim()) {
        await ctx.db
          .prepare(
            `UPDATE settings_personal
             SET name = ?, updated_at = ?
             WHERE tenant_id = ? AND user_id = ? AND deleted_at IS NULL`
          )
          .bind(nextFullName, now, auth.claims.tenantId, targetId)
          .run();
      }

      const updated = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(targetId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      const publicUser = formatPublicUser(updated!);
      ctx.onTenantDataChanged?.(auth.claims.tenantId, 'user_updated');

      if (targetId === auth.claims.userId) {
        const refreshedClaims: AuthSessionClaims = {
          userId: publicUser.id,
          tenantId: publicUser.tenantId,
          username: publicUser.username,
          fullName: publicUser.fullName,
          role: publicUser.role as UserRole,
          exp: Date.now() + SESSION_TTL_MS
        };
        const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
        const freshToken = await signSessionToken(refreshedClaims, secret);
        return jsonResponse(
          { user: publicUser, token: freshToken },
          200,
          { 'Set-Cookie': buildSessionCookieHeader(request, freshToken, SESSION_TTL_SECONDS) }
        );
      }

      return jsonResponse({ user: publicUser });
    }

    // 9. Cloud Sync Push (Authenticated + RBAC Enforced per Table)
    if (path === '/api/sync/push' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const body = await readJsonBody(request);
      const changes = Array.isArray(body?.changes) ? body!.changes : null;
      if (!changes) return jsonResponse({ error: 'Expected changes array.' }, 400);

      const tenantId = auth.claims.tenantId;
      const role = auth.claims.role;
      const authorFullName = String(auth.dbUser.full_name || auth.claims.fullName || auth.claims.username);
      const authorAvatar = String(auth.dbUser.profile_image || '');
      const applied: string[] = [];
      const rejected: Array<{ syncId: string; table: string; reason: string }> = [];
      // Always use authoritative server clock so client clock skew never hides updates from other devices
      const batchBaseMs = Date.now();
      let itemSeq = 0;

      for (const rawItem of changes) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const table = String(item.table || '') as SyncTableName;
        const op = String(item.op || 'upsert');
        const syncId = String(item.syncId || '').trim();
        const updatedAt = new Date(batchBaseMs + itemSeq++).toISOString();
        const payload = (item.payload && typeof item.payload === 'object' ? item.payload : {}) as Record<string, unknown>;

        if (!syncId || syncId.length > 128) continue;

        if (!VALID_SYNC_TABLES.has(table)) {
          rejected.push({ syncId, table: String(table), reason: 'Unsupported sync table.' });
          continue;
        }
        if (op !== 'upsert' && op !== 'delete') {
          rejected.push({ syncId, table, reason: 'Unsupported sync operation.' });
          continue;
        }
        if (table === 'bible_versions' && op === 'delete' && role !== 'admin' && role !== 'secretary') {
          rejected.push({ syncId, table, reason: 'Forbidden: Only Church Admins or Secretaries may remove shared Bible modules.' });
          continue;
        }

        const isFinanceYouthEligibilityUpdate =
          role === 'finance_secretary' &&
          table === 'members' &&
          op === 'upsert';

        if (!canMutateTable(role, table) && !isFinanceYouthEligibilityUpdate) {
          rejected.push({
            syncId,
            table,
            reason: `Role "${role}" does not have write permission for ${table}.`
          });
          continue;
        }

        try {
          if (op === 'delete') {
            const deletedAt = updatedAt;
            switch (table) {
              case 'members':
              await ctx.db.prepare('UPDATE members SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'events':
              await ctx.db.prepare('UPDATE events SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'transactions':
              if (role === 'welfare_officer') {
                const existingTx = await ctx.db
                  .prepare('SELECT category, event_sync_id FROM transactions WHERE tenant_id = ? AND sync_id = ?')
                  .bind(tenantId, syncId)
                  .first<{ category?: string; event_sync_id?: string | null }>();
                if (existingTx && !isWelfareTransactionCategoryAllowed(existingTx.category, existingTx.event_sync_id)) {
                  rejected.push({
                    syncId,
                    table,
                    reason: 'Forbidden: Welfare Officers may only manage Welfare fund transactions (Charity, Funeral Help, Health & Injuries, or custom Welfare entries).'
                  });
                  break;
                }
              }
              await ctx.db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'settings_church':
              await ctx.db.prepare('UPDATE settings_church SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'settings_personal':
              if (role === 'admin') {
                await ctx.db.prepare('UPDATE settings_personal SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
                applied.push(syncId);
              } else {
                const ownRow = await ctx.db
                  .prepare('SELECT user_id FROM settings_personal WHERE tenant_id = ? AND sync_id = ?')
                  .bind(tenantId, syncId)
                  .first<{ user_id?: string }>();
                if (ownRow && ownRow.user_id && String(ownRow.user_id) !== auth.claims.userId) {
                  rejected.push({ syncId, table, reason: 'Forbidden: Cannot delete another user’s personal profile.' });
                } else {
                  await ctx.db.prepare('UPDATE settings_personal SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ? AND user_id = ?').bind(deletedAt, updatedAt, tenantId, syncId, auth.claims.userId).run();
                  applied.push(syncId);
                }
              }
              break;
            case 'bible_interactions':
              await ctx.db.prepare('UPDATE bible_interactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'study_notes':
              await ctx.db.prepare('UPDATE study_notes SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'study_topics':
              await ctx.db.prepare('UPDATE study_topics SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'reading_progress':
              await ctx.db.prepare('UPDATE reading_progress SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'bible_versions':
              await ctx.db.prepare('DELETE FROM bible_version_chunks WHERE tenant_id = ? AND version_sync_id = ?').bind(tenantId, syncId).run();
              await ctx.db.prepare('UPDATE bible_versions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'church_notices': {
              const existingNotice = await ctx.db
                .prepare('SELECT author_user_id FROM church_notices WHERE tenant_id = ? AND sync_id = ?')
                .bind(tenantId, syncId)
                .first<{ author_user_id?: string }>();
              if (!existingNotice) {
                applied.push(syncId);
              } else if (role !== 'admin' && String(existingNotice.author_user_id) !== auth.claims.userId) {
                rejected.push({ syncId, table, reason: 'Forbidden: Only the composer or an Admin can delete this notice.' });
              } else {
                await ctx.db.prepare('UPDATE church_notices SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
                await ctx.db.prepare('UPDATE notice_replies SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND notice_sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
                applied.push(syncId);
              }
              break;
            }
            case 'notice_replies': {
              const existingReply = await ctx.db
                .prepare('SELECT author_user_id FROM notice_replies WHERE tenant_id = ? AND sync_id = ?')
                .bind(tenantId, syncId)
                .first<{ author_user_id?: string }>();
              if (!existingReply) {
                applied.push(syncId);
              } else if (role !== 'admin' && String(existingReply.author_user_id) !== auth.claims.userId) {
                rejected.push({ syncId, table, reason: 'Forbidden: Only the reply author or an Admin can delete this reply.' });
              } else {
                await ctx.db.prepare('UPDATE notice_replies SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
                applied.push(syncId);
              }
              break;
            }
          }
          continue;
        }

        // Upsert (INSERT OR REPLACE parameterized strictly per table)
        switch (table) {
          case 'members': {
            if (role === 'finance_secretary') {
              const existingMember = await ctx.db
                .prepare('SELECT member_group FROM members WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
                .bind(tenantId, syncId)
                .first<{ member_group?: string }>();
              if (!existingMember) {
                rejected.push({ syncId, table, reason: 'Finance Secretary cannot create new member records.' });
                break;
              }
              if (String(existingMember.member_group || '') !== 'Youth') {
                rejected.push({ syncId, table, reason: 'Finance Secretary may only update contribution eligibility for Youth members.' });
                break;
              }
              await ctx.db
                .prepare(
                  `UPDATE members
                   SET contribution_eligible = ?, updated_at = ?
                   WHERE tenant_id = ? AND sync_id = ? AND member_group = 'Youth' AND deleted_at IS NULL`
                )
                .bind(payload.contributionEligible ? 1 : 0, updatedAt, tenantId, syncId)
                .run();
              applied.push(syncId);
              break;
            }
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO members
                 (sync_id, tenant_id, full_name, position, gender, member_group, phone, email, address, dob, contribution_eligible, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.fullName || ''),
                String(payload.position || ''),
                String(payload.gender || 'Male'),
                String(payload.group || 'Adult'),
                String(payload.phone || ''),
                String(payload.email || ''),
                String(payload.address || ''),
                String(payload.dob || ''),
                payload.contributionEligible ? 1 : 0,
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;
          }

          case 'events':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO events
                 (sync_id, tenant_id, name, venue, date, end_date, time, expected_contribution, reminder_set, rsvps_json, category, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.name || ''),
                String(payload.venue || ''),
                String(payload.date || ''),
                String(payload.endDate || ''),
                String(payload.time || ''),
                Number(payload.expectedContribution || 0),
                payload.reminderSet ? 1 : 0,
                JSON.stringify(payload.rsvps && typeof payload.rsvps === 'object' ? payload.rsvps : {}),
                String(payload.category || 'Service'),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

          case 'transactions': {
            const txCategory = String(payload.category || '').trim();
            const txEventSyncId = payload.eventSyncId ? String(payload.eventSyncId) : null;
            if (role === 'welfare_officer' && !isWelfareTransactionCategoryAllowed(txCategory, txEventSyncId)) {
              rejected.push({
                syncId,
                table,
                reason: 'Forbidden: Welfare Officers may only record or update Welfare categories (Charity for The Needy, Funeral Help, Health & Injuries, or custom Welfare categories).'
              });
              break;
            }
            const sanitizedFamilySyncIds = Array.isArray(payload.familyMemberSyncIds)
              ? Array.from(new Set(
                  payload.familyMemberSyncIds
                    .map(id => String(id || '').trim())
                    .filter(id => id.length > 0 && id.length <= 128)
                ))
              : [];
            const sanitizedFamilyLabel = String(payload.familyLabel || '').trim().slice(0, 120);
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO transactions
                 (sync_id, tenant_id, type, category, amount, event_sync_id, member_sync_id, family_member_sync_ids_json, family_label, date, notes, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                payload.type === 'expense' ? 'expense' : 'income',
                txCategory,
                Number(payload.amount || 0),
                txEventSyncId,
                payload.memberSyncId ? String(payload.memberSyncId) : null,
                JSON.stringify(sanitizedFamilySyncIds),
                sanitizedFamilyLabel,
                String(payload.date || new Date().toISOString().split('T')[0]),
                String(payload.notes || ''),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;
          }

          case 'settings_church': {
            // Canonicalize to a single settings_church row per tenant
            await ctx.db
              .prepare(
                `UPDATE settings_church SET deleted_at = ?, updated_at = ?
                 WHERE tenant_id = ? AND sync_id != ? AND deleted_at IS NULL`
              )
              .bind(updatedAt, updatedAt, tenantId, syncId)
              .run();

            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO settings_church
                 (sync_id, tenant_id, name, logo, branch, district, province, phone, address, email, venue, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.name || ''),
                String(payload.logo || ''),
                String(payload.branch || ''),
                String(payload.district || ''),
                String(payload.province || ''),
                String(payload.phone || ''),
                String(payload.address || ''),
                String(payload.email || ''),
                String(payload.venue || ''),
                updatedAt
              )
              .run();

            // Keep tenants table in sync with church profile metadata
            await ctx.db
              .prepare(
                `UPDATE tenants
                 SET name = ?, logo = ?, branch = ?, district = ?, province = ?, phone = ?, address = ?, email = ?, venue = ?, updated_at = ?
                 WHERE id = ?`
              )
              .bind(
                String(payload.name || auth.dbTenant.name || ''),
                String(payload.logo || ''),
                String(payload.branch || ''),
                String(payload.district || ''),
                String(payload.province || ''),
                String(payload.phone || ''),
                String(payload.address || ''),
                String(payload.email || ''),
                String(payload.venue || ''),
                updatedAt,
                tenantId
              )
              .run();
            applied.push(syncId);
            break;
          }

          case 'settings_personal': {
            // Row-level security: non-admins may only write their own personal profile row
            if (role !== 'admin') {
              const existingPersonal = await ctx.db
                .prepare('SELECT user_id FROM settings_personal WHERE tenant_id = ? AND sync_id = ?')
                .bind(tenantId, syncId)
                .first<{ user_id?: string }>();
              if (existingPersonal && existingPersonal.user_id && String(existingPersonal.user_id) !== auth.claims.userId) {
                rejected.push({ syncId, table, reason: 'Forbidden: Cannot modify another user’s personal profile.' });
                break;
              }
            }
            const targetUserId = role === 'admin' ? String(payload.userId || auth.claims.userId).trim() : auth.claims.userId;
            if (targetUserId !== auth.claims.userId) {
              const targetExistsInTenant = await ctx.db
                .prepare('SELECT id FROM users WHERE id = ? AND tenant_id = ?')
                .bind(targetUserId, tenantId)
                .first<{ id?: string }>();
              if (!targetExistsInTenant) {
                rejected.push({ syncId, table, reason: 'Target user does not belong to this workspace.' });
                break;
              }
            }
            const pName = String(payload.name || '');
            const pImage = String(payload.profileImage || '');
            const pPhone = String(payload.phone || '');
            const pEmail = String(payload.email || '');
            const pPosition = String(payload.position || '');

            // Canonicalize to a single active personal profile row per user in tenant
            if (targetUserId) {
              await ctx.db
                .prepare(
                  `UPDATE settings_personal SET deleted_at = ?, updated_at = ?
                   WHERE tenant_id = ? AND user_id = ? AND sync_id != ? AND deleted_at IS NULL`
                )
                .bind(updatedAt, updatedAt, tenantId, targetUserId, syncId)
                .run();
            }

            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO settings_personal
                 (sync_id, tenant_id, user_id, name, profile_image, phone, email, position, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                targetUserId,
                pName,
                pImage,
                pPhone,
                pEmail,
                pPosition,
                updatedAt
              )
              .run();

            // Propagate personal avatar & signature metadata to users table so all workspace members can see it
            if (targetUserId === auth.claims.userId || role === 'admin') {
              await ctx.db
                .prepare(
                  `UPDATE users
                   SET full_name = COALESCE(NULLIF(?, ''), full_name),
                       profile_image = ?,
                       phone = ?,
                       email = ?,
                       position = ?,
                       updated_at = ?
                   WHERE id = ? AND tenant_id = ?`
                )
                .bind(
                  pName,
                  pImage,
                  pPhone,
                  pEmail,
                  pPosition,
                  updatedAt,
                  targetUserId,
                  tenantId
                )
                .run();
            }
            applied.push(syncId);
            break;
          }

          case 'bible_interactions':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO bible_interactions
                 (sync_id, tenant_id, version, book, chapter, verse, type, color, notes, created_at, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.version || 'KJV'),
                String(payload.book || 'Genesis'),
                Number(payload.chapter || 1),
                Number(payload.verse || 1),
                payload.type === 'bookmark' ? 'bookmark' : 'highlight',
                String(payload.color || ''),
                String(payload.notes || ''),
                String(payload.createdAt || updatedAt),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

          case 'study_notes':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO study_notes
                 (sync_id, tenant_id, title, raw_content, html_content, linked_verses_json, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.title || 'Untitled Note'),
                String(payload.rawContent || ''),
                String(payload.htmlContent || ''),
                JSON.stringify(Array.isArray(payload.linkedVerses) ? payload.linkedVerses : []),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

          case 'study_topics':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO study_topics
                 (sync_id, tenant_id, title, description, category, verses_json, created_at, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.title || ''),
                String(payload.description || ''),
                String(payload.category || 'Faith'),
                JSON.stringify(Array.isArray(payload.verses) ? payload.verses : []),
                String(payload.createdAt || updatedAt),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

          case 'reading_progress':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO reading_progress
                 (sync_id, tenant_id, group_name, topic_sync_id, completed_verses_json, progress_percent, last_updated, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                String(payload.groupName || ''),
                String(payload.topicSyncId || ''),
                JSON.stringify(Array.isArray(payload.completedVerses) ? payload.completedVerses : []),
                Number(payload.progressPercent || 0),
                String(payload.lastUpdated || updatedAt),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

          case 'bible_versions': {
            const abbr = String(payload.versionAbbreviation || '').trim().toUpperCase();
            const versionName = String(payload.versionName || '');
            const incomingBooks = (payload.booksData && typeof payload.booksData === 'object' ? payload.booksData : {}) as Record<string, unknown>;
            const incomingBookCount = Object.keys(incomingBooks).length;

            // Do not allow a sparse offline backup to overwrite an already stored fuller edition on the server
            if (abbr) {
              const existingVer = await ctx.db
                .prepare('SELECT sync_id, version_name, chunk_count, LENGTH(books_json) AS books_len FROM bible_versions WHERE tenant_id = ? AND UPPER(version_abbreviation) = ? AND deleted_at IS NULL')
                .bind(tenantId, abbr)
                .first<Record<string, unknown>>();

              const isIncomingBackup = versionName.toLowerCase().includes('offline backup');
              const serverLooksFuller = existingVer && (
                Number(existingVer.chunk_count || 0) > 0 ||
                Number(existingVer.books_len || 0) > 150000 ||
                !String(existingVer.version_name || '').toLowerCase().includes('offline backup')
              );

              if (existingVer && isIncomingBackup && serverLooksFuller && incomingBookCount < 60) {
                applied.push(syncId);
                break;
              }
            }

            // Ensure single canonical record per versionAbbreviation in tenant
            if (abbr) {
              const staleRows = await ctx.db
                .prepare('SELECT sync_id FROM bible_versions WHERE tenant_id = ? AND UPPER(version_abbreviation) = ? AND sync_id != ?')
                .bind(tenantId, abbr, syncId)
                .all<Record<string, unknown>>();
              for (const stale of staleRows.results || []) {
                const staleId = String(stale.sync_id || '');
                if (!staleId) continue;
                await ctx.db.prepare('DELETE FROM bible_version_chunks WHERE tenant_id = ? AND version_sync_id = ?').bind(tenantId, staleId).run();
                await ctx.db.prepare('DELETE FROM bible_versions WHERE tenant_id = ? AND sync_id = ?').bind(tenantId, staleId).run();
              }
            }

            const booksJson = JSON.stringify(incomingBooks);
            const CHUNK_THRESHOLD = 450000;
            const CHUNK_SIZE = 350000;

            await ctx.db
              .prepare('DELETE FROM bible_version_chunks WHERE tenant_id = ? AND version_sync_id = ?')
              .bind(tenantId, syncId)
              .run();

            if (booksJson.length > CHUNK_THRESHOLD) {
              const totalChunks = Math.ceil(booksJson.length / CHUNK_SIZE);
              for (let idx = 0; idx < totalChunks; idx++) {
                const slice = booksJson.slice(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE);
                await ctx.db
                  .prepare(
                    `INSERT OR REPLACE INTO bible_version_chunks (tenant_id, version_sync_id, chunk_index, chunk_data)
                     VALUES (?, ?, ?, ?)`
                  )
                  .bind(tenantId, syncId, idx, slice)
                  .run();
              }

              await ctx.db
                .prepare(
                  `INSERT OR REPLACE INTO bible_versions
                   (sync_id, tenant_id, version_id, version_abbreviation, version_name, language, books_json, chunk_count, updated_at, deleted_at)
                   VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, NULL)`
                )
                .bind(
                  syncId,
                  tenantId,
                  String(payload.versionId || abbr || ''),
                  abbr || String(payload.versionAbbreviation || ''),
                  versionName,
                  String(payload.language || 'English'),
                  totalChunks,
                  updatedAt
                )
                .run();
            } else {
              await ctx.db
                .prepare(
                  `INSERT OR REPLACE INTO bible_versions
                   (sync_id, tenant_id, version_id, version_abbreviation, version_name, language, books_json, chunk_count, updated_at, deleted_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`
                )
                .bind(
                  syncId,
                  tenantId,
                  String(payload.versionId || abbr || ''),
                  abbr || String(payload.versionAbbreviation || ''),
                  versionName,
                  String(payload.language || 'English'),
                  booksJson,
                  updatedAt
                )
                .run();
            }
            applied.push(syncId);
            break;
          }

          case 'church_notices': {
            const heading = String(payload.heading || '').trim().slice(0, 200);
            const noticeBody = String(payload.body || '').trim().slice(0, 12000);
            if (!heading || !noticeBody) {
              rejected.push({ syncId, table, reason: 'Notice heading and message body are required.' });
              break;
            }
            const bannerRes = sanitizeBannerImage(payload.bannerImage);
            if (bannerRes.error) {
              rejected.push({ syncId, table, reason: bannerRes.error });
              break;
            }
            const attRes = sanitizeAttachments(payload.attachments);
            if (attRes.error) {
              rejected.push({ syncId, table, reason: attRes.error });
              break;
            }
            const taggedUsers = sanitizeTaggedUsers(payload.taggedUsers);

            const existing = await ctx.db
              .prepare('SELECT * FROM church_notices WHERE tenant_id = ? AND sync_id = ?')
              .bind(tenantId, syncId)
              .first<Record<string, unknown>>();

            if (existing && !existing.deleted_at) {
              const isComposer = String(existing.author_user_id) === auth.claims.userId;
              if (!isComposer && role !== 'admin') {
                rejected.push({ syncId, table, reason: 'Forbidden: Only the original composer or a Church Admin can edit this notice.' });
                break;
              }
              const isAdminEdited = role === 'admin' ? 1 : Number(existing.is_admin_edited || 0);
              await ctx.db
                .prepare(
                  `UPDATE church_notices
                   SET heading = ?, body = ?, banner_image = ?, attachments_json = ?, tagged_users_json = ?,
                       edited_at = ?, edited_by_user_id = ?, edited_by_name = ?, edited_by_role = ?,
                       is_admin_edited = ?, updated_at = ?, deleted_at = NULL
                   WHERE tenant_id = ? AND sync_id = ?`
                )
                .bind(
                  heading,
                  noticeBody,
                  bannerRes.value,
                  JSON.stringify(attRes.value),
                  JSON.stringify(taggedUsers),
                  updatedAt,
                  auth.claims.userId,
                  authorFullName,
                  role,
                  isAdminEdited,
                  updatedAt,
                  tenantId,
                  syncId
                )
                .run();
            } else {
              await ctx.db
                .prepare(
                  `INSERT OR REPLACE INTO church_notices
                   (sync_id, tenant_id, heading, body, banner_image, attachments_json, tagged_users_json, likes_json,
                    author_user_id, author_name, author_role, author_avatar, created_at,
                    edited_at, edited_by_user_id, edited_by_name, edited_by_role, is_admin_edited, updated_at, deleted_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, NULL)`
                )
                .bind(
                  syncId,
                  tenantId,
                  heading,
                  noticeBody,
                  bannerRes.value,
                  JSON.stringify(attRes.value),
                  JSON.stringify(taggedUsers),
                  auth.claims.userId,
                  authorFullName,
                  role,
                  authorAvatar,
                  updatedAt,
                  updatedAt
                )
                .run();
            }
            applied.push(syncId);
            break;
          }

          case 'notice_replies': {
            const noticeSyncId = String(payload.noticeSyncId || '').trim();
            const replyBody = String(payload.body || '').trim().slice(0, 4000);
            if (!noticeSyncId || !replyBody) {
              rejected.push({ syncId, table, reason: 'Reply text and notice reference are required.' });
              break;
            }
            const parentNotice = await ctx.db
              .prepare('SELECT sync_id FROM church_notices WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
              .bind(tenantId, noticeSyncId)
              .first<{ sync_id?: string }>();
            if (!parentNotice) {
              rejected.push({ syncId, table, reason: 'Referenced notice does not exist.' });
              break;
            }
            const taggedUsers = sanitizeTaggedUsers(payload.taggedUsers);
            const existingReply = await ctx.db
              .prepare('SELECT author_user_id, created_at, author_name, author_role, author_avatar FROM notice_replies WHERE tenant_id = ? AND sync_id = ?')
              .bind(tenantId, syncId)
              .first<Record<string, unknown>>();

            if (existingReply) {
              if (String(existingReply.author_user_id) !== auth.claims.userId && role !== 'admin') {
                rejected.push({ syncId, table, reason: 'Forbidden: Only the reply author or an Admin can edit this reply.' });
                break;
              }
              await ctx.db
                .prepare(
                  `UPDATE notice_replies
                   SET body = ?, tagged_users_json = ?, updated_at = ?, deleted_at = NULL
                   WHERE tenant_id = ? AND sync_id = ?`
                )
                .bind(replyBody, JSON.stringify(taggedUsers), updatedAt, tenantId, syncId)
                .run();
            } else {
              await ctx.db
                .prepare(
                  `INSERT OR REPLACE INTO notice_replies
                   (sync_id, tenant_id, notice_sync_id, body, tagged_users_json,
                    author_user_id, author_name, author_role, author_avatar, created_at, updated_at, deleted_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
                )
                .bind(
                  syncId,
                  tenantId,
                  noticeSyncId,
                  replyBody,
                  JSON.stringify(taggedUsers),
                  auth.claims.userId,
                  authorFullName,
                  role,
                  authorAvatar,
                  updatedAt,
                  updatedAt
                )
                .run();
            }
            applied.push(syncId);
            break;
          }
        }
        } catch (itemErr: unknown) {
          const reason = itemErr instanceof Error ? itemErr.message : 'Database write error for sync item';
          console.warn(`[Sync Push Item Rejected] ${table}:${syncId}:`, reason);
          rejected.push({ syncId, table, reason: reason.slice(0, 220) });
        }
      }

      if (applied.length > 0) {
        ctx.onTenantDataChanged?.(tenantId, 'sync');
      }

      return jsonResponse({
        ok: true,
        applied,
        rejected,
        serverTime: new Date().toISOString()
      });
    }

    // 10. Cloud Sync Pull (Authenticated, Tenant-Isolated, Skew-Safe Window)
    if (path === '/api/sync/pull' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const tenantId = auth.claims.tenantId;
      // Capture watermark BEFORE querying so concurrent writes mid-pull are captured on the next cycle
      const pullWatermark = new Date().toISOString();
      const rawSince = (url.searchParams.get('since') || '').trim();
      const parsedSinceMs = rawSince ? Date.parse(rawSince) : NaN;
      const hasSince = rawSince.length > 0 && Number.isFinite(parsedSinceMs);
      // 2-second overlap protects against millisecond ties and inflight commits (client upsert is idempotent)
      const effectiveSince = hasSince ? new Date(Math.max(0, parsedSinceMs - 2000)).toISOString() : '';

      const queryTable = async (tableSqlWithSince: string, tableSqlAll: string) => {
        if (hasSince) {
          const res = await ctx.db.prepare(tableSqlWithSince).bind(tenantId, effectiveSince).all<Record<string, unknown>>();
          return res.results || [];
        }
        const res = await ctx.db.prepare(tableSqlAll).bind(tenantId).all<Record<string, unknown>>();
        return res.results || [];
      };

      const queryPersonalSettings = async () => {
        if (auth.claims.role === 'admin') {
          return queryTable(
            'SELECT * FROM settings_personal WHERE tenant_id = ? AND updated_at >= ?',
            'SELECT * FROM settings_personal WHERE tenant_id = ? AND deleted_at IS NULL'
          );
        }
        if (hasSince) {
          const res = await ctx.db
            .prepare('SELECT * FROM settings_personal WHERE tenant_id = ? AND user_id = ? AND updated_at >= ?')
            .bind(tenantId, auth.claims.userId, effectiveSince)
            .all<Record<string, unknown>>();
          return res.results || [];
        }
        const res = await ctx.db
          .prepare('SELECT * FROM settings_personal WHERE tenant_id = ? AND user_id = ? AND deleted_at IS NULL')
          .bind(tenantId, auth.claims.userId)
          .all<Record<string, unknown>>();
        return res.results || [];
      };

      const [
        settingsRows,
        personalSettingsRows,
        memberRows,
        eventRows,
        transactionRows,
        interactionRows,
        noteRows,
        topicRows,
        progressRows,
        versionRows,
        bibleManifestRes,
        noticeRows,
        noticeReplyRows
      ] = await Promise.all([
        queryTable(
          'SELECT * FROM settings_church WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM settings_church WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryPersonalSettings(),
        queryTable(
          'SELECT * FROM members WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM members WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM events WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM events WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM transactions WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM transactions WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM bible_interactions WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM bible_interactions WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM study_notes WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM study_notes WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM study_topics WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM study_topics WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM reading_progress WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT * FROM reading_progress WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT sync_id, version_id, version_abbreviation, version_name, language, chunk_count, LENGTH(books_json) AS books_len, updated_at, deleted_at FROM bible_versions WHERE tenant_id = ? AND updated_at >= ?',
          'SELECT sync_id, version_id, version_abbreviation, version_name, language, chunk_count, LENGTH(books_json) AS books_len, updated_at, deleted_at FROM bible_versions WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        ctx.db
          .prepare('SELECT sync_id, version_id, version_abbreviation, version_name, language, updated_at FROM bible_versions WHERE tenant_id = ? AND deleted_at IS NULL')
          .bind(tenantId)
          .all<Record<string, unknown>>(),
        queryTable(
          'SELECT * FROM church_notices WHERE tenant_id = ? AND updated_at >= ? ORDER BY created_at DESC',
          'SELECT * FROM church_notices WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY created_at DESC'
        ),
        queryTable(
          'SELECT * FROM notice_replies WHERE tenant_id = ? AND updated_at >= ? ORDER BY created_at ASC',
          'SELECT * FROM notice_replies WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY created_at ASC'
        )
      ]);

      // Keep /api/sync/pull fast & D1-safe: return Bible deletions/small metadata here and let
      // the client fetch large full Bible scriptures cleanly via /api/bible-versions/:syncId
      const assembledBibleVersions = versionRows
        .filter(r => Boolean(r.deleted_at))
        .map(r => ({
          syncId: String(r.sync_id),
          versionId: String(r.version_id || ''),
          versionAbbreviation: String(r.version_abbreviation || ''),
          versionName: String(r.version_name || ''),
          language: String(r.language || 'English'),
          booksData: {},
          updatedAt: String(r.updated_at),
          deletedAt: r.deleted_at ? String(r.deleted_at) : null
        }));

      // Reload latest dbUser after any sync push updates
      const freshDbUser = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, pin_length, pin_updated_at, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, tenantId)
        .first<Record<string, unknown>>();

      const availableBibleVersions = (bibleManifestRes.results || [])
        .filter(r => String(r.version_abbreviation || '') !== 'SEED')
        .map(r => ({
          syncId: String(r.sync_id),
          versionId: String(r.version_id || ''),
          versionAbbreviation: String(r.version_abbreviation || ''),
          versionName: String(r.version_name || ''),
          language: String(r.language || 'English'),
          updatedAt: String(r.updated_at || '')
        }));

      return jsonResponse({
        serverTime: pullWatermark,
        isFullPull: !hasSince,
        tenant: formatTenant(auth.dbTenant),
        user: formatPublicUser(freshDbUser || auth.dbUser),
        availableBibleVersions,
        data: {
          settings_church: settingsRows.map(r => ({
            syncId: String(r.sync_id),
            name: String(r.name || ''),
            logo: String(r.logo || ''),
            branch: String(r.branch || ''),
            district: String(r.district || ''),
            province: String(r.province || ''),
            phone: String(r.phone || ''),
            address: String(r.address || ''),
            email: String(r.email || ''),
            venue: String(r.venue || ''),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          settings_personal: personalSettingsRows.map(r => ({
            syncId: String(r.sync_id),
            userId: String(r.user_id || ''),
            name: String(r.name || ''),
            profileImage: String(r.profile_image || ''),
            phone: String(r.phone || ''),
            email: String(r.email || ''),
            position: String(r.position || ''),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          members: memberRows.map(r => ({
            syncId: String(r.sync_id),
            fullName: String(r.full_name || ''),
            position: String(r.position || ''),
            gender: String(r.gender || 'Male'),
            group: String(r.member_group || 'Adult'),
            phone: String(r.phone || ''),
            email: String(r.email || ''),
            address: String(r.address || ''),
            dob: String(r.dob || ''),
            contributionEligible: Number(r.contribution_eligible) === 1,
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          events: eventRows.map(r => ({
            syncId: String(r.sync_id),
            name: String(r.name || ''),
            venue: String(r.venue || ''),
            date: String(r.date || ''),
            endDate: String(r.end_date || ''),
            time: String(r.time || ''),
            expectedContribution: Number(r.expected_contribution || 0),
            reminderSet: Number(r.reminder_set) === 1,
            rsvps: safeParseJson<Record<number, 'Attending' | 'Maybe' | 'Declined'>>(r.rsvps_json, {}),
            category: String(r.category || 'Service'),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          transactions: transactionRows.map(r => {
            const familyMemberSyncIds = safeParseJson<string[]>(r.family_member_sync_ids_json, [])
              .filter(x => typeof x === 'string' && x.length > 0);
            return {
              syncId: String(r.sync_id),
              type: r.type === 'expense' ? 'expense' : 'income',
              category: String(r.category || ''),
              amount: Number(r.amount || 0),
              eventSyncId: r.event_sync_id ? String(r.event_sync_id) : null,
              memberSyncId: r.member_sync_id ? String(r.member_sync_id) : null,
              familyMemberSyncIds,
              familyLabel: String(r.family_label || ''),
              date: String(r.date || ''),
              notes: String(r.notes || ''),
              updatedAt: String(r.updated_at),
              deletedAt: r.deleted_at ? String(r.deleted_at) : null
            };
          }),
          bible_interactions: interactionRows.map(r => ({
            syncId: String(r.sync_id),
            version: String(r.version || ''),
            book: String(r.book || ''),
            chapter: Number(r.chapter || 1),
            verse: Number(r.verse || 1),
            type: r.type === 'bookmark' ? 'bookmark' : 'highlight',
            color: String(r.color || ''),
            notes: String(r.notes || ''),
            createdAt: String(r.created_at || ''),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          study_notes: noteRows.map(r => ({
            syncId: String(r.sync_id),
            title: String(r.title || ''),
            rawContent: String(r.raw_content || ''),
            htmlContent: String(r.html_content || ''),
            linkedVerses: safeParseJson<string[]>(r.linked_verses_json, []),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          study_topics: topicRows.map(r => ({
            syncId: String(r.sync_id),
            title: String(r.title || ''),
            description: String(r.description || ''),
            category: String(r.category || ''),
            verses: safeParseJson<string[]>(r.verses_json, []),
            createdAt: String(r.created_at || ''),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          reading_progress: progressRows.map(r => ({
            syncId: String(r.sync_id),
            groupName: String(r.group_name || ''),
            topicSyncId: String(r.topic_sync_id || ''),
            completedVerses: safeParseJson<string[]>(r.completed_verses_json, []),
            progressPercent: Number(r.progress_percent || 0),
            lastUpdated: String(r.last_updated || ''),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
          bible_versions: assembledBibleVersions.filter(v => v.versionAbbreviation !== 'SEED'),
          church_notices: noticeRows.map(formatNoticeRow),
          notice_replies: noticeReplyRows.map(formatNoticeReplyRow)
        }
      });
    }

    // 10b. Fallback for SSE sync stream on stateless edge runtimes (Node server intercepts live stream)
    if (path === '/api/sync/stream' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }

    // 10b-2. Shared Workspace Bible Translations Fetch (Available to ALL workspace members)
    if (path === '/api/bible-versions' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      const res = await ctx.db
        .prepare('SELECT sync_id, version_id, version_abbreviation, version_name, language, updated_at FROM bible_versions WHERE tenant_id = ? AND deleted_at IS NULL')
        .bind(auth.claims.tenantId)
        .all<Record<string, unknown>>();

      return jsonResponse({
        versions: (res.results || [])
          .filter(r => String(r.version_abbreviation || '') !== 'SEED')
          .map(r => ({
            syncId: String(r.sync_id),
            versionId: String(r.version_id || ''),
            versionAbbreviation: String(r.version_abbreviation || ''),
            versionName: String(r.version_name || ''),
            language: String(r.language || 'English'),
            updatedAt: String(r.updated_at || '')
          }))
      });
    }

    if (path.startsWith('/api/bible-versions/') && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      const targetSyncId = decodeURIComponent(path.slice('/api/bible-versions/'.length)).trim();
      if (!targetSyncId) return jsonResponse({ error: 'Bible version syncId is required.' }, 400);

      const row = await ctx.db
        .prepare('SELECT * FROM bible_versions WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
        .bind(auth.claims.tenantId, targetSyncId)
        .first<Record<string, unknown>>();
      if (!row) return jsonResponse({ error: 'Bible translation not found.' }, 404);

      const chunkCount = Number(row.chunk_count || 0);
      let booksData: Record<string, Record<string, string[]>> = {};
      if (chunkCount > 0) {
        const chunksRes = await ctx.db
          .prepare('SELECT chunk_data FROM bible_version_chunks WHERE tenant_id = ? AND version_sync_id = ? ORDER BY chunk_index ASC')
          .bind(auth.claims.tenantId, targetSyncId)
          .all<Record<string, unknown>>();
        const fullJson = (chunksRes.results || []).map(c => String(c.chunk_data || '')).join('');
        booksData = safeParseJson<Record<string, Record<string, string[]>>>(fullJson, {});
      } else {
        booksData = safeParseJson<Record<string, Record<string, string[]>>>(row.books_json, {});
      }

      return jsonResponse({
        version: {
          syncId: String(row.sync_id),
          versionId: String(row.version_id || ''),
          versionAbbreviation: String(row.version_abbreviation || ''),
          versionName: String(row.version_name || ''),
          language: String(row.language || 'English'),
          booksData,
          updatedAt: String(row.updated_at || '')
        }
      });
    }

    // 10c. Church Notice Board REST Endpoints (Authenticated, Tenant-Isolated, Strict RBAC & Ownership)
    if (path === '/api/notices' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      const tenantId = auth.claims.tenantId;

      const [noticesRes, repliesRes] = await Promise.all([
        ctx.db
          .prepare('SELECT * FROM church_notices WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY created_at DESC')
          .bind(tenantId)
          .all<Record<string, unknown>>(),
        ctx.db
          .prepare('SELECT * FROM notice_replies WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY created_at ASC')
          .bind(tenantId)
          .all<Record<string, unknown>>()
      ]);

      return jsonResponse({
        notices: (noticesRes.results || []).map(formatNoticeRow),
        replies: (repliesRes.results || []).map(formatNoticeReplyRow),
        serverTime: new Date().toISOString()
      });
    }

    if (path === '/api/notices' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      if (!canWriteNotices(auth.claims.role)) {
        return jsonResponse(
          { error: 'Forbidden: Only Admins, Secretaries, and Finance Secretaries can post church notices.' },
          403
        );
      }

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const heading = String(body.heading || '').trim().slice(0, 200);
      const noticeBody = String(body.body || '').trim().slice(0, 12000);
      if (!heading || heading.length < 2) {
        return jsonResponse({ error: 'Please provide a notice heading.' }, 400);
      }
      if (!noticeBody) {
        return jsonResponse({ error: 'Please enter the notice message.' }, 400);
      }

      const bannerRes = sanitizeBannerImage(body.bannerImage);
      if (bannerRes.error) return jsonResponse({ error: bannerRes.error }, 400);

      const attRes = sanitizeAttachments(body.attachments);
      if (attRes.error) return jsonResponse({ error: attRes.error }, 400);

      const taggedUsers = sanitizeTaggedUsers(body.taggedUsers);
      const rawSyncId = typeof body.syncId === 'string' ? body.syncId.trim() : '';
      const syncId = rawSyncId && /^[a-zA-Z0-9_-]{8,128}$/.test(rawSyncId) ? rawSyncId : crypto.randomUUID();
      const now = new Date().toISOString();
      const authorName = String(auth.dbUser.full_name || auth.claims.fullName || auth.claims.username);
      const authorAvatar = String(auth.dbUser.profile_image || '');

      await ctx.db
        .prepare(
          `INSERT INTO church_notices
           (sync_id, tenant_id, heading, body, banner_image, attachments_json, tagged_users_json, likes_json,
            author_user_id, author_name, author_role, author_avatar, created_at,
            edited_at, edited_by_user_id, edited_by_name, edited_by_role, is_admin_edited, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, NULL)`
        )
        .bind(
          syncId,
          auth.claims.tenantId,
          heading,
          noticeBody,
          bannerRes.value,
          JSON.stringify(attRes.value),
          JSON.stringify(taggedUsers),
          auth.claims.userId,
          authorName,
          auth.claims.role,
          authorAvatar,
          now,
          now
        )
        .run();

      const created = await ctx.db
        .prepare('SELECT * FROM church_notices WHERE tenant_id = ? AND sync_id = ?')
        .bind(auth.claims.tenantId, syncId)
        .first<Record<string, unknown>>();

      ctx.onTenantDataChanged?.(auth.claims.tenantId, 'notice_created');
      return jsonResponse({ notice: formatNoticeRow(created!) }, 201);
    }

    if (path.startsWith('/api/notices/')) {
      const rest = path.slice('/api/notices/'.length);
      const segments = rest.split('/').filter(Boolean).map(s => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      });

      const noticeSyncId = segments[0] || '';
      if (!noticeSyncId) return jsonResponse({ error: 'Notice ID required.' }, 400);

      // PATCH /api/notices/:syncId (Original Composer OR Admin only)
      if (segments.length === 1 && method === 'PATCH') {
        const auth = await authenticateRequest(request, ctx);
        if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

        const existing = await ctx.db
          .prepare('SELECT * FROM church_notices WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
          .bind(auth.claims.tenantId, noticeSyncId)
          .first<Record<string, unknown>>();

        if (!existing) return jsonResponse({ error: 'Notice not found.' }, 404);

        const isComposer = String(existing.author_user_id) === auth.claims.userId;
        const isAdmin = auth.claims.role === 'admin';
        if (!isComposer && !isAdmin) {
          return jsonResponse(
            { error: 'Forbidden: Only the original composer or a Church Admin can edit this notice.' },
            403
          );
        }

        const body = await readJsonBody(request);
        if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

        const heading = body.heading !== undefined ? String(body.heading).trim().slice(0, 200) : String(existing.heading);
        const noticeBody = body.body !== undefined ? String(body.body).trim().slice(0, 12000) : String(existing.body);
        if (!heading || heading.length < 2) {
          return jsonResponse({ error: 'Notice heading cannot be empty.' }, 400);
        }
        if (!noticeBody) {
          return jsonResponse({ error: 'Notice message cannot be empty.' }, 400);
        }

        let nextBanner = String(existing.banner_image || '');
        if (body.bannerImage !== undefined) {
          const bannerRes = sanitizeBannerImage(body.bannerImage);
          if (bannerRes.error) return jsonResponse({ error: bannerRes.error }, 400);
          nextBanner = bannerRes.value;
        }

        let nextAttachmentsJson = String(existing.attachments_json || '[]');
        if (body.attachments !== undefined) {
          const attRes = sanitizeAttachments(body.attachments);
          if (attRes.error) return jsonResponse({ error: attRes.error }, 400);
          nextAttachmentsJson = JSON.stringify(attRes.value);
        }

        const nextTaggedJson =
          body.taggedUsers !== undefined
            ? JSON.stringify(sanitizeTaggedUsers(body.taggedUsers))
            : String(existing.tagged_users_json || '[]');

        const now = new Date().toISOString();
        const editorName = String(auth.dbUser.full_name || auth.claims.fullName || auth.claims.username);
        // Any Admin edit marks the notice with distinct Admin-edited styling and explicit caption
        const nextIsAdminEdited = isAdmin ? 1 : Number(existing.is_admin_edited || 0);

        await ctx.db
          .prepare(
            `UPDATE church_notices
             SET heading = ?, body = ?, banner_image = ?, attachments_json = ?, tagged_users_json = ?,
                 edited_at = ?, edited_by_user_id = ?, edited_by_name = ?, edited_by_role = ?,
                 is_admin_edited = ?, updated_at = ?
             WHERE tenant_id = ? AND sync_id = ?`
          )
          .bind(
            heading,
            noticeBody,
            nextBanner,
            nextAttachmentsJson,
            nextTaggedJson,
            now,
            auth.claims.userId,
            editorName,
            auth.claims.role,
            nextIsAdminEdited,
            now,
            auth.claims.tenantId,
            noticeSyncId
          )
          .run();

        const updated = await ctx.db
          .prepare('SELECT * FROM church_notices WHERE tenant_id = ? AND sync_id = ?')
          .bind(auth.claims.tenantId, noticeSyncId)
          .first<Record<string, unknown>>();

        ctx.onTenantDataChanged?.(auth.claims.tenantId, 'notice_updated');
        return jsonResponse({ notice: formatNoticeRow(updated!) });
      }

      // DELETE /api/notices/:syncId (Original Composer OR Admin only)
      if (segments.length === 1 && method === 'DELETE') {
        const auth = await authenticateRequest(request, ctx);
        if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

        const existing = await ctx.db
          .prepare('SELECT author_user_id FROM church_notices WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
          .bind(auth.claims.tenantId, noticeSyncId)
          .first<{ author_user_id?: string }>();

        if (!existing) return jsonResponse({ error: 'Notice not found.' }, 404);
        if (String(existing.author_user_id) !== auth.claims.userId && auth.claims.role !== 'admin') {
          return jsonResponse(
            { error: 'Forbidden: Only the original composer or a Church Admin can delete this notice.' },
            403
          );
        }

        const now = new Date().toISOString();
        await ctx.db
          .prepare('UPDATE church_notices SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?')
          .bind(now, now, auth.claims.tenantId, noticeSyncId)
          .run();
        await ctx.db
          .prepare('UPDATE notice_replies SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND notice_sync_id = ?')
          .bind(now, now, auth.claims.tenantId, noticeSyncId)
          .run();

        ctx.onTenantDataChanged?.(auth.claims.tenantId, 'notice_deleted');
        return jsonResponse({ deleted: true, syncId: noticeSyncId });
      }

      // POST /api/notices/:syncId/like (Any authenticated workspace member)
      if (segments.length === 2 && segments[1] === 'like' && method === 'POST') {
        const auth = await authenticateRequest(request, ctx);
        if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

        const existing = await ctx.db
          .prepare('SELECT likes_json FROM church_notices WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
          .bind(auth.claims.tenantId, noticeSyncId)
          .first<{ likes_json?: string }>();

        if (!existing) return jsonResponse({ error: 'Notice not found.' }, 404);

        const currentLikes = safeParseJson<string[]>(existing.likes_json, []).filter(id => typeof id === 'string' && id.length > 0);
        const likeSet = new Set(currentLikes);
        let liked = false;
        if (likeSet.has(auth.claims.userId)) {
          likeSet.delete(auth.claims.userId);
          liked = false;
        } else {
          likeSet.add(auth.claims.userId);
          liked = true;
        }
        const nextLikes = Array.from(likeSet);
        const now = new Date().toISOString();

        await ctx.db
          .prepare('UPDATE church_notices SET likes_json = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?')
          .bind(JSON.stringify(nextLikes), now, auth.claims.tenantId, noticeSyncId)
          .run();

        ctx.onTenantDataChanged?.(auth.claims.tenantId, 'notice_liked');
        return jsonResponse({ syncId: noticeSyncId, liked, likes: nextLikes, updatedAt: now });
      }

      // POST /api/notices/:syncId/replies (Any authenticated workspace member)
      if (segments.length === 2 && segments[1] === 'replies' && method === 'POST') {
        const auth = await authenticateRequest(request, ctx);
        if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

        const parentNotice = await ctx.db
          .prepare('SELECT sync_id FROM church_notices WHERE tenant_id = ? AND sync_id = ? AND deleted_at IS NULL')
          .bind(auth.claims.tenantId, noticeSyncId)
          .first<{ sync_id?: string }>();

        if (!parentNotice) return jsonResponse({ error: 'Notice not found.' }, 404);

        const body = await readJsonBody(request);
        if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

        const replyBody = String(body.body || '').trim().slice(0, 4000);
        if (!replyBody) return jsonResponse({ error: 'Reply message cannot be empty.' }, 400);

        const taggedUsers = sanitizeTaggedUsers(body.taggedUsers);
        const rawSyncId = typeof body.syncId === 'string' ? body.syncId.trim() : '';
        const replySyncId = rawSyncId && /^[a-zA-Z0-9_-]{8,128}$/.test(rawSyncId) ? rawSyncId : crypto.randomUUID();
        const now = new Date().toISOString();
        const authorName = String(auth.dbUser.full_name || auth.claims.fullName || auth.claims.username);
        const authorAvatar = String(auth.dbUser.profile_image || '');

        await ctx.db
          .prepare(
            `INSERT INTO notice_replies
             (sync_id, tenant_id, notice_sync_id, body, tagged_users_json,
              author_user_id, author_name, author_role, author_avatar, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
          )
          .bind(
            replySyncId,
            auth.claims.tenantId,
            noticeSyncId,
            replyBody,
            JSON.stringify(taggedUsers),
            auth.claims.userId,
            authorName,
            auth.claims.role,
            authorAvatar,
            now,
            now
          )
          .run();

        const created = await ctx.db
          .prepare('SELECT * FROM notice_replies WHERE tenant_id = ? AND sync_id = ?')
          .bind(auth.claims.tenantId, replySyncId)
          .first<Record<string, unknown>>();

        ctx.onTenantDataChanged?.(auth.claims.tenantId, 'notice_reply_created');
        return jsonResponse({ reply: formatNoticeReplyRow(created!) }, 201);
      }

      // DELETE /api/notices/:syncId/replies/:replySyncId (Reply author OR Admin)
      if (segments.length === 3 && segments[1] === 'replies' && method === 'DELETE') {
        const auth = await authenticateRequest(request, ctx);
        if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

        const replySyncId = segments[2];
        const existingReply = await ctx.db
          .prepare('SELECT author_user_id FROM notice_replies WHERE tenant_id = ? AND notice_sync_id = ? AND sync_id = ? AND deleted_at IS NULL')
          .bind(auth.claims.tenantId, noticeSyncId, replySyncId)
          .first<{ author_user_id?: string }>();

        if (!existingReply) return jsonResponse({ error: 'Reply not found.' }, 404);
        if (String(existingReply.author_user_id) !== auth.claims.userId && auth.claims.role !== 'admin') {
          return jsonResponse({ error: 'Forbidden: Only the reply author or a Church Admin can delete this reply.' }, 403);
        }

        const now = new Date().toISOString();
        await ctx.db
          .prepare('UPDATE notice_replies SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?')
          .bind(now, now, auth.claims.tenantId, replySyncId)
          .run();

        ctx.onTenantDataChanged?.(auth.claims.tenantId, 'notice_reply_deleted');
        return jsonResponse({ deleted: true, syncId: replySyncId });
      }
    }

    // 11. Tenant Data Wipe (Admin Only + Fresh PIN Confirmation + Rate-Limited)
    if (path === '/api/tenant/wipe' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      if (auth.claims.role !== 'admin') {
        return jsonResponse({ error: 'Forbidden: Only Church Admins can wipe workspace records.' }, 403);
      }

      const nowMs = getNowMs();
      const clientIp = extractClientIp(request);
      const acctRateKey = `acct:uid:${auth.claims.tenantId}:${auth.claims.userId}`;
      const ipFailKey = `ip:${clientIp}:auth-fail`;

      const [acctLock, ipLock] = await Promise.all([
        checkRateLimitLock(ctx.db, acctRateKey, nowMs),
        checkRateLimitLock(ctx.db, ipFailKey, nowMs)
      ]);
      if (acctLock.blocked || ipLock.blocked) {
        const waitSec = Math.max(acctLock.retryAfterSeconds, ipLock.retryAfterSeconds);
        return tooManyRequestsResponse(
          waitSec,
          `Too many failed PIN attempts. Workspace wipe temporarily locked for ${Math.ceil(waitSec / 60)} minute(s).`
        );
      }

      const body = await readJsonBody(request);
      const pin = validateLoginOrCurrentPin(String(body?.pin || ''));
      if (!pin) {
        return jsonResponse({ error: 'Fresh Administrator PIN confirmation is required to wipe workspace data.' }, 400);
      }

      const adminRow = await ctx.db
        .prepare('SELECT pin_hash FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<{ pin_hash?: string }>();
      if (!adminRow || !(await verifyPinHash(pin, String(adminRow.pin_hash || '')))) {
        const [acctRes, ipRes] = await Promise.all([
          recordRateLimitAttempt(ctx.db, acctRateKey, nowMs, {
            maxAttempts: ACCOUNT_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          }),
          recordRateLimitAttempt(ctx.db, ipFailKey, nowMs, {
            maxAttempts: IP_MAX_FAILURES,
            windowMs: RATE_LIMIT_WINDOW_MS,
            lockoutMs: BASE_LOCKOUT_MS
          })
        ]);
        if (acctRes.locked || ipRes.locked) {
          const waitSec = Math.max(acctRes.retryAfterSeconds, ipRes.retryAfterSeconds);
          return tooManyRequestsResponse(
            waitSec,
            `Too many invalid Administrator PIN attempts. Locked for ${Math.ceil(waitSec / 60)} minute(s).`
          );
        }
        return jsonResponse({ error: 'Invalid Administrator PIN confirmation.' }, 401);
      }

      await clearRateLimit(ctx.db, acctRateKey);

      const now = new Date(nowMs).toISOString();
      const tenantId = auth.claims.tenantId;
      await ctx.db.prepare('UPDATE members SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE events SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE bible_interactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE study_notes SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE study_topics SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE reading_progress SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE church_notices SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE notice_replies SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();

      ctx.onTenantDataChanged?.(tenantId, 'wipe');
      return jsonResponse({ ok: true, wipedAt: now });
    }

    return jsonResponse({ error: 'API route not found' }, 404);
  } catch (err) {
    console.error('[API Error]', err);
    return jsonResponse({ error: 'Internal server error' }, 500);
  }
}
