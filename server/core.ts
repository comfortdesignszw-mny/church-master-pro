// Runtime-agnostic multi-tenant Cloudflare D1 / SQLite API engine
// Compatible with both Cloudflare Pages Functions / Workers (env.DB) and Node.js Express (node:sqlite / D1 REST API)

export type UserRole = 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'standard';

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
  | 'bible_versions';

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
}

export interface AuthSessionClaims {
  userId: string;
  tenantId: string;
  username: string;
  fullName: string;
  role: UserRole;
  exp: number;
}

const VALID_ROLES: ReadonlySet<string> = new Set(['admin', 'secretary', 'finance_secretary', 'accountant', 'standard']);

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

export function canMutateTable(role: UserRole, table: SyncTableName): boolean {
  if (role === 'admin') return true;
  if (table === 'settings_personal') return true;
  if (table === 'bible_versions') return true;
  if (role === 'secretary') {
    return table !== 'transactions';
  }
  if (role === 'finance_secretary') {
    return table === 'events' || table === 'transactions';
  }
  if (role === 'accountant') {
    return table === 'transactions';
  }
  return false; // 'standard' is read-only on church administration & accounting records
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
  const proto = request.headers.get('x-forwarded-proto') || '';
  if (proto.toLowerCase().includes('https')) return true;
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

function validatePin(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!/^\d{4}$/.test(trimmed)) return null;
  return trimmed;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS server_secrets (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL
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
    role TEXT NOT NULL CHECK(role IN ('admin', 'secretary', 'finance_secretary', 'accountant', 'standard')),
    profile_image TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    position TEXT DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    must_change_pin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(tenant_id, username)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id)`,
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
  )`
];

const SCHEMA_MIGRATIONS = [
  `ALTER TABLE users ADD COLUMN profile_image TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN phone TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN email TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN position TEXT DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN must_change_pin INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE bible_versions ADD COLUMN chunk_count INTEGER NOT NULL DEFAULT 0`
];

let schemaInitialized = false;
export async function ensureSchema(db: D1DatabaseLike): Promise<void> {
  if (schemaInitialized) return;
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

  // Ensure existing users table CHECK constraint allows 'finance_secretary'
  try {
    const tableInfo = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .first<{ sql?: string }>();
    const sqlText = String(tableInfo?.sql || '');
    if (sqlText && !sqlText.includes('finance_secretary')) {
      await db.prepare(`DROP TABLE IF EXISTS users_migrated`).run();
      await db
        .prepare(
          `CREATE TABLE users_migrated (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            full_name TEXT NOT NULL,
            username TEXT NOT NULL,
            pin_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin', 'secretary', 'finance_secretary', 'accountant', 'standard')),
            profile_image TEXT DEFAULT '',
            phone TEXT DEFAULT '',
            email TEXT DEFAULT '',
            position TEXT DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1,
            must_change_pin INTEGER NOT NULL DEFAULT 0,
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
            profile_image, phone, email, position, is_active, must_change_pin, created_at, updated_at
          )
          SELECT
            id, tenant_id, full_name, username, pin_hash, role,
            COALESCE(profile_image, ''), COALESCE(phone, ''), COALESCE(email, ''), COALESCE(position, ''),
            is_active, COALESCE(must_change_pin, 0), created_at, updated_at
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

  schemaInitialized = true;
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
    .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE id = ? AND tenant_id = ?')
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

function formatPublicUser(row: Record<string, unknown>) {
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
    mustChangePin: Number(row.must_change_pin) === 1,
    createdAt: String(row.created_at || '')
  };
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

export async function handleApiRequest(request: Request, ctx: ServerRuntimeContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try {
    await ensureSchema(ctx.db);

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
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const churchName = String(body.churchName || '').trim();
      const branch = String(body.branch || '').trim();
      const district = String(body.district || '').trim();
      const province = String(body.province || '').trim();
      const venue = String(body.venue || '').trim();
      const fullName = String(body.fullName || '').trim();
      const username = validateUsername(String(body.username || ''));
      const pin = validatePin(String(body.pin || ''));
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
        return jsonResponse({ error: 'Security PIN must be exactly 4 numeric digits.' }, 400);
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

      const now = new Date().toISOString();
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
          `INSERT INTO users (id, tenant_id, full_name, username, pin_hash, role, is_active, must_change_pin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 1, 0, ?, ?)`
        )
        .bind(adminId, tenantId, fullName, username, pinHash, now, now)
        .run();

      const claims: AuthSessionClaims = {
        userId: adminId,
        tenantId,
        username,
        fullName,
        role: 'admin',
        exp: Date.now() + 1000 * 60 * 60 * 24 * 7 // 7 days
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
        'Set-Cookie': buildSessionCookieHeader(request, token, 60 * 60 * 24 * 7)
      });
    }

    // 3. Login into Existing Church Workspace
    if (path === '/api/auth/login' && method === 'POST') {
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const tenantId = normalizeTenantIdInput(String(body.tenantId || ''));
      const username = validateUsername(String(body.username || ''));
      const pin = validatePin(String(body.pin || ''));

      if (!tenantId || !username || !pin) {
        return jsonResponse({ error: 'Workspace ID, valid username, and 4-digit PIN are required.' }, 400);
      }

      const dbTenant = await ctx.db
        .prepare('SELECT id, name, branch, district, province, phone, address, email, venue, logo, created_at, updated_at FROM tenants WHERE id = ?')
        .bind(tenantId)
        .first<Record<string, unknown>>();

      if (!dbTenant) {
        return jsonResponse({ error: 'Invalid Workspace ID, username, or PIN.' }, 401);
      }

      const dbUser = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, pin_hash, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE tenant_id = ? AND username = ?')
        .bind(tenantId, username)
        .first<Record<string, unknown>>();

      if (!dbUser || Number(dbUser.is_active) !== 1) {
        return jsonResponse({ error: 'Invalid Workspace ID, username, or PIN.' }, 401);
      }

      const validPin = await verifyPinHash(pin, String(dbUser.pin_hash || ''));
      if (!validPin) {
        return jsonResponse({ error: 'Invalid Workspace ID, username, or PIN.' }, 401);
      }

      const role = String(dbUser.role) as UserRole;
      const claims: AuthSessionClaims = {
        userId: String(dbUser.id),
        tenantId,
        username: String(dbUser.username),
        fullName: String(dbUser.full_name),
        role,
        exp: Date.now() + 1000 * 60 * 60 * 24 * 7
      };
      const secret = await resolveSigningSecret(ctx.db, ctx.sessionSecret);
      const token = await signSessionToken(claims, secret);

      return jsonResponse({
        token,
        user: formatPublicUser(dbUser),
        tenant: formatTenant(dbTenant)
      }, 200, {
        'Set-Cookie': buildSessionCookieHeader(request, token, 60 * 60 * 24 * 7)
      });
    }

    // 4. Verify Current PIN (for Terminal Screen Unlock while online)
    if (path === '/api/auth/verify-pin' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const body = await readJsonBody(request);
      const pin = validatePin(String(body?.pin || ''));
      if (!pin) return jsonResponse({ error: '4-digit PIN is required.' }, 400);

      const row = await ctx.db
        .prepare('SELECT pin_hash FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      if (!row) return jsonResponse({ error: 'User not found' }, 404);
      const ok = await verifyPinHash(pin, String(row.pin_hash || ''));
      if (!ok) return jsonResponse({ error: 'Invalid security PIN.' }, 401);

      return jsonResponse({ ok: true });
    }

    // 5. Current Session Profile (+ restores in-memory token from HttpOnly session cookie on reload)
    if (path === '/api/auth/me' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      return jsonResponse({
        token: auth.token,
        user: formatPublicUser(auth.dbUser),
        tenant: formatTenant(auth.dbTenant)
      });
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

      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON request body.' }, 400);

      const action = String(body.action || 'change');
      const now = new Date().toISOString();

      const row = await ctx.db
        .prepare('SELECT pin_hash, must_change_pin FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      if (!row) return jsonResponse({ error: 'User account not found.' }, 404);

      if (action === 'keep') {
        await ctx.db
          .prepare('UPDATE users SET must_change_pin = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
          .bind(now, auth.claims.userId, auth.claims.tenantId)
          .run();

        const updated = await ctx.db
          .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE id = ? AND tenant_id = ?')
          .bind(auth.claims.userId, auth.claims.tenantId)
          .first<Record<string, unknown>>();

        return jsonResponse({ ok: true, user: formatPublicUser(updated!) });
      }

      const newPin = validatePin(String(body.newPin || ''));
      if (!newPin) {
        return jsonResponse({ error: 'New PIN must be exactly 4 numeric digits.' }, 400);
      }

      const isFirstLoginPending = Number(row.must_change_pin) === 1;
      if (!isFirstLoginPending) {
        const currentPin = validatePin(String(body.currentPin || ''));
        if (!currentPin) {
          return jsonResponse({ error: 'Current 4-digit PIN is required.' }, 400);
        }
        const currentMatches = await verifyPinHash(currentPin, String(row.pin_hash || ''));
        if (!currentMatches) {
          return jsonResponse({ error: 'Current PIN is incorrect.' }, 401);
        }
      }

      const newHash = await hashPin(newPin);
      await ctx.db
        .prepare('UPDATE users SET pin_hash = ?, must_change_pin = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .bind(newHash, now, auth.claims.userId, auth.claims.tenantId)
        .run();

      const updated = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      return jsonResponse({ ok: true, user: formatPublicUser(updated!) });
    }

    // 6. List Users in Tenant (Workspace Directory for Authenticated Users)
    if (path === '/api/users' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const res = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC')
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
      const pin = validatePin(String(body.pin || ''));
      const role = String(body.role || 'standard') as UserRole;

      if (!fullName || fullName.length < 2) {
        return jsonResponse({ error: 'Full name is required.' }, 400);
      }
      if (!username) {
        return jsonResponse({ error: 'Username must be 3–32 characters (letters, numbers, dot, underscore, hyphen).' }, 400);
      }
      if (!pin) {
        return jsonResponse({ error: 'PIN must be exactly 4 numeric digits.' }, 400);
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
      const now = new Date().toISOString();
      const pinHash = await hashPin(pin);

      await ctx.db
        .prepare(
          `INSERT INTO users (id, tenant_id, full_name, username, pin_hash, role, is_active, must_change_pin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`
        )
        .bind(id, auth.claims.tenantId, fullName, username, pinHash, role, now, now)
        .run();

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

      const nextFullName = body.fullName !== undefined ? String(body.fullName).trim() : String(targetUser.full_name);
      const nextRole = body.role !== undefined ? String(body.role) : String(targetUser.role);
      const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : Number(targetUser.is_active);
      const now = new Date().toISOString();

      if (!nextFullName || nextFullName.length < 2) {
        return jsonResponse({ error: 'Full name cannot be empty.' }, 400);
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

      if (body.pin !== undefined && String(body.pin).trim() !== '') {
        const nextPin = validatePin(String(body.pin));
        if (!nextPin) return jsonResponse({ error: 'New PIN must be exactly 4 numeric digits.' }, 400);
        const newHash = await hashPin(nextPin);
        const resetMustChange = targetId === auth.claims.userId ? 0 : 1;
        await ctx.db
          .prepare('UPDATE users SET full_name = ?, role = ?, is_active = ?, pin_hash = ?, must_change_pin = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
          .bind(nextFullName, nextRole, nextActive, newHash, resetMustChange, now, targetId, auth.claims.tenantId)
          .run();
      } else {
        await ctx.db
          .prepare('UPDATE users SET full_name = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
          .bind(nextFullName, nextRole, nextActive, now, targetId, auth.claims.tenantId)
          .run();
      }

      const updated = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(targetId, auth.claims.tenantId)
        .first<Record<string, unknown>>();

      return jsonResponse({ user: formatPublicUser(updated!) });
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
      const applied: string[] = [];
      const rejected: Array<{ syncId: string; table: string; reason: string }> = [];

      for (const rawItem of changes) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const table = String(item.table || '') as SyncTableName;
        const op = String(item.op || 'upsert');
        const syncId = String(item.syncId || '').trim();
        const updatedAt = String(item.updatedAt || new Date().toISOString());
        const payload = (item.payload && typeof item.payload === 'object' ? item.payload : {}) as Record<string, unknown>;

        if (!syncId) continue;

        if (!canMutateTable(role, table)) {
          rejected.push({
            syncId,
            table,
            reason: `Role "${role}" does not have write permission for ${table}.`
          });
          continue;
        }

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
              await ctx.db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'settings_church':
              await ctx.db.prepare('UPDATE settings_church SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
              break;
            case 'settings_personal':
              await ctx.db.prepare('UPDATE settings_personal SET deleted_at = ?, updated_at = ? WHERE tenant_id = ? AND sync_id = ?').bind(deletedAt, updatedAt, tenantId, syncId).run();
              applied.push(syncId);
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
          }
          continue;
        }

        // Upsert (INSERT OR REPLACE parameterized strictly per table)
        switch (table) {
          case 'members':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO members
                 (sync_id, tenant_id, full_name, position, gender, member_group, phone, email, address, dob, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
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
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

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

          case 'transactions':
            await ctx.db
              .prepare(
                `INSERT OR REPLACE INTO transactions
                 (sync_id, tenant_id, type, category, amount, event_sync_id, member_sync_id, date, notes, updated_at, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
              )
              .bind(
                syncId,
                tenantId,
                payload.type === 'expense' ? 'expense' : 'income',
                String(payload.category || ''),
                Number(payload.amount || 0),
                payload.eventSyncId ? String(payload.eventSyncId) : null,
                payload.memberSyncId ? String(payload.memberSyncId) : null,
                String(payload.date || new Date().toISOString().split('T')[0]),
                String(payload.notes || ''),
                updatedAt
              )
              .run();
            applied.push(syncId);
            break;

          case 'settings_church':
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

          case 'settings_personal': {
            const targetUserId = String(payload.userId || auth.claims.userId);
            const pName = String(payload.name || '');
            const pImage = String(payload.profileImage || '');
            const pPhone = String(payload.phone || '');
            const pEmail = String(payload.email || '');
            const pPosition = String(payload.position || '');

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
            const booksJson = JSON.stringify(payload.booksData && typeof payload.booksData === 'object' ? payload.booksData : {});
            const CHUNK_THRESHOLD = 750000;
            const CHUNK_SIZE = 500000;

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
                  String(payload.versionId || payload.versionAbbreviation || ''),
                  String(payload.versionAbbreviation || ''),
                  String(payload.versionName || ''),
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
                  String(payload.versionId || payload.versionAbbreviation || ''),
                  String(payload.versionAbbreviation || ''),
                  String(payload.versionName || ''),
                  String(payload.language || 'English'),
                  booksJson,
                  updatedAt
                )
                .run();
            }
            applied.push(syncId);
            break;
          }
        }
      }

      return jsonResponse({
        ok: true,
        applied,
        rejected,
        serverTime: new Date().toISOString()
      });
    }

    // 10. Cloud Sync Pull (Authenticated, Tenant-Isolated)
    if (path === '/api/sync/pull' && method === 'GET') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);

      const tenantId = auth.claims.tenantId;
      const since = url.searchParams.get('since') || '';
      const hasSince = since.trim().length > 0;

      const queryTable = async (tableSqlWithSince: string, tableSqlAll: string) => {
        if (hasSince) {
          const res = await ctx.db.prepare(tableSqlWithSince).bind(tenantId, since).all<Record<string, unknown>>();
          return res.results || [];
        }
        const res = await ctx.db.prepare(tableSqlAll).bind(tenantId).all<Record<string, unknown>>();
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
        versionRows
      ] = await Promise.all([
        queryTable(
          'SELECT * FROM settings_church WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM settings_church WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM settings_personal WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM settings_personal WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM members WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM members WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM events WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM events WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM transactions WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM transactions WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM bible_interactions WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM bible_interactions WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM study_notes WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM study_notes WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM study_topics WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM study_topics WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM reading_progress WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM reading_progress WHERE tenant_id = ? AND deleted_at IS NULL'
        ),
        queryTable(
          'SELECT * FROM bible_versions WHERE tenant_id = ? AND updated_at > ?',
          'SELECT * FROM bible_versions WHERE tenant_id = ? AND deleted_at IS NULL'
        )
      ]);

      const safeParseJson = <T,>(raw: unknown, fallback: T): T => {
        try {
          if (typeof raw !== 'string' || !raw) return fallback;
          return JSON.parse(raw) as T;
        } catch {
          return fallback;
        }
      };

      // Reassemble chunked Bible translations stored across bible_version_chunks
      const assembledBibleVersions = await Promise.all(
        versionRows.map(async (r) => {
          const syncId = String(r.sync_id);
          const chunkCount = Number(r.chunk_count || 0);
          let booksData: Record<string, Record<string, string[]>> = {};

          if (!r.deleted_at) {
            if (chunkCount > 0) {
              const chunksRes = await ctx.db
                .prepare('SELECT chunk_data FROM bible_version_chunks WHERE tenant_id = ? AND version_sync_id = ? ORDER BY chunk_index ASC')
                .bind(tenantId, syncId)
                .all<Record<string, unknown>>();
              const fullJson = (chunksRes.results || []).map(c => String(c.chunk_data || '')).join('');
              booksData = safeParseJson<Record<string, Record<string, string[]>>>(fullJson, {});
            } else {
              booksData = safeParseJson<Record<string, Record<string, string[]>>>(r.books_json, {});
            }
          }

          return {
            syncId,
            versionId: String(r.version_id || ''),
            versionAbbreviation: String(r.version_abbreviation || ''),
            versionName: String(r.version_name || ''),
            language: String(r.language || 'English'),
            booksData,
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          };
        })
      );

      // Reload latest dbUser after any sync push updates
      const freshDbUser = await ctx.db
        .prepare('SELECT id, tenant_id, full_name, username, role, profile_image, phone, email, position, is_active, must_change_pin, created_at FROM users WHERE id = ? AND tenant_id = ?')
        .bind(auth.claims.userId, tenantId)
        .first<Record<string, unknown>>();

      return jsonResponse({
        serverTime: new Date().toISOString(),
        tenant: formatTenant(auth.dbTenant),
        user: formatPublicUser(freshDbUser || auth.dbUser),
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
          transactions: transactionRows.map(r => ({
            syncId: String(r.sync_id),
            type: r.type === 'expense' ? 'expense' : 'income',
            category: String(r.category || ''),
            amount: Number(r.amount || 0),
            eventSyncId: r.event_sync_id ? String(r.event_sync_id) : null,
            memberSyncId: r.member_sync_id ? String(r.member_sync_id) : null,
            date: String(r.date || ''),
            notes: String(r.notes || ''),
            updatedAt: String(r.updated_at),
            deletedAt: r.deleted_at ? String(r.deleted_at) : null
          })),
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
          bible_versions: assembledBibleVersions.filter(v => v.versionAbbreviation !== 'SEED')
        }
      });
    }

    // 11. Tenant Data Wipe (Admin Only)
    if (path === '/api/tenant/wipe' && method === 'POST') {
      const auth = await authenticateRequest(request, ctx);
      if (!auth) return jsonResponse({ error: 'Unauthorized' }, 401);
      if (auth.claims.role !== 'admin') {
        return jsonResponse({ error: 'Forbidden: Only Church Admins can wipe workspace records.' }, 403);
      }

      const now = new Date().toISOString();
      const tenantId = auth.claims.tenantId;
      await ctx.db.prepare('UPDATE members SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE events SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE bible_interactions SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE study_notes SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE study_topics SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();
      await ctx.db.prepare('UPDATE reading_progress SET deleted_at = ?, updated_at = ? WHERE tenant_id = ?').bind(now, now, tenantId).run();

      return jsonResponse({ ok: true, wipedAt: now });
    }

    return jsonResponse({ error: 'API route not found' }, 404);
  } catch (err) {
    console.error('[API Error]', err);
    return jsonResponse({ error: 'Internal server error' }, 500);
  }
}
