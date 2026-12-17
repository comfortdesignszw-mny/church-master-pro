import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureSchema,
  handleApiRequest,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  type ServerRuntimeContext,
} from '../server/core.ts';
import { buildSecurityHeaders, CSP_POLICY_VALUE } from '../server/securityHeaders.ts';
import {
  neutralizeCsvCell,
  parseCsvWithHeaders,
  unparseCsvWithLine1Headers,
} from '../src/lib/csv.ts';

function createInMemoryD1(): D1DatabaseLike {
  const sqlite = new DatabaseSync(':memory:');
  const buildStatement = (query: string, boundValues: unknown[]): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return buildStatement(query, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = sqlite.prepare(query);
      const row = stmt.get(...(boundValues as any[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const stmt = sqlite.prepare(query);
      const rows = stmt.all(...(boundValues as any[])) as T[];
      return { results: rows };
    },
    async run(): Promise<{ success: boolean; meta?: Record<string, unknown> }> {
      const stmt = sqlite.prepare(query);
      const info = stmt.run(...(boundValues as any[]));
      return {
        success: true,
        meta: {
          changes: Number(info.changes),
          last_row_id: Number(info.lastInsertRowid),
        },
      };
    },
  });

  return {
    prepare(query: string) {
      return buildStatement(query, []);
    },
  };
}

async function apiCall(
  ctx: ServerRuntimeContext,
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    ip?: string;
  } = {}
): Promise<{ status: number; json: any; headers: Headers }> {
  const headers = new Headers();
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  headers.set('X-Forwarded-For', options.ip || '203.0.113.10');

  const req = new Request(`https://app.churchmaster.test${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const res = await handleApiRequest(req, ctx);
  const raw = await res.text();
  let parsed: any = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = raw;
  }
  return { status: res.status, json: parsed, headers: res.headers };
}

test('Tenant isolation: Church B cannot read, pull, modify, or wipe Church A data', async () => {
  const db = createInMemoryD1();
  await ensureSchema(db);
  const ctx: ServerRuntimeContext = {
    db,
    engine: 'sqlite-local',
    sessionSecret: 'test-session-secret-key-minimum-32-chars!!',
  };

  // Create Church A & Church B
  const createA = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: {
      churchName: 'Grace Chapel Alpha',
      fullName: 'Alpha Admin',
      username: 'alpha.admin',
      pin: '112233',
    },
  });
  assert.equal(createA.status, 201);
  const tokenA = createA.json.token;
  const tenantA = createA.json.tenant.id;
  const adminAId = createA.json.user.id;

  const createB = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: {
      churchName: 'Hope Assembly Beta',
      fullName: 'Beta Admin',
      username: 'beta.admin',
      pin: '445566',
    },
  });
  assert.equal(createB.status, 201);
  const tokenB = createB.json.token;
  const tenantB = createB.json.tenant.id;
  assert.notEqual(tenantA, tenantB);

  // Admin A tries to push a member & transaction while spoofing tenantId = tenantB in payload
  const pushA = await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: tokenA,
    body: {
      tenantId: tenantB, // spoofed! must be ignored
      role: 'standard',  // spoofed! must be ignored
      changes: [
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-alpha-1',
          payload: {
            syncId: 'mem-alpha-1',
            tenantId: tenantB, // spoofed!
            fullName: 'Alice Alpha',
            gender: 'Female',
            group: 'Adult',
          },
        },
        {
          table: 'transactions',
          op: 'upsert',
          syncId: 'tx-alpha-1',
          payload: {
            syncId: 'tx-alpha-1',
            tenantId: tenantB, // spoofed!
            type: 'income',
            amount: 250,
            date: '2026-03-01',
            category: 'Sunday Collections',
          },
        },
        {
          table: 'bible_versions',
          op: 'upsert',
          syncId: 'bible-kjv-a',
          payload: {
            syncId: 'bible-kjv-a',
            versionId: 'KJV',
            versionAbbreviation: 'KJV',
            versionName: 'King James Version',
            language: 'English',
            booksData: { Genesis: { '1': ['In the beginning...'] } },
          },
        },
      ],
    },
  });
  assert.equal(pushA.status, 200);
  assert.deepEqual(pushA.json.applied, ['mem-alpha-1', 'tx-alpha-1', 'bible-kjv-a']);

  // Admin A posts a Church Notice
  const noticeA = await apiCall(ctx, '/api/notices', {
    method: 'POST',
    token: tokenA,
    body: {
      syncId: 'notice-alpha-1',
      tenantId: tenantB,
      heading: 'Alpha Elders Meeting',
      body: 'Private notice for Alpha only',
    },
  });
  assert.equal(noticeA.status, 201);

  // Admin B pulls everything -> must contain ZERO records from Church A
  const pullB = await apiCall(ctx, '/api/sync/pull?full=1', { token: tokenB });
  assert.equal(pullB.status, 200);
  assert.equal(pullB.json.data.members.length, 0);
  assert.equal(pullB.json.data.transactions.length, 0);
  assert.equal(pullB.json.data.bible_versions.length, 0);
  assert.equal(pullB.json.data.church_notices.length, 0);

  // Admin B checks notices, bible versions, and user endpoints
  const noticesB = await apiCall(ctx, '/api/notices', { token: tokenB });
  assert.equal(noticesB.status, 200);
  assert.equal(noticesB.json.notices.length, 0);

  const bibleB = await apiCall(ctx, '/api/bible-versions/bible-kjv-a', { token: tokenB });
  assert.equal(bibleB.status, 404);

  const usersB = await apiCall(ctx, '/api/users', { token: tokenB });
  assert.equal(usersB.status, 200);
  assert.equal(usersB.json.users.length, 1);
  assert.equal(usersB.json.users[0].username, 'beta.admin');

  // Admin B cannot modify or delete Admin A's user account
  const patchCrossUser = await apiCall(ctx, `/api/users/${adminAId}`, {
    method: 'PATCH',
    token: tokenB,
    body: { fullName: 'Hacked', pin: '999999' },
  });
  assert.equal(patchCrossUser.status, 404);

  // Admin B cannot reply to or delete Church A's notice
  const replyCross = await apiCall(ctx, '/api/notices/notice-alpha-1/replies', {
    method: 'POST',
    token: tokenB,
    body: { syncId: 'rep-x', body: 'Intrusion' },
  });
  assert.equal(replyCross.status, 404);

  // Admin B wiping with spoofed tenantA body only affects tenantB (never touches tenantA)
  const wipeB = await apiCall(ctx, '/api/tenant/wipe', {
    method: 'POST',
    token: tokenB,
    body: { tenantId: tenantA, pin: '445566' },
  });
  assert.equal(wipeB.status, 200);

  // Verify Church A still has all its data intact
  const pullA = await apiCall(ctx, '/api/sync/pull?full=1', { token: tokenA });
  assert.equal(pullA.status, 200);
  assert.equal(pullA.json.data.members.length, 1);
  assert.equal(pullA.json.data.transactions.length, 1);
  assert.equal(pullA.json.data.church_notices.length, 1);
});

test('RBAC: every role enforced on API writes, pulls, and secretary cannot create or promote admin', async () => {
  const db = createInMemoryD1();
  await ensureSchema(db);
  const ctx: ServerRuntimeContext = {
    db,
    engine: 'sqlite-local',
    sessionSecret: 'test-session-secret-key-minimum-32-chars!!',
  };

  const createA = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: {
      churchName: 'St Jude Cathedral',
      fullName: 'Chief Admin',
      username: 'chief.admin',
      pin: '101010',
    },
  });
  const adminToken = createA.json.token;
  const adminId = createA.json.user.id;
  const tenantId = createA.json.tenant.id;

  // Helper to create role user and log in
  const createAndLogin = async (username: string, role: string, pin = '202020') => {
    const created = await apiCall(ctx, '/api/users', {
      method: 'POST',
      token: adminToken,
      body: { fullName: `User ${role}`, username, pin, role },
    });
    assert.equal(created.status, 201, `Creating ${role} should succeed`);
    const login = await apiCall(ctx, '/api/auth/login', {
      method: 'POST',
      body: { tenantId, username, pin },
    });
    assert.equal(login.status, 200);
    return { token: login.json.token as string, id: created.json.user.id as string };
  };

  const secretary = await createAndLogin('sec.user', 'secretary');
  const finSec = await createAndLogin('fin.user', 'finance_secretary');
  const accountant = await createAndLogin('acc.user', 'accountant');
  const welfare = await createAndLogin('wel.user', 'welfare_officer');
  const standard = await createAndLogin('std.user', 'standard');

  // 1. Secretary cannot create an admin, promote a user to admin, or touch the admin user
  const secCreateAdmin = await apiCall(ctx, '/api/users', {
    method: 'POST',
    token: secretary.token,
    body: { fullName: 'Rogue Admin', username: 'rogue.admin', pin: '303030', role: 'admin' },
  });
  assert.equal(secCreateAdmin.status, 403);

  const secPromoteAdmin = await apiCall(ctx, `/api/users/${standard.id}`, {
    method: 'PATCH',
    token: secretary.token,
    body: { role: 'admin' },
  });
  assert.equal(secPromoteAdmin.status, 403);

  const secEditAdmin = await apiCall(ctx, `/api/users/${adminId}`, {
    method: 'PATCH',
    token: secretary.token,
    body: { pin: '989898' },
  });
  assert.equal(secEditAdmin.status, 403);

  const secDeleteAdmin = await apiCall(ctx, `/api/users/${adminId}`, {
    method: 'DELETE',
    token: secretary.token,
  });
  assert.equal(secDeleteAdmin.status, 403);

  // Secretary can add Youth member & Event, but CANNOT add transactions
  const secPush = await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: secretary.token,
    body: {
      changes: [
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-youth-1',
          payload: { syncId: 'mem-youth-1', fullName: 'Youth One', gender: 'Male', group: 'Youth', contributionEligible: false },
        },
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-adult-1',
          payload: { syncId: 'mem-adult-1', fullName: 'Adult One', gender: 'Female', group: 'Adult' },
        },
        {
          table: 'transactions',
          op: 'upsert',
          syncId: 'tx-sec-blocked',
          payload: { syncId: 'tx-sec-blocked', type: 'income', amount: 50, date: '2026-03-01', category: 'Tithes' },
        },
      ],
    },
  });
  assert.equal(secPush.status, 200);
  assert.deepEqual(secPush.json.applied, ['mem-youth-1', 'mem-adult-1']);
  assert.equal(secPush.json.rejected.length, 1);
  assert.equal(secPush.json.rejected[0].syncId, 'tx-sec-blocked');

  // 2. Finance Secretary can toggle Youth contributionEligible, CANNOT create members or edit Adult members
  const finPush = await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: finSec.token,
    body: {
      changes: [
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-youth-1',
          payload: { syncId: 'mem-youth-1', fullName: 'Tampered Name', group: 'Youth', contributionEligible: true },
        },
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-adult-1',
          payload: { syncId: 'mem-adult-1', fullName: 'Tampered Adult', group: 'Adult', contributionEligible: true },
        },
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-fin-new',
          payload: { syncId: 'mem-fin-new', fullName: 'Unauthorized New Member', group: 'Adult' },
        },
      ],
    },
  });
  assert.deepEqual(finPush.json.applied, ['mem-youth-1']);
  assert.equal(finPush.json.rejected.length, 2);

  // 3. Welfare Officer can write Welfare categories ONLY, and CANNOT write Church Rent, Members, or Events
  const welfarePush = await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: welfare.token,
    body: {
      changes: [
        {
          table: 'transactions',
          op: 'upsert',
          syncId: 'tx-wel-charity',
          payload: { syncId: 'tx-wel-charity', type: 'income', amount: 120, date: '2026-03-02', category: 'Charity (for The Needy)' },
        },
        {
          table: 'transactions',
          op: 'upsert',
          syncId: 'tx-wel-rent-blocked',
          payload: { syncId: 'tx-wel-rent-blocked', type: 'income', amount: 400, date: '2026-03-02', category: 'Church Rent' },
        },
        {
          table: 'members',
          op: 'upsert',
          syncId: 'mem-wel-blocked',
          payload: { syncId: 'mem-wel-blocked', fullName: 'Blocked', group: 'Adult' },
        },
        {
          table: 'events',
          op: 'upsert',
          syncId: 'ev-wel-blocked',
          payload: { syncId: 'ev-wel-blocked', name: 'Blocked Event', date: '2026-04-01' },
        },
      ],
    },
  });
  assert.deepEqual(welfarePush.json.applied, ['tx-wel-charity']);
  assert.equal(welfarePush.json.rejected.length, 3);

  // 4. Accountant can write transactions ONLY (cannot write members, events, or church notices)
  const accPush = await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: accountant.token,
    body: {
      changes: [
        {
          table: 'transactions',
          op: 'upsert',
          syncId: 'tx-acc-1',
          payload: { syncId: 'tx-acc-1', type: 'income', amount: 90, date: '2026-03-03', category: 'Church Rent' },
        },
        {
          table: 'events',
          op: 'upsert',
          syncId: 'ev-acc-blocked',
          payload: { syncId: 'ev-acc-blocked', name: 'Blocked', date: '2026-04-01' },
        },
      ],
    },
  });
  assert.deepEqual(accPush.json.applied, ['tx-acc-1']);
  assert.equal(accPush.json.rejected.length, 1);

  // 5. Standard user cannot write church records, notices, members, transactions, OR delete bible_versions,
  // and cannot read other users' settings_personal records on sync pull
  await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: adminToken,
    body: {
      changes: [
        {
          table: 'settings_personal',
          op: 'upsert',
          syncId: 'sp-admin-private',
          payload: { syncId: 'sp-admin-private', name: 'Admin Secret Profile', phone: '555-0199' },
        },
        {
          table: 'bible_versions',
          op: 'upsert',
          syncId: 'bible-shona-1',
          payload: { syncId: 'bible-shona-1', versionId: 'SHONA', versionAbbreviation: 'SHONA', versionName: 'Shona', booksData: { Genesis: { '1': ['Pakutanga'] } } },
        },
      ],
    },
  });

  const stdPush = await apiCall(ctx, '/api/sync/push', {
    method: 'POST',
    token: standard.token,
    body: {
      changes: [
        { table: 'members', op: 'upsert', syncId: 'm-std', payload: { fullName: 'X', group: 'Adult' } },
        { table: 'bible_versions', op: 'delete', syncId: 'bible-shona-1' },
        { table: 'study_notes', op: 'upsert', syncId: 'sn-std-1', payload: { title: 'My Study', rawContent: 'Note' } },
        { table: 'settings_personal', op: 'upsert', syncId: 'sp-std-1', payload: { name: 'Std Self', phone: '555-0100' } },
      ],
    },
  });
  assert.deepEqual(stdPush.json.applied, ['sp-std-1']);
  assert.equal(stdPush.json.rejected.length, 3);

  const stdNotice = await apiCall(ctx, '/api/notices', {
    method: 'POST',
    token: standard.token,
    body: { syncId: 'n-std', heading: 'Unauthorized', body: 'Test' },
  });
  assert.equal(stdNotice.status, 403);

  const stdPull = await apiCall(ctx, '/api/sync/pull?full=1', { token: standard.token });
  assert.equal(stdPull.status, 200);
  const personalSyncIds = stdPull.json.data.settings_personal.map((r: any) => r.syncId);
  assert.deepEqual(personalSyncIds, ['sp-std-1']);
});

test('Tenant wipe requires Admin role + fresh PIN confirmation', async () => {
  const db = createInMemoryD1();
  await ensureSchema(db);
  const ctx: ServerRuntimeContext = {
    db,
    engine: 'sqlite-local',
    sessionSecret: 'test-session-secret-key-minimum-32-chars!!',
  };

  const createA = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: {
      churchName: 'Wipe Test Church',
      fullName: 'Main Admin',
      username: 'main.admin',
      pin: '778899',
    },
  });
  const adminToken = createA.json.token;
  const tenantId = createA.json.tenant.id;

  await apiCall(ctx, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: { fullName: 'Sec User', username: 'sec.wipe', pin: '654321', role: 'secretary' },
  });
  const secLogin = await apiCall(ctx, '/api/auth/login', {
    method: 'POST',
    body: { tenantId, username: 'sec.wipe', pin: '654321' },
  });

  // Non-admin blocked
  const secWipe = await apiCall(ctx, '/api/tenant/wipe', {
    method: 'POST',
    token: secLogin.json.token,
    body: { pin: '654321' },
  });
  assert.equal(secWipe.status, 403);

  // Admin without PIN blocked
  const missingPin = await apiCall(ctx, '/api/tenant/wipe', {
    method: 'POST',
    token: adminToken,
    body: {},
  });
  assert.equal(missingPin.status, 400);

  // Admin with wrong PIN blocked
  const wrongPin = await apiCall(ctx, '/api/tenant/wipe', {
    method: 'POST',
    token: adminToken,
    body: { pin: '000000' },
  });
  assert.equal(wrongPin.status, 401);

  // Admin with valid fresh PIN succeeds
  const okWipe = await apiCall(ctx, '/api/tenant/wipe', {
    method: 'POST',
    token: adminToken,
    body: { pin: '778899' },
  });
  assert.equal(okWipe.status, 200);
  assert.equal(okWipe.json.ok, true);
});

test('PIN policy: enforces >=6 digits on new/reset PINs and migrates legacy 4-digit users', async () => {
  const db = createInMemoryD1();
  await ensureSchema(db);
  const ctx: ServerRuntimeContext = {
    db,
    engine: 'sqlite-local',
    sessionSecret: 'test-session-secret-key-minimum-32-chars!!',
  };

  // Reject 4-digit PIN when creating workspace
  const shortCreate = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: { churchName: 'Short Pin Church', fullName: 'Admin One', username: 'admin.one', pin: '1234' },
  });
  assert.equal(shortCreate.status, 400);

  // Accept 6-digit PIN when creating workspace
  const validCreate = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: { churchName: 'Secure Pin Church', fullName: 'Admin Secure', username: 'admin.sec', pin: '123456' },
  });
  assert.equal(validCreate.status, 201);
  const adminToken = validCreate.json.token;
  const tenantId = validCreate.json.tenant.id;

  // Reject 4-digit PIN when creating new user
  const shortUserCreate = await apiCall(ctx, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: { fullName: 'Short User', username: 'short.user', pin: '9999', role: 'standard' },
  });
  assert.equal(shortUserCreate.status, 400);

  // Create valid 6-digit user, then downgrade its DB hash & pin_length to simulate pre-existing 4-digit legacy user
  const legacyCreate = await apiCall(ctx, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: { fullName: 'Legacy Member', username: 'legacy.user', pin: '555555', role: 'standard' },
  });
  assert.equal(legacyCreate.status, 201);
  const legacyId = legacyCreate.json.user.id;

  // Compute PBKDF2 hash for legacy PIN '1234' using WebCrypto matching server/core.ts format
  const salt = new Uint8Array(16).fill(7);
  const km = await crypto.subtle.importKey('raw', new TextEncoder().encode('1234'), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, km, 256);
  const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const legacyHash = `${toHex(salt)}:${toHex(new Uint8Array(bits))}`;

  await db
    .prepare('UPDATE users SET pin_hash = ?, pin_length = 4, must_change_pin = 0 WHERE id = ?')
    .bind(legacyHash, legacyId)
    .run();

  // Legacy login detects <6 digits and triggers mandatory upgrade
  const legacyLogin = await apiCall(ctx, '/api/auth/login', {
    method: 'POST',
    body: { tenantId, username: 'legacy.user', pin: '1234' },
  });
  assert.equal(legacyLogin.status, 200);
  assert.equal(legacyLogin.json.user.mustChangePin, true);
  assert.equal(legacyLogin.json.user.requiresPinUpgrade, true);
  const legacyToken = legacyLogin.json.token;

  // Cannot keep legacy 4-digit PIN
  const keepAttempt = await apiCall(ctx, '/api/auth/change-pin', {
    method: 'POST',
    token: legacyToken,
    body: { action: 'keep' },
  });
  assert.equal(keepAttempt.status, 400);

  // Cannot change to another <6 digit PIN
  const shortUpgradeAttempt = await apiCall(ctx, '/api/auth/first-time-pin-reset', {
    method: 'POST',
    body: { tenantId, username: 'legacy.user', currentPin: '1234', newPin: '56789' },
  });
  assert.equal(shortUpgradeAttempt.status, 400);

  // Upgrading to 6+ digits succeeds
  const fullUpgrade = await apiCall(ctx, '/api/auth/first-time-pin-reset', {
    method: 'POST',
    body: { tenantId, username: 'legacy.user', currentPin: '1234', newPin: '654321' },
  });
  assert.equal(fullUpgrade.status, 200);
  assert.equal(fullUpgrade.json.user.mustChangePin, false);
  assert.equal(fullUpgrade.json.user.requiresPinUpgrade, false);
  assert.equal(fullUpgrade.json.user.pinLength, 6);
});

test('Rate limiting: lockouts apply per account AND per IP and expire after window', async () => {
  const db = createInMemoryD1();
  await ensureSchema(db);
  let clockMs = Date.UTC(2026, 2, 1, 12, 0, 0);
  const ctx: ServerRuntimeContext = {
    db,
    engine: 'sqlite-local',
    sessionSecret: 'test-session-secret-key-minimum-32-chars!!',
    now: () => clockMs,
  };

  const created = await apiCall(ctx, '/api/auth/create-workspace', {
    method: 'POST',
    body: { churchName: 'Rate Limit Temple', fullName: 'Rate Admin', username: 'rate.admin', pin: '123456' },
  });
  const tenantId = created.json.tenant.id;

  // 4 failures return 401, 5th triggers per-account lockout (429 + Retry-After)
  for (let i = 1; i <= 4; i++) {
    const res = await apiCall(ctx, '/api/auth/login', {
      method: 'POST',
      ip: '198.51.100.1',
      body: { tenantId, username: 'rate.admin', pin: '000000' },
    });
    assert.equal(res.status, 401);
  }

  const fifth = await apiCall(ctx, '/api/auth/login', {
    method: 'POST',
    ip: '198.51.100.1',
    body: { tenantId, username: 'rate.admin', pin: '000000' },
  });
  assert.equal(fifth.status, 429);
  assert.ok(Number(fifth.headers.get('Retry-After')) > 0);

  // Even from a brand-new IP AND even with the real PIN, the account remains locked
  const newIpAttempt = await apiCall(ctx, '/api/auth/login', {
    method: 'POST',
    ip: '198.51.100.2',
    body: { tenantId, username: 'rate.admin', pin: '123456' },
  });
  assert.equal(newIpAttempt.status, 429);

  // Advance clock by 20 minutes -> lockout clears and valid PIN succeeds
  clockMs += 20 * 60 * 1000;
  const unlockedAttempt = await apiCall(ctx, '/api/auth/login', {
    method: 'POST',
    ip: '198.51.100.2',
    body: { tenantId, username: 'rate.admin', pin: '123456' },
  });
  assert.equal(unlockedAttempt.status, 200);

  // Per-IP lockout after 15 failures across distinct nonexistent accounts
  for (let i = 1; i <= 15; i++) {
    const res = await apiCall(ctx, '/api/auth/login', {
      method: 'POST',
      ip: '198.51.100.99',
      body: { tenantId, username: `user${i}.spray`, pin: '000000' },
    });
    assert.equal(res.status, i < 15 ? 401 : 429);
  }
  const ipLocked = await apiCall(ctx, '/api/auth/login', {
    method: 'POST',
    ip: '198.51.100.99',
    body: { tenantId, username: 'rate.admin', pin: '123456' },
  });
  assert.equal(ipLocked.status, 429);
});

test('Security headers & CSP: report-only default, enforce mode toggle, and /api/csp-report', async () => {
  const reportOnly = buildSecurityHeaders();
  assert.ok(reportOnly['Content-Security-Policy-Report-Only']);
  assert.equal(reportOnly['Content-Security-Policy'], undefined);
  assert.match(CSP_POLICY_VALUE, /frame-ancestors 'none'/);
  assert.match(CSP_POLICY_VALUE, /img-src 'self' data: blob:/);
  assert.match(CSP_POLICY_VALUE, /https:\/\/raw\.githubusercontent\.com/);
  assert.equal(reportOnly['X-Content-Type-Options'], 'nosniff');
  assert.equal(reportOnly['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.ok(reportOnly['Strict-Transport-Security'].includes('max-age=31536000'));
  assert.ok(reportOnly['Permissions-Policy']);

  const enforced = buildSecurityHeaders({ cspMode: 'enforce' });
  assert.equal(enforced['Content-Security-Policy'], CSP_POLICY_VALUE);
  assert.equal(enforced['Content-Security-Policy-Report-Only'], undefined);

  const db = createInMemoryD1();
  const ctx: ServerRuntimeContext = { db, engine: 'sqlite-local' };
  const reportRes = await apiCall(ctx, '/api/csp-report', {
    method: 'POST',
    body: { 'csp-report': { 'violated-directive': 'script-src', 'blocked-uri': 'inline' } },
  });
  assert.equal(reportRes.status, 204);
});

test('CSV export/import via Papa Parse: headings on line 1, formula cells neutralized, clean re-import', () => {
  const headers = ['Full Name', 'Position', 'Gender', 'Group', 'Address', 'Phone', 'Email', 'DOB'];
  const rows = [
    ['=SUM(1,2)', '+cmd|calc', 'Male', 'Adult', '-1+1', '\t@SUM(A1)', 'member@church.org', '1990-05-01'],
    ['Jane "Grace", Moyo', 'Treasurer', 'Female', 'Adult', '\r=1+1', '+263771234567', 'jane@church.org', '1988-02-14'],
  ];

  const csvText = unparseCsvWithLine1Headers(headers, rows);
  const firstLine = csvText.split(/\r?\n/)[0];
  assert.equal(firstLine, '"Full Name","Position","Gender","Group","Address","Phone","Email","DOB"');

  // Verify dangerous prefixes are neutralized in raw CSV
  assert.equal(neutralizeCsvCell('=1+1'), "'=1+1");
  assert.equal(neutralizeCsvCell('+cmd'), "'+cmd");
  assert.equal(neutralizeCsvCell('-1'), "'-1");
  assert.equal(neutralizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(neutralizeCsvCell('\t=cmd'), "'\t=cmd");
  assert.equal(neutralizeCsvCell('\r=cmd'), "'\r=cmd");
  assert.ok(csvText.includes(`"'=SUM(1,2)"`));

  // Verify clean round-trip re-import
  const parsed = parseCsvWithHeaders<Record<string, string>>(csvText);
  assert.equal(parsed.data.length, 2);
  assert.equal(parsed.data[0]['Full Name'], '=SUM(1,2)');
  assert.equal(parsed.data[0]['Position'], '+cmd|calc');
  assert.equal(parsed.data[1]['Full Name'], 'Jane "Grace", Moyo');
});
