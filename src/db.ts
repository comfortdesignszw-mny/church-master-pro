import Dexie, { type Table, type Transaction as DexieTransaction } from 'dexie';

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
  category?: 'Service' | 'Study Group' | 'Community Outreach' | 'Other';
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
  completedVerses: string[];
  progressPercent: number;
  lastUpdated: string;
}

export interface SyncOutboxItem {
  id?: number;
  table: SyncTableName;
  op: 'upsert' | 'delete';
  syncId: string;
  updatedAt: string;
  payload: Record<string, unknown>;
}

export interface SyncMetadataItem {
  key: string;
  value: string;
}

// Flag to prevent infinite outbox queuing when applying incoming cloud sync records
let applyingRemoteSync = false;
export function setApplyingRemoteSync(val: boolean) {
  applyingRemoteSync = val;
}
export function isApplyingRemoteSync(): boolean {
  return applyingRemoteSync;
}

let outboxListener: (() => void) | null = null;
export function setOutboxChangeListener(cb: (() => void) | null) {
  outboxListener = cb;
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
        if (payload.memberId === -1) {
          payload.memberSyncId = 'COLLECTIVE';
        } else if (typeof payload.memberId === 'number') {
          const m = await dbInstance.members.get(payload.memberId);
          payload.memberSyncId = m?.syncId || null;
        } else {
          payload.memberSyncId = null;
        }

        if (typeof payload.eventId === 'number') {
          const ev = await dbInstance.events.get(payload.eventId);
          payload.eventSyncId = ev?.syncId || null;
        } else {
          payload.eventSyncId = null;
        }
      } else if (table === 'reading_progress') {
        const topicId = Number(payload.topicId);
        if (!Number.isNaN(topicId) && topicId > 0) {
          const topic = await dbInstance.study_topics.get(topicId);
          payload.topicSyncId = topic?.syncId || '';
        } else {
          payload.topicSyncId = '';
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
      'bible_versions'
    ];

    for (const tableName of syncedTables) {
      const table = this.table(tableName);

      table.hook('creating', (_primKey, obj: Record<string, unknown>, trans: DexieTransaction) => {
        if (applyingRemoteSync) return;
        const syncId = typeof obj.syncId === 'string' && obj.syncId ? obj.syncId : crypto.randomUUID();
        const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString();
        obj.syncId = syncId;
        obj.updatedAt = updatedAt;

        const snapshot = { ...obj };
        trans.on('complete', () => {
          void enqueueOutboxItem(this, tableName, 'upsert', syncId, updatedAt, snapshot);
        });
      });

      table.hook('updating', (mods: Record<string, unknown>, _primKey, obj: Record<string, unknown>, trans: DexieTransaction) => {
        if (applyingRemoteSync) return;
        const syncId = typeof obj.syncId === 'string' && obj.syncId ? obj.syncId : crypto.randomUUID();
        const updatedAt = new Date().toISOString();
        const merged = { ...obj, ...mods, syncId, updatedAt };

        trans.on('complete', () => {
          void enqueueOutboxItem(this, tableName, 'upsert', syncId, updatedAt, merged);
        });

        return { syncId, updatedAt };
      });

      table.hook('deleting', (_primKey, obj: Record<string, unknown>, trans: DexieTransaction) => {
        if (applyingRemoteSync) return;
        const syncId = typeof obj?.syncId === 'string' ? obj.syncId : '';
        if (!syncId) return;
        const updatedAt = new Date().toISOString();

        trans.on('complete', () => {
          void enqueueOutboxItem(this, tableName, 'delete', syncId, updatedAt, {});
        });
      });
    }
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
    const copy = {
      ...tr,
      syncId: tr.syncId || crypto.randomUUID(),
      updatedAt: new Date().toISOString(),
      memberId: tr.memberId === -1 ? -1 : (tr.memberId ? memberIdMap.get(tr.memberId) ?? null : null),
      eventId: tr.eventId ? eventIdMap.get(tr.eventId) ?? null : null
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
