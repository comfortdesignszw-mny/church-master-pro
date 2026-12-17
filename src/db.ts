import Dexie, { type PromiseExtended, type Table, type Transaction as DexieTransaction } from 'dexie';
import {
  CHURCH_DB_EXPECTED_STORES,
  consumePendingIndexedDbBackup,
  ensureCompatibleIndexedDbSchema
} from '@/lib/idbRepair';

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

export interface Member {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  fullName: string;
  position: string;
  gender: string;
  group: string;
  phone: string;
  email: string;
  address?: string;
  dob?: string;
  contributionEligible?: boolean;
}

export interface ChurchEvent {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  name: string;
  venue: string;
  date: string;
  endDate?: string;
  time: string;
  expectedContribution: number;
  reminderSet?: boolean;
  rsvps?: Record<number, 'Attending' | 'Maybe' | 'Declined'>;
  category?: string;
}

export interface Transaction {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  type: 'income' | 'expense';
  category: string;
  amount: number;
  eventId?: number | null;
  memberId?: number | null;
  eventSyncId?: string | null;
  memberSyncId?: string | null;
  isFamilyContribution?: boolean;
  familyLabel?: string;
  familyMemberIds?: number[];
  familyMemberSyncIds?: string[];
  date: string;
  notes: string;
}

export interface SettingsChurch {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  name: string;
  logo: string; // base64
  branch: string;
  district: string;
  province: string;
  phone: string;
  address: string;
  email: string;
  venue: string;
}

export interface SettingsPersonal {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  userId?: string;
  name: string;
  profileImage: string; // base64
  phone: string;
  email: string;
  position: string;
}

export interface BibleVersion {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  versionId: string;
  versionAbbreviation: string;
  versionName: string;
  language: string;
  booksData: Record<string, Record<string, string[]>>;
}

export interface BibleInteraction {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  version: string;
  book: string;
  chapter: number;
  verse: number;
  type: 'highlight' | 'bookmark';
  color?: string;
  notes?: string;
  createdAt: string;
}

export interface StudyNote {
  id?: number;
  syncId?: string;
  updatedAt: string;
  title: string;
  rawContent: string;
  htmlContent: string;
  linkedVerses: string[];
}

export interface StudyTopic {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  title: string;
  description: string;
  category: string;
  verses: string[];
  createdAt: string;
}

export interface ReadingGroupProgress {
  id?: number;
  syncId?: string;
  updatedAt?: string;
  groupName: string;
  topicId: number;
  topicSyncId?: string;
  completedVerses: string[];
  progressPercent: number;
  lastUpdated: string;
}

export interface NoticeAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'document';
  dataUrl: string;
}

export interface NoticeTaggedUser {
  userId: string;
  username: string;
  fullName: string;
}

export interface ChurchNotice {
  id?: number;
  syncId: string;
  heading: string;
  body: string;
  bannerImage: string;
  attachments: NoticeAttachment[];
  taggedUsers: NoticeTaggedUser[];
  likes: string[];
  authorUserId: string;
  authorName: string;
  authorRole: 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'welfare_officer' | 'standard';
  authorAvatar?: string;
  createdAt: string;
  editedAt?: string | null;
  editedByUserId?: string | null;
  editedByName?: string | null;
  editedByRole?: 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'welfare_officer' | 'standard' | null;
  isAdminEdited: boolean;
  updatedAt: string;
}

export interface NoticeReply {
  id?: number;
  syncId: string;
  noticeSyncId: string;
  body: string;
  taggedUsers: NoticeTaggedUser[];
  authorUserId: string;
  authorName: string;
  authorRole: 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'welfare_officer' | 'standard';
  authorAvatar?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SyncOutboxItem {
  id?: number;
  table: SyncTableName;
  op: 'upsert' | 'delete';
  syncId: string;
  updatedAt: string;
  payload: Record<string, unknown>;
  retryCount?: number;
  lastError?: string;
}

export interface SyncMetadataItem {
  key: string;
  value: string;
}

// Reference-counted lock to prevent infinite outbox queuing when applying incoming cloud sync records
let applyingRemoteSyncDepth = 0;
export function setApplyingRemoteSync(val: boolean) {
  if (val) {
    applyingRemoteSyncDepth++;
  } else {
    applyingRemoteSyncDepth = Math.max(0, applyingRemoteSyncDepth - 1);
  }
}
export function isApplyingRemoteSync(): boolean {
  return applyingRemoteSyncDepth > 0;
}

let persistentStorageRequested = false;
export async function ensureDurableDeviceStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      return false;
    }
    if (!persistentStorageRequested) {
      persistentStorageRequested = true;
      const alreadyPersisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      if (alreadyPersisted) return true;
      return await navigator.storage.persist();
    }
    return navigator.storage.persisted ? await navigator.storage.persisted() : false;
  } catch {
    return false;
  }
}

let outboxListener: (() => void) | null = null;
export function setOutboxChangeListener(cb: (() => void) | null) {
  outboxListener = cb;
}

const inFlightEnqueues = new Set<Promise<void>>();

function trackEnqueue(promise: Promise<void>) {
  inFlightEnqueues.add(promise);
  void promise.finally(() => {
    inFlightEnqueues.delete(promise);
  });
}

export async function flushPendingOutboxEnqueues(): Promise<void> {
  // Yield one microtask so Dexie trans.on('complete') callbacks have registered their enqueue tasks
  await Promise.resolve();
  while (inFlightEnqueues.size > 0) {
    await Promise.allSettled(Array.from(inFlightEnqueues));
  }
}

async function enqueueOutboxItem(
  dbInstance: ChurchMasterDatabase,
  table: SyncTableName,
  op: 'upsert' | 'delete',
  syncId: string,
  updatedAt: string,
  rawPayload: Record<string, unknown>
) {
  try {
    const payload: Record<string, unknown> = { ...rawPayload };

    if (op === 'upsert') {
      if (table === 'transactions') {
        if (typeof payload.memberSyncId !== 'string' || !payload.memberSyncId) {
          if (payload.memberId === -1) {
            payload.memberSyncId = 'COLLECTIVE';
          } else if (typeof payload.memberId === 'number') {
            const m = await dbInstance.members.get(payload.memberId);
            payload.memberSyncId = m?.syncId || null;
          } else {
            payload.memberSyncId = null;
          }
        }

        if (typeof payload.eventSyncId !== 'string' || !payload.eventSyncId) {
          if (typeof payload.eventId === 'number') {
            const ev = await dbInstance.events.get(payload.eventId);
            payload.eventSyncId = ev?.syncId || null;
          } else {
            payload.eventSyncId = null;
          }
        }

        if (Array.isArray(payload.familyMemberIds) && payload.familyMemberIds.length > 0) {
          const resolvedFamilySyncIds: string[] = [];
          const existingSyncIds = Array.isArray(payload.familyMemberSyncIds)
            ? payload.familyMemberSyncIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
            : [];
          for (const rawId of payload.familyMemberIds) {
            const numId = Number(rawId);
            if (!Number.isFinite(numId) || numId <= 0) continue;
            const m = await dbInstance.members.get(numId);
            if (m?.syncId && !resolvedFamilySyncIds.includes(m.syncId)) {
              resolvedFamilySyncIds.push(m.syncId);
            }
          }
          for (const sid of existingSyncIds) {
            if (!resolvedFamilySyncIds.includes(sid)) {
              resolvedFamilySyncIds.push(sid);
            }
          }
          payload.familyMemberSyncIds = resolvedFamilySyncIds;
        } else if (!Array.isArray(payload.familyMemberSyncIds)) {
          payload.familyMemberSyncIds = [];
        }
      } else if (table === 'reading_progress') {
        if (typeof payload.topicSyncId !== 'string' || !payload.topicSyncId) {
          const topicId = Number(payload.topicId);
          if (!Number.isNaN(topicId) && topicId > 0) {
            const topic = await dbInstance.study_topics.get(topicId);
            payload.topicSyncId = topic?.syncId || '';
          } else {
            payload.topicSyncId = '';
          }
        }
      }
    }

    // Coalesce any existing outbox item for the same (table, syncId)
    await dbInstance.transaction('rw', dbInstance.sync_outbox, async () => {
      const existing = await dbInstance.sync_outbox
        .where('[table+syncId]')
        .equals([table, syncId])
        .toArray();
      for (const item of existing) {
        if (item.id !== undefined) {
          await dbInstance.sync_outbox.delete(item.id);
        }
      }
      await dbInstance.sync_outbox.add({
        table,
        op,
        syncId,
        updatedAt,
        payload
      });
    });

    if (outboxListener) {
      outboxListener();
    }
  } catch (err) {
    console.error('[Outbox enqueue error]', err);
  }
}

export class ChurchMasterDatabase extends Dexie {
  members!: Table<Member, number>;
  events!: Table<ChurchEvent, number>;
  transactions!: Table<Transaction, number>;
  settings_church!: Table<SettingsChurch, number>;
  settings_personal!: Table<SettingsPersonal, number>;
  bible_versions!: Table<BibleVersion, number>;
  bible_interactions!: Table<BibleInteraction, number>;
  study_notes!: Table<StudyNote, number>;
  study_topics!: Table<StudyTopic, number>;
  reading_progress!: Table<ReadingGroupProgress, number>;
  church_notices!: Table<ChurchNotice, number>;
  notice_replies!: Table<NoticeReply, number>;
  sync_outbox!: Table<SyncOutboxItem, number>;
  sync_meta!: Table<SyncMetadataItem, string>;

  constructor(databaseName = 'ChurchMasterProDB') {
    super(databaseName);

    this.version(1).stores({
      members: '++id, fullName, position, gender, group, phone, email',
      events: '++id, name, venue, date, time, expectedContribution',
      transactions: '++id, type, category, amount, eventId, memberId, date, notes',
      settings_church: '++id, name, branch, district, province, phone, address, email, venue',
      settings_personal: '++id, name, phone, email, position'
    });

    this.version(2).stores({
      members: '++id, fullName, position, gender, group, phone, email',
      events: '++id, name, venue, date, time, expectedContribution',
      transactions: '++id, type, category, amount, eventId, memberId, date, notes',
      settings_church: '++id, name, branch, district, province, phone, address, email, venue',
      settings_personal: '++id, name, phone, email, position',
      bible_versions: 'id, versionAbbreviation, versionName, language',
      bible_interactions: '++id, version, book, chapter, verse, type',
      study_notes: '++id, title, updatedAt'
    });

    this.version(3).stores({
      members: '++id, fullName, position, gender, group, phone, email',
      events: '++id, name, venue, date, time, expectedContribution',
      transactions: '++id, type, category, amount, eventId, memberId, date, notes',
      settings_church: '++id, name, branch, district, province, phone, address, email, venue',
      settings_personal: '++id, name, phone, email, position',
      bible_versions: 'id, versionAbbreviation, versionName, language',
      bible_interactions: '++id, version, book, chapter, verse, type',
      study_notes: '++id, title, updatedAt',
      study_topics: '++id, title, category, createdAt',
      reading_progress: '++id, groupName, topicId, lastUpdated'
    });

    // Drop legacy v2/v3 bible_versions store (which used non-autoincrement 'id')
    // before recreating it with '++id' in v4, preventing Dexie UpgradeError on returning browsers.
    this.version(3.5).stores({
      bible_versions: null
    });

    this.version(4).stores({
      members: '++id, syncId, fullName, position, gender, group, phone, email',
      events: '++id, syncId, name, venue, date, time, expectedContribution',
      transactions: '++id, syncId, type, category, amount, eventId, memberId, date, notes',
      settings_church: '++id, syncId, name, branch, district, province, phone, address, email, venue',
      settings_personal: '++id, name, phone, email, position',
      bible_versions: '++id, syncId, versionId, versionAbbreviation',
      bible_interactions: '++id, syncId, version, book, chapter, verse, type',
      study_notes: '++id, syncId, title, updatedAt',
      study_topics: '++id, syncId, title, category, createdAt',
      reading_progress: '++id, syncId, groupName, topicId, lastUpdated',
      sync_outbox: '++id, [table+syncId], table, updatedAt',
      sync_meta: 'key'
    });

    this.version(5).stores({
      members: '++id, syncId, fullName, position, gender, group, phone, email',
      events: '++id, syncId, name, venue, date, time, expectedContribution',
      transactions: '++id, syncId, type, category, amount, eventId, memberId, date, notes',
      settings_church: '++id, syncId, name, branch, district, province, phone, address, email, venue',
      settings_personal: '++id, syncId, userId, name, phone, email, position',
      bible_versions: '++id, syncId, versionId, versionAbbreviation',
      bible_interactions: '++id, syncId, version, book, chapter, verse, type',
      study_notes: '++id, syncId, title, updatedAt',
      study_topics: '++id, syncId, title, category, createdAt',
      reading_progress: '++id, syncId, groupName, topicId, lastUpdated',
      sync_outbox: '++id, [table+syncId], table, updatedAt',
      sync_meta: 'key'
    });

    this.version(6).stores({
      members: '++id, syncId, fullName, position, gender, group, phone, email',
      events: '++id, syncId, name, venue, date, time, expectedContribution',
      transactions: '++id, syncId, type, category, amount, eventId, memberId, date, notes',
      settings_church: '++id, syncId, name, branch, district, province, phone, address, email, venue',
      settings_personal: '++id, syncId, userId, name, phone, email, position',
      bible_versions: '++id, syncId, versionId, versionAbbreviation',
      bible_interactions: '++id, syncId, version, book, chapter, verse, type',
      study_notes: '++id, syncId, title, updatedAt',
      study_topics: '++id, syncId, title, category, createdAt',
      reading_progress: '++id, syncId, groupName, topicId, lastUpdated',
      church_notices: '++id, syncId, createdAt, updatedAt, authorUserId, isAdminEdited',
      notice_replies: '++id, syncId, noticeSyncId, createdAt, updatedAt, authorUserId',
      sync_outbox: '++id, [table+syncId], table, updatedAt',
      sync_meta: 'key'
    });

    const syncedTables: SyncTableName[] = [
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
    ];

    for (const tableName of syncedTables) {
      const table = this.table(tableName);

      table.hook('creating', (_primKey, obj: Record<string, unknown>, trans: DexieTransaction) => {
        if (applyingRemoteSyncDepth > 0) return;
        const syncId = typeof obj.syncId === 'string' && obj.syncId ? obj.syncId : crypto.randomUUID();
        const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString();
        obj.syncId = syncId;
        obj.updatedAt = updatedAt;

        const snapshot = { ...obj };
        trans.on('complete', () => {
          trackEnqueue(enqueueOutboxItem(this, tableName, 'upsert', syncId, updatedAt, snapshot));
        });
      });

      table.hook('updating', (mods: Record<string, unknown>, _primKey, obj: Record<string, unknown>, trans: DexieTransaction) => {
        if (applyingRemoteSyncDepth > 0) return;
        const syncId = typeof obj.syncId === 'string' && obj.syncId ? obj.syncId : crypto.randomUUID();
        const updatedAt = new Date().toISOString();
        const merged = { ...obj, ...mods, syncId, updatedAt };

        trans.on('complete', () => {
          trackEnqueue(enqueueOutboxItem(this, tableName, 'upsert', syncId, updatedAt, merged));
        });

        return { syncId, updatedAt };
      });

      table.hook('deleting', (_primKey, obj: Record<string, unknown>, trans: DexieTransaction) => {
        if (applyingRemoteSyncDepth > 0) return;
        const syncId = typeof obj?.syncId === 'string' ? obj.syncId : '';
        if (!syncId) return;
        const updatedAt = new Date().toISOString();

        trans.on('complete', () => {
          trackEnqueue(enqueueOutboxItem(this, tableName, 'delete', syncId, updatedAt, {}));
        });
      });
    }

    this.on('ready', async () => {
      const backup = consumePendingIndexedDbBackup(this.name);
      if (!backup) return;
      setApplyingRemoteSync(true);
      try {
        for (const [storeName, rawRows] of Object.entries(backup)) {
          if (!Array.isArray(rawRows) || rawRows.length === 0) continue;
          if (!this.tables.some(t => t.name === storeName)) continue;
          try {
            const tbl = this.table(storeName);
            const cleanedRows = rawRows.map(item => {
              const row = { ...(item as Record<string, unknown>) };
              if (storeName === 'bible_versions' && typeof row.id !== 'number') {
                delete row.id;
              }
              return row;
            });
            await tbl.bulkPut(cleanedRows);
          } catch {
            // Skip any single malformed legacy row without blocking restoration
          }
        }
      } finally {
        setApplyingRemoteSync(false);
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
        await ensureCompatibleIndexedDbSchema(this.name, CHURCH_DB_EXPECTED_STORES);
        try {
          return (await super.open()) as this;
        } catch (err: unknown) {
          const errObj = err as { name?: string; message?: string };
          const msg = String(errObj?.message || err || '');
          if (errObj?.name === 'UpgradeError' || msg.includes('changing primary key') || msg.includes('UpgradeError')) {
            await ensureCompatibleIndexedDbSchema(this.name, CHURCH_DB_EXPECTED_STORES, true);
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

const dbRegistry = new Map<string, ChurchMasterDatabase>();

export function getTenantDatabase(tenantId?: string | null): ChurchMasterDatabase {
  const dbName = tenantId ? `ChurchMasterProDB_${tenantId}` : 'ChurchMasterProDB';
  let instance = dbRegistry.get(dbName);
  if (!instance) {
    instance = new ChurchMasterDatabase(dbName);
    dbRegistry.set(dbName, instance);
  }
  return instance;
}

export let db: ChurchMasterDatabase = getTenantDatabase(null);

export function switchActiveDatabase(tenantId?: string | null): ChurchMasterDatabase {
  db = getTenantDatabase(tenantId);
  return db;
}

export async function deleteTenantDatabasePermanently(tenantId?: string | null): Promise<void> {
  const dbName = tenantId ? `ChurchMasterProDB_${tenantId}` : 'ChurchMasterProDB';
  const existing = dbRegistry.get(dbName);
  if (existing) {
    try {
      existing.close();
    } catch {
      // safe ignore
    }
    dbRegistry.delete(dbName);
  }
  if (db.name === dbName) {
    db = new ChurchMasterDatabase('ChurchMasterProDB');
    if (dbName !== 'ChurchMasterProDB') {
      dbRegistry.set('ChurchMasterProDB', db);
    }
  }
  await Dexie.delete(dbName);
}

export async function checkLegacyLocalDataExists(): Promise<boolean> {
  const legacyDb = getTenantDatabase(null);
  const [mCount, eCount, tCount] = await Promise.all([
    legacyDb.members.count(),
    legacyDb.events.count(),
    legacyDb.transactions.count()
  ]);
  return mCount > 0 || eCount > 0 || tCount > 0;
}

export async function migrateLegacyDataIntoActiveDb(targetTenantId: string): Promise<number> {
  const legacyDb = getTenantDatabase(null);
  const targetDb = getTenantDatabase(targetTenantId);

  const [members, events, transactions, notes, interactions, topics, progress] = await Promise.all([
    legacyDb.members.toArray(),
    legacyDb.events.toArray(),
    legacyDb.transactions.toArray(),
    legacyDb.study_notes.toArray(),
    legacyDb.bible_interactions.toArray(),
    legacyDb.study_topics.toArray(),
    legacyDb.reading_progress.toArray()
  ]);

  let migrated = 0;
  const memberIdMap = new Map<number, number>();
  const eventIdMap = new Map<number, number>();
  const topicIdMap = new Map<number, number>();

  for (const m of members) {
    const oldId = m.id;
    const copy = { ...m, syncId: m.syncId || crypto.randomUUID(), updatedAt: new Date().toISOString() };
    delete copy.id;
    const newId = await targetDb.members.add(copy);
    if (oldId !== undefined) memberIdMap.set(oldId, newId);
    migrated++;
  }

  for (const ev of events) {
    const oldId = ev.id;
    const copy = { ...ev, syncId: ev.syncId || crypto.randomUUID(), updatedAt: new Date().toISOString() };
    delete copy.id;
    const newId = await targetDb.events.add(copy);
    if (oldId !== undefined) eventIdMap.set(oldId, newId);
    migrated++;
  }

  for (const tr of transactions) {
    const remappedFamilyIds = Array.isArray(tr.familyMemberIds)
      ? tr.familyMemberIds
          .map(oldMId => memberIdMap.get(oldMId))
          .filter((newMId): newMId is number => typeof newMId === 'number')
      : undefined;
    const copy = {
      ...tr,
      syncId: tr.syncId || crypto.randomUUID(),
      updatedAt: new Date().toISOString(),
      memberId: tr.memberId === -1 ? -1 : (tr.memberId ? memberIdMap.get(tr.memberId) ?? null : null),
      eventId: tr.eventId ? eventIdMap.get(tr.eventId) ?? null : null,
      ...(remappedFamilyIds ? { familyMemberIds: remappedFamilyIds } : {})
    };
    delete copy.id;
    await targetDb.transactions.add(copy);
    migrated++;
  }

  for (const topic of topics) {
    const oldId = topic.id;
    const copy = { ...topic, syncId: topic.syncId || crypto.randomUUID(), updatedAt: new Date().toISOString() };
    delete copy.id;
    const newId = await targetDb.study_topics.add(copy);
    if (oldId !== undefined) topicIdMap.set(oldId, newId);
    migrated++;
  }

  for (const prog of progress) {
    const mappedTopicId = topicIdMap.get(prog.topicId);
    if (!mappedTopicId) continue;
    const copy = {
      ...prog,
      topicId: mappedTopicId,
      syncId: prog.syncId || crypto.randomUUID(),
      updatedAt: new Date().toISOString()
    };
    delete copy.id;
    await targetDb.reading_progress.add(copy);
    migrated++;
  }

  for (const note of notes) {
    const copy = { ...note, syncId: note.syncId || crypto.randomUUID(), updatedAt: new Date().toISOString() };
    delete copy.id;
    await targetDb.study_notes.add(copy);
    migrated++;
  }

  for (const inter of interactions) {
    const copy = { ...inter, syncId: inter.syncId || crypto.randomUUID(), updatedAt: new Date().toISOString() };
    delete copy.id;
    await targetDb.bible_interactions.add(copy);
    migrated++;
  }

  return migrated;
}

/**
 * Ensures any pre-existing local IndexedDB rows missing syncIds (or created prior to reliable cloud sync)
 * are assigned stable syncIds and queued once into sync_outbox for roles permitted to write each table.
 */
export async function backfillUnsyncedLocalRecords(
  tenantId: string,
  allowedTables: SyncTableName[],
  options?: { force?: boolean; currentUserId?: string; isAdmin?: boolean }
): Promise<number> {
  const activeDb = getTenantDatabase(tenantId);
  const doneMeta = await activeDb.sync_meta.get('initialBackfillDone_v3');
  if (doneMeta?.value === '1' && !options?.force) {
    return 0;
  }

  let queued = 0;
  const now = new Date().toISOString();
  const tableOrder: SyncTableName[] = [
    'settings_church',
    'settings_personal',
    'members',
    'events',
    'study_topics',
    'church_notices',
    'transactions',
    'reading_progress',
    'study_notes',
    'bible_interactions',
    'notice_replies',
    'bible_versions'
  ].filter(t => allowedTables.includes(t as SyncTableName)) as SyncTableName[];

  for (const tableName of tableOrder) {
    const table = activeDb.table(tableName);
    const rows = (await table.toArray()) as Array<Record<string, unknown>>;
    for (const row of rows) {
      if (
        tableName === 'bible_versions' &&
        String(row.versionAbbreviation || '').toUpperCase() === 'SEED'
      ) {
        continue;
      }
      if (
        tableName === 'settings_personal' &&
        !options?.isAdmin &&
        options?.currentUserId &&
        row.userId &&
        String(row.userId) !== options.currentUserId
      ) {
        continue;
      }
      if (
        (tableName === 'church_notices' || tableName === 'notice_replies') &&
        !options?.isAdmin &&
        options?.currentUserId &&
        row.authorUserId &&
        String(row.authorUserId) !== options.currentUserId
      ) {
        continue;
      }

      let syncId = typeof row.syncId === 'string' && row.syncId ? row.syncId : '';
      const updatedAt = typeof row.updatedAt === 'string' && row.updatedAt ? row.updatedAt : now;
      if (!syncId && row.id !== undefined) {
        syncId =
          tableName === 'bible_versions' && row.versionAbbreviation
            ? `bible-${String(row.versionAbbreviation).toLowerCase()}`
            : crypto.randomUUID();
        setApplyingRemoteSync(true);
        try {
          await table.update(row.id, { syncId, updatedAt });
        } finally {
          setApplyingRemoteSync(false);
        }
        row.syncId = syncId;
        row.updatedAt = updatedAt;
      }
      if (!syncId) continue;

      const existingQueued = await activeDb.sync_outbox
        .where('[table+syncId]')
        .equals([tableName, syncId])
        .count();
      if (existingQueued === 0) {
        await enqueueOutboxItem(activeDb, tableName, 'upsert', syncId, updatedAt, row);
        queued++;
      }
    }
  }

  await activeDb.sync_meta.put({ key: 'initialBackfillDone_v3', value: '1' });
  return queued;
}

