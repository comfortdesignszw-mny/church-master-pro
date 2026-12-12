import {
  backfillUnsyncedLocalRecords,
  ensureDurableDeviceStorage,
  flushPendingOutboxEnqueues,
  getTenantDatabase,
  setApplyingRemoteSync,
  type ChurchMasterDatabase,
  type ChurchNotice,
  type NoticeAttachment,
  type NoticeReply,
  type NoticeTaggedUser,
  type SyncOutboxItem,
  type SyncTableName
} from '@/db';
import { fetchWithRetry, parseJsonSafely } from '@/lib/api';

export interface SyncStatusState {
  status: 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
  lastSyncedAt: string | null;
  pendingCount: number;
  errorMessage: string | null;
}

interface PullResponse {
  serverTime: string;
  isFullPull?: boolean;
  tenant: {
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
    createdAt: string;
    updatedAt: string;
  };
  user: {
    id: string;
    tenantId: string;
    fullName: string;
    username: string;
    role: 'admin' | 'secretary' | 'finance_secretary' | 'accountant' | 'standard';
    profileImage?: string;
    phone?: string;
    email?: string;
    position?: string;
    isActive: boolean;
    mustChangePin?: boolean;
    createdAt: string;
  };
  availableBibleVersions?: Array<{
    syncId: string;
    versionId: string;
    versionAbbreviation: string;
    versionName: string;
    language: string;
    updatedAt: string;
  }>;
  data: {
    settings_church: Array<Record<string, unknown>>;
    settings_personal?: Array<Record<string, unknown>>;
    members: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
    transactions: Array<Record<string, unknown>>;
    bible_interactions: Array<Record<string, unknown>>;
    study_notes: Array<Record<string, unknown>>;
    study_topics: Array<Record<string, unknown>>;
    reading_progress: Array<Record<string, unknown>>;
    bible_versions: Array<Record<string, unknown>>;
    church_notices?: Array<Record<string, unknown>>;
    notice_replies?: Array<Record<string, unknown>>;
  };
}

export interface RunCloudSyncOptions {
  tenantId: string;
  token: string;
  forceFull?: boolean;
  allowedTables?: SyncTableName[];
  currentUserId?: string;
  isAdmin?: boolean;
  onServerProfileUpdate?: (tenant: PullResponse['tenant'], user: PullResponse['user']) => void;
  onNewRemoteNotices?: (notices: ChurchNotice[], isFullPull: boolean) => void;
  onNewRemoteReplies?: (replies: NoticeReply[], isFullPull: boolean) => void;
}

const TABLE_PUSH_PRIORITY: Record<SyncTableName, number> = {
  settings_church: 1,
  settings_personal: 2,
  members: 3,
  events: 4,
  study_topics: 5,
  church_notices: 6,
  transactions: 7,
  reading_progress: 8,
  study_notes: 9,
  bible_interactions: 10,
  notice_replies: 11,
  bible_versions: 12
};

const MAX_BATCH_ITEMS = 15;
const MAX_BATCH_BYTES = 750_000;
const MAX_OUTBOX_ITEM_RETRIES = 4;

export const SYNC_BROADCAST_CHANNEL = 'church-master-sync';

export function broadcastWorkspaceSyncEvent(tenantId: string, kind = 'synced'): void {
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
    channel.postMessage({ tenantId, kind, ts: Date.now() });
    channel.close();
  } catch {
    // BroadcastChannel unavailable
  }
}

let activeSyncPromise: Promise<{ ok: boolean; serverTime?: string; error?: string }> | null = null;
let queuedOptions: RunCloudSyncOptions | null = null;

function chunkOutboxItems(items: SyncOutboxItem[]): SyncOutboxItem[][] {
  const sorted = [...items].sort((a, b) => {
    const retryDiff = (a.retryCount ?? 0) - (b.retryCount ?? 0);
    if (retryDiff !== 0) return retryDiff;
    const pDiff = (TABLE_PUSH_PRIORITY[a.table] ?? 99) - (TABLE_PUSH_PRIORITY[b.table] ?? 99);
    if (pDiff !== 0) return pDiff;
    return (a.id ?? 0) - (b.id ?? 0);
  });

  const chunks: SyncOutboxItem[][] = [];
  let current: SyncOutboxItem[] = [];
  let currentBytes = 0;

  for (const item of sorted) {
    let itemBytes = 512;
    try {
      itemBytes = JSON.stringify(item.payload || {}).length + 256;
    } catch {
      itemBytes = 1024;
    }

    if (current.length > 0 && (current.length >= MAX_BATCH_ITEMS || currentBytes + itemBytes > MAX_BATCH_BYTES)) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

async function upsertBySyncId(
  table: ChurchMasterDatabase[SyncTableName],
  syncId: string,
  record: Record<string, unknown>,
  deletedAt: string | null
): Promise<'inserted' | 'updated' | 'deleted' | 'noop'> {
  const matches = await (table as any).where('syncId').equals(syncId).toArray();
  const primary = matches[0];

  // Clean up any duplicate rows sharing the same syncId
  for (let i = 1; i < matches.length; i++) {
    if (matches[i]?.id !== undefined) {
      await (table as any).delete(matches[i].id);
    }
  }

  if (deletedAt) {
    if (primary?.id !== undefined) {
      await (table as any).delete(primary.id);
      return 'deleted';
    }
    return 'noop';
  }
  if (primary?.id !== undefined) {
    await (table as any).update(primary.id, record);
    return 'updated';
  }
  await (table as any).add(record);
  return 'inserted';
}

async function reconcileDeletedRowsOnFullPull(
  activeDb: ChurchMasterDatabase,
  tableName: SyncTableName,
  serverActiveSyncIds: Set<string>,
  pendingByTable: Map<SyncTableName, Set<string>>
): Promise<void> {
  const pendingIds = pendingByTable.get(tableName) || new Set<string>();
  const localRows = (await activeDb.table(tableName).toArray()) as Array<{ id?: number; syncId?: string }>;
  for (const row of localRows) {
    if (row.id === undefined || !row.syncId) continue;
    if (pendingIds.has(row.syncId)) continue;
    if (!serverActiveSyncIds.has(row.syncId)) {
      await activeDb.table(tableName).delete(row.id);
    }
  }
}

async function executeSingleSyncPass(
  options: RunCloudSyncOptions
): Promise<{ ok: boolean; serverTime?: string; error?: string }> {
  const {
    tenantId,
    token,
    forceFull = false,
    allowedTables,
    currentUserId,
    isAdmin,
    onServerProfileUpdate,
    onNewRemoteNotices,
    onNewRemoteReplies
  } = options;

  void ensureDurableDeviceStorage();
  const activeDb = getTenantDatabase(tenantId);

  // Wait for any Dexie trans.on('complete') outbox writes before draining
  await flushPendingOutboxEnqueues();

  // Backfill pre-existing unsynced local rows once (safe role-scoped check)
  if (allowedTables && allowedTables.length > 0) {
    await backfillUnsyncedLocalRecords(tenantId, allowedTables, {
      currentUserId,
      isAdmin
    });
    await flushPendingOutboxEnqueues();
  }

  let pushedAny = false;
  const deferredPushWarnings: string[] = [];

  // 1. Push local outbox mutations first (ordered parent-first, bisected on bad items so one bad record never jams sync)
  const outboxItems = await activeDb.sync_outbox.orderBy('id').toArray();
  if (outboxItems.length > 0) {
    const standardItems = outboxItems.filter(item => item.table !== 'bible_versions');
    const bibleItems = outboxItems.filter(item => item.table === 'bible_versions');

    const deleteProcessedOutboxItem = async (item: SyncOutboxItem) => {
      if (item.id === undefined) return;
      const latest = await activeDb.sync_outbox.get(item.id);
      if (latest && latest.updatedAt === item.updatedAt) {
        await activeDb.sync_outbox.delete(item.id);
      }
    };

    const recordRetryOrQuarantine = async (item: SyncOutboxItem, reason: string, isPermanent: boolean) => {
      if (item.id === undefined) return;
      const nextRetry = (item.retryCount ?? 0) + 1;
      if (isPermanent || nextRetry >= MAX_OUTBOX_ITEM_RETRIES) {
        await activeDb.sync_meta.put({
          key: 'lastRejectedSyncItem',
          value: JSON.stringify({
            table: item.table,
            syncId: item.syncId,
            reason: reason.slice(0, 200),
            at: new Date().toISOString()
          })
        });
        await deleteProcessedOutboxItem(item);
        deferredPushWarnings.push(`${item.table}: ${reason}`);
      } else {
        await activeDb.sync_outbox.update(item.id, {
          retryCount: nextRetry,
          lastError: reason.slice(0, 200)
        });
        deferredPushWarnings.push(`${item.table}: ${reason}`);
      }
    };

    const pushBatch = async (batch: SyncOutboxItem[]): Promise<void> => {
      if (batch.length === 0) return;

      const pushRes = await fetchWithRetry('/api/sync/push', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          changes: batch.map(item => ({
            table: item.table,
            op: item.op,
            syncId: item.syncId,
            updatedAt: item.updatedAt,
            payload: item.payload
          }))
        })
      });

      const { data: pushJson, rawText } = await parseJsonSafely<{
        applied?: string[];
        rejected?: Array<{ syncId: string; table?: string; reason: string }>;
        error?: string;
      }>(pushRes);

      if (pushRes.status === 401) {
        throw new Error(pushJson?.error || 'Session verification required (401)');
      }

      if (!pushRes.ok) {
        const errText = pushJson?.error || (rawText && rawText.length < 180 ? rawText : '') || `Push sync failed (${pushRes.status})`;

        // Bisect batch so one bad or oversized item never blocks valid offline edits
        if (batch.length > 1) {
          const mid = Math.ceil(batch.length / 2);
          await pushBatch(batch.slice(0, mid));
          await pushBatch(batch.slice(mid));
          return;
        }

        const singleItem = batch[0];
        const isPermanentClientError =
          pushRes.status === 400 ||
          pushRes.status === 403 ||
          pushRes.status === 413 ||
          pushRes.status === 422;

        if (singleItem.table === 'bible_versions' || isPermanentClientError) {
          await recordRetryOrQuarantine(singleItem, errText, isPermanentClientError);
          return;
        }

        // Transient 5xx on single critical item: increment retry counter; after repeated failures let pull still run
        await recordRetryOrQuarantine(singleItem, errText, false);
        throw new Error(errText);
      }

      if ((pushJson?.applied?.length || 0) > 0) {
        pushedAny = true;
      }

      const appliedSet = new Set<string>(pushJson?.applied || []);
      const rejectedMap = new Map<string, string>();
      for (const r of pushJson?.rejected || []) {
        rejectedMap.set(r.syncId, r.reason || 'Rejected by server');
      }

      for (const item of batch) {
        if (appliedSet.has(item.syncId)) {
          await deleteProcessedOutboxItem(item);
        } else if (rejectedMap.has(item.syncId)) {
          await activeDb.sync_meta.put({
            key: 'lastRejectedSyncItem',
            value: JSON.stringify({
              table: item.table,
              syncId: item.syncId,
              reason: rejectedMap.get(item.syncId),
              at: new Date().toISOString()
            })
          });
          await deleteProcessedOutboxItem(item);
        }
      }
    };

    const standardChunks = chunkOutboxItems(standardItems);
    for (const chunk of standardChunks) {
      await pushBatch(chunk);
    }
    for (const bibleItem of bibleItems) {
      try {
        await pushBatch([bibleItem]);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Bible upload delayed';
        if (msg.includes('401')) throw err;
        deferredPushWarnings.push(msg);
      }
    }
  }

  // 2. Pull remote changes from Cloudflare D1 (with retry + safe JSON parsing)
  const lastSyncMeta = await activeDb.sync_meta.get('lastSyncedAt');
  const since = forceFull ? '' : (lastSyncMeta?.value || '');
  const pullUrl = since
    ? `/api/sync/pull?since=${encodeURIComponent(since)}`
    : '/api/sync/pull';

  const pullRes = await fetchWithRetry(pullUrl, {
    method: 'GET',
    credentials: 'include',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });

  const { data: pulled, rawText: pullRawText } = await parseJsonSafely<PullResponse & { error?: string }>(pullRes);

  if (!pullRes.ok || !pulled || !pulled.data) {
    const errMsg = pulled?.error || (pullRawText && pullRawText.length < 180 ? pullRawText : '');
    throw new Error(errMsg ? `${errMsg} (${pullRes.status})` : `Pull sync failed (${pullRes.status})`);
  }

  if (onServerProfileUpdate && pulled.tenant && pulled.user) {
    onServerProfileUpdate(pulled.tenant, pulled.user);
  }

  // Build snapshot of any still-pending local outbox syncIds so we never overwrite unsent offline edits
  const remainingOutbox = await activeDb.sync_outbox.toArray();
  const pendingByTable = new Map<SyncTableName, Set<string>>();
  for (const item of remainingOutbox) {
    let set = pendingByTable.get(item.table);
    if (!set) {
      set = new Set<string>();
      pendingByTable.set(item.table, set);
    }
    set.add(item.syncId);
  }
  const hasPendingLocal = (table: SyncTableName, syncId: string) =>
    Boolean(pendingByTable.get(table)?.has(syncId));

  // Fetch any missing or updated shared workspace Bible translations OVER NETWORK BEFORE acquiring remote-sync lock
  const fetchedRemoteBibles: Array<Record<string, unknown>> = [];
  if (Array.isArray(pulled.availableBibleVersions) && pulled.availableBibleVersions.length > 0) {
    const localVersions = await activeDb.bible_versions.toArray();
    const byAbbr = new Map(localVersions.map(v => [String(v.versionAbbreviation || '').toUpperCase(), v]));
    const bySyncId = new Map(localVersions.filter(v => v.syncId).map(v => [String(v.syncId), v]));

    for (const meta of pulled.availableBibleVersions) {
      const abbr = String(meta.versionAbbreviation || '').toUpperCase();
      if (!abbr || abbr === 'SEED') continue;
      if (hasPendingLocal('bible_versions', meta.syncId)) continue;

      const local = bySyncId.get(meta.syncId) || byAbbr.get(abbr);
      const localIsBackup = Boolean(local?.versionName?.toLowerCase().includes('offline backup'));
      const serverIsFull = !String(meta.versionName || '').toLowerCase().includes('offline backup');
      const localHasBooks = Boolean(local?.booksData && Object.keys(local.booksData).length > 0);
      const needsFetch =
        !local ||
        !localHasBooks ||
        (localIsBackup && serverIsFull) ||
        (Boolean(meta.updatedAt) && (!local.updatedAt || String(meta.updatedAt) > String(local.updatedAt)));

      if (!needsFetch) continue;

      try {
        const verRes = await fetchWithRetry(`/api/bible-versions/${encodeURIComponent(meta.syncId)}`, {
          method: 'GET',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          }
        }, { maxAttempts: 2, baseDelayMs: 500 });
        const { data: verJson } = await parseJsonSafely<{ version?: Record<string, unknown> }>(verRes);
        if (verRes.ok && verJson?.version) {
          fetchedRemoteBibles.push(verJson.version);
        }
      } catch {
        // Non-fatal: individual Bible download retries cleanly on next sync pass
      }
    }
  }

  const newRemoteNotices: ChurchNotice[] = [];
  const newRemoteReplies: NoticeReply[] = [];
  const isFullPull = Boolean(pulled.isFullPull ?? !since);

  // 3. Apply pulled records cleanly inside pure IndexedDB block (zero network fetches while locked)
  setApplyingRemoteSync(true);
  try {
    const activeChurchIds = new Set<string>();
    for (const r of pulled.data.settings_church || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeChurchIds.add(syncId);
      if (hasPendingLocal('settings_church', syncId)) continue;
      await upsertBySyncId(
        activeDb.settings_church,
        syncId,
        {
          syncId,
          name: String(r.name || ''),
          logo: String(r.logo || ''),
          branch: String(r.branch || ''),
          district: String(r.district || ''),
          province: String(r.province || ''),
          phone: String(r.phone || ''),
          address: String(r.address || ''),
          email: String(r.email || ''),
          venue: String(r.venue || ''),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activePersonalIds = new Set<string>();
    for (const r of pulled.data.settings_personal || []) {
      const syncId = String(r.syncId);
      const recordUserId = String(r.userId || '');
      if (options.currentUserId && recordUserId && recordUserId !== options.currentUserId) {
        continue;
      }
      if (!r.deletedAt) activePersonalIds.add(syncId);
      if (hasPendingLocal('settings_personal', syncId)) continue;
      await upsertBySyncId(
        activeDb.settings_personal,
        syncId,
        {
          syncId,
          userId: recordUserId,
          name: String(r.name || ''),
          profileImage: String(r.profileImage || ''),
          phone: String(r.phone || ''),
          email: String(r.email || ''),
          position: String(r.position || ''),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activeMemberIds = new Set<string>();
    for (const r of pulled.data.members || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeMemberIds.add(syncId);
      if (hasPendingLocal('members', syncId)) continue;
      await upsertBySyncId(
        activeDb.members,
        syncId,
        {
          syncId,
          fullName: String(r.fullName || ''),
          position: String(r.position || ''),
          gender: String(r.gender || 'Male'),
          group: String(r.group || 'Adult'),
          phone: String(r.phone || ''),
          email: String(r.email || ''),
          address: String(r.address || ''),
          dob: String(r.dob || ''),
          contributionEligible: Boolean(r.contributionEligible),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activeEventIds = new Set<string>();
    for (const r of pulled.data.events || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeEventIds.add(syncId);
      if (hasPendingLocal('events', syncId)) continue;
      await upsertBySyncId(
        activeDb.events,
        syncId,
        {
          syncId,
          name: String(r.name || ''),
          venue: String(r.venue || ''),
          date: String(r.date || ''),
          endDate: String(r.endDate || ''),
          time: String(r.time || ''),
          expectedContribution: Number(r.expectedContribution || 0),
          reminderSet: Boolean(r.reminderSet),
          rsvps: (r.rsvps as Record<number, 'Attending' | 'Maybe' | 'Declined'>) || {},
          category: String(r.category || 'Service'),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activeTopicIds = new Set<string>();
    for (const r of pulled.data.study_topics || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeTopicIds.add(syncId);
      if (hasPendingLocal('study_topics', syncId)) continue;
      await upsertBySyncId(
        activeDb.study_topics,
        syncId,
        {
          syncId,
          title: String(r.title || ''),
          description: String(r.description || ''),
          category: String(r.category || ''),
          verses: Array.isArray(r.verses) ? (r.verses as string[]) : [],
          createdAt: String(r.createdAt || ''),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activeNoteIds = new Set<string>();
    for (const r of pulled.data.study_notes || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeNoteIds.add(syncId);
      if (hasPendingLocal('study_notes', syncId)) continue;
      await upsertBySyncId(
        activeDb.study_notes,
        syncId,
        {
          syncId,
          title: String(r.title || ''),
          rawContent: String(r.rawContent || ''),
          htmlContent: String(r.htmlContent || ''),
          linkedVerses: Array.isArray(r.linkedVerses) ? (r.linkedVerses as string[]) : [],
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activeInteractionIds = new Set<string>();
    for (const r of pulled.data.bible_interactions || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeInteractionIds.add(syncId);
      if (hasPendingLocal('bible_interactions', syncId)) continue;
      await upsertBySyncId(
        activeDb.bible_interactions,
        syncId,
        {
          syncId,
          version: String(r.version || 'KJV'),
          book: String(r.book || 'Genesis'),
          chapter: Number(r.chapter || 1),
          verse: Number(r.verse || 1),
          type: r.type === 'bookmark' ? 'bookmark' : 'highlight',
          color: String(r.color || ''),
          notes: String(r.notes || ''),
          createdAt: String(r.createdAt || ''),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    const activeTransactionIds = new Set<string>();
    for (const r of pulled.data.transactions || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeTransactionIds.add(syncId);
      if (hasPendingLocal('transactions', syncId)) continue;

      const memberSyncId = typeof r.memberSyncId === 'string' && r.memberSyncId ? r.memberSyncId : null;
      const eventSyncId = typeof r.eventSyncId === 'string' && r.eventSyncId ? r.eventSyncId : null;

      let resolvedMemberId: number | null = null;
      if (memberSyncId === 'COLLECTIVE') {
        resolvedMemberId = -1;
      } else if (memberSyncId) {
        const m = await activeDb.members.where('syncId').equals(memberSyncId).first();
        resolvedMemberId = m?.id ?? null;
      }

      let resolvedEventId: number | null = null;
      if (eventSyncId) {
        const ev = await activeDb.events.where('syncId').equals(eventSyncId).first();
        resolvedEventId = ev?.id ?? null;
      }

      const familyMemberSyncIds = Array.isArray(r.familyMemberSyncIds)
        ? (r.familyMemberSyncIds as unknown[]).map(x => String(x || '').trim()).filter(Boolean)
        : [];
      const resolvedFamilyMemberIds: number[] = [];
      for (const famSyncId of familyMemberSyncIds) {
        const fm = await activeDb.members.where('syncId').equals(famSyncId).first();
        if (fm?.id !== undefined && !resolvedFamilyMemberIds.includes(fm.id)) {
          resolvedFamilyMemberIds.push(fm.id);
        }
      }
      const familyLabel = String(r.familyLabel || '');
      const isFamilyContribution = familyMemberSyncIds.length > 1 || resolvedFamilyMemberIds.length > 1;

      await upsertBySyncId(
        activeDb.transactions,
        syncId,
        {
          syncId,
          type: r.type === 'expense' ? 'expense' : 'income',
          category: String(r.category || ''),
          amount: Number(r.amount || 0),
          eventId: resolvedEventId,
          memberId: resolvedMemberId,
          eventSyncId,
          memberSyncId,
          isFamilyContribution,
          familyLabel,
          familyMemberIds: resolvedFamilyMemberIds,
          familyMemberSyncIds,
          date: String(r.date || ''),
          notes: String(r.notes || ''),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    // Repair any local transactions whose parent member, family members, or event arrived after the transaction
    const allLocalTx = await activeDb.transactions.toArray();
    for (const tx of allLocalTx) {
      if (tx.id === undefined) continue;
      let patch: Partial<{
        memberId: number | null;
        eventId: number | null;
        familyMemberIds: number[];
        isFamilyContribution: boolean;
      }> | null = null;
      if (tx.memberSyncId && tx.memberSyncId !== 'COLLECTIVE' && tx.memberId == null) {
        const m = await activeDb.members.where('syncId').equals(tx.memberSyncId).first();
        if (m?.id !== undefined) patch = { ...(patch || {}), memberId: m.id };
      }
      if (tx.eventSyncId && tx.eventId == null) {
        const ev = await activeDb.events.where('syncId').equals(tx.eventSyncId).first();
        if (ev?.id !== undefined) patch = { ...(patch || {}), eventId: ev.id };
      }
      if (Array.isArray(tx.familyMemberSyncIds) && tx.familyMemberSyncIds.length > 0) {
        const resolvedIds: number[] = [];
        for (const famSyncId of tx.familyMemberSyncIds) {
          const fm = await activeDb.members.where('syncId').equals(famSyncId).first();
          if (fm?.id !== undefined && !resolvedIds.includes(fm.id)) {
            resolvedIds.push(fm.id);
          }
        }
        const currentIds = Array.isArray(tx.familyMemberIds) ? tx.familyMemberIds : [];
        if (resolvedIds.length !== currentIds.length || resolvedIds.some((id, idx) => currentIds[idx] !== id)) {
          patch = {
            ...(patch || {}),
            familyMemberIds: resolvedIds,
            isFamilyContribution: tx.familyMemberSyncIds.length > 1 || resolvedIds.length > 1
          };
        }
      }
      if (patch) {
        await activeDb.transactions.update(tx.id, patch);
      }
    }

    const activeProgressIds = new Set<string>();
    for (const r of pulled.data.reading_progress || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeProgressIds.add(syncId);
      if (hasPendingLocal('reading_progress', syncId)) continue;

      const topicSyncId = typeof r.topicSyncId === 'string' ? r.topicSyncId : '';
      let resolvedTopicId = 0;
      if (topicSyncId) {
        const topic = await activeDb.study_topics.where('syncId').equals(topicSyncId).first();
        resolvedTopicId = topic?.id ?? 0;
      }

      await upsertBySyncId(
        activeDb.reading_progress,
        syncId,
        {
          syncId,
          groupName: String(r.groupName || ''),
          topicId: resolvedTopicId,
          topicSyncId,
          completedVerses: Array.isArray(r.completedVerses) ? (r.completedVerses as string[]) : [],
          progressPercent: Number(r.progressPercent || 0),
          lastUpdated: String(r.lastUpdated || ''),
          updatedAt: String(r.updatedAt || '')
        },
        (r.deletedAt as string | null) || null
      );
    }

    // Apply deleted Bible version tombstones from pull
    for (const r of pulled.data.bible_versions || []) {
      const abbr = String(r.versionAbbreviation || '');
      if (abbr === 'SEED') continue;
      const recordSyncId = String(r.syncId);
      if (hasPendingLocal('bible_versions', recordSyncId)) continue;
      if (r.deletedAt) {
        await upsertBySyncId(activeDb.bible_versions, recordSyncId, {}, String(r.deletedAt));
      }
    }

    // Apply fetched full Bible versions cleanly
    for (const v of fetchedRemoteBibles) {
      const fetchedAbbr = String(v.versionAbbreviation || '');
      const fetchedSyncId = String(v.syncId || '');
      if (!fetchedAbbr || !fetchedSyncId || fetchedAbbr === 'SEED') continue;
      if (hasPendingLocal('bible_versions', fetchedSyncId)) continue;

      const existingByAbbr = await activeDb.bible_versions.where('versionAbbreviation').equals(fetchedAbbr).toArray();
      for (const row of existingByAbbr) {
        if (row.syncId !== fetchedSyncId && row.id !== undefined) {
          await activeDb.bible_versions.delete(row.id);
        }
      }
      await upsertBySyncId(
        activeDb.bible_versions,
        fetchedSyncId,
        {
          syncId: fetchedSyncId,
          versionId: String(v.versionId || fetchedAbbr),
          versionAbbreviation: fetchedAbbr,
          versionName: String(v.versionName || ''),
          language: String(v.language || 'English'),
          booksData: (v.booksData as Record<string, Record<string, string[]>>) || {},
          updatedAt: String(v.updatedAt || '')
        },
        null
      );
    }

    const activeNoticeIds = new Set<string>();
    for (const r of pulled.data.church_notices || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeNoticeIds.add(syncId);
      if (hasPendingLocal('church_notices', syncId)) continue;
      const noticeRecord: Omit<ChurchNotice, 'id'> = {
        syncId,
        heading: String(r.heading || ''),
        body: String(r.body || ''),
        bannerImage: String(r.bannerImage || ''),
        attachments: Array.isArray(r.attachments) ? (r.attachments as NoticeAttachment[]) : [],
        taggedUsers: Array.isArray(r.taggedUsers) ? (r.taggedUsers as NoticeTaggedUser[]) : [],
        likes: Array.isArray(r.likes) ? (r.likes as string[]) : [],
        authorUserId: String(r.authorUserId || ''),
        authorName: String(r.authorName || 'Church Member'),
        authorRole: (r.authorRole as ChurchNotice['authorRole']) || 'standard',
        authorAvatar: String(r.authorAvatar || ''),
        createdAt: String(r.createdAt || r.updatedAt || ''),
        editedAt: r.editedAt ? String(r.editedAt) : null,
        editedByUserId: r.editedByUserId ? String(r.editedByUserId) : null,
        editedByName: r.editedByName ? String(r.editedByName) : null,
        editedByRole: (r.editedByRole as ChurchNotice['editedByRole']) || null,
        isAdminEdited: Boolean(r.isAdminEdited),
        updatedAt: String(r.updatedAt || '')
      };
      const outcome = await upsertBySyncId(
        activeDb.church_notices,
        syncId,
        noticeRecord as unknown as Record<string, unknown>,
        (r.deletedAt as string | null) || null
      );
      if (outcome === 'inserted' && !r.deletedAt) {
        newRemoteNotices.push(noticeRecord);
      }
    }

    const activeReplyIds = new Set<string>();
    for (const r of pulled.data.notice_replies || []) {
      const syncId = String(r.syncId);
      if (!r.deletedAt) activeReplyIds.add(syncId);
      if (hasPendingLocal('notice_replies', syncId)) continue;
      const replyRecord: Omit<NoticeReply, 'id'> = {
        syncId,
        noticeSyncId: String(r.noticeSyncId || ''),
        body: String(r.body || ''),
        taggedUsers: Array.isArray(r.taggedUsers) ? (r.taggedUsers as NoticeTaggedUser[]) : [],
        authorUserId: String(r.authorUserId || ''),
        authorName: String(r.authorName || 'Church Member'),
        authorRole: (r.authorRole as NoticeReply['authorRole']) || 'standard',
        authorAvatar: String(r.authorAvatar || ''),
        createdAt: String(r.createdAt || r.updatedAt || ''),
        updatedAt: String(r.updatedAt || '')
      };
      const outcome = await upsertBySyncId(
        activeDb.notice_replies,
        syncId,
        replyRecord as unknown as Record<string, unknown>,
        (r.deletedAt as string | null) || null
      );
      if (outcome === 'inserted' && !r.deletedAt) {
        newRemoteReplies.push(replyRecord);
      }
    }

    if (isFullPull) {
      await reconcileDeletedRowsOnFullPull(activeDb, 'settings_church', activeChurchIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'settings_personal', activePersonalIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'members', activeMemberIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'events', activeEventIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'transactions', activeTransactionIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'study_topics', activeTopicIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'study_notes', activeNoteIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'bible_interactions', activeInteractionIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'reading_progress', activeProgressIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'church_notices', activeNoticeIds, pendingByTable);
      await reconcileDeletedRowsOnFullPull(activeDb, 'notice_replies', activeReplyIds, pendingByTable);

      if (Array.isArray(pulled.availableBibleVersions)) {
        const activeBibleIds = new Set(pulled.availableBibleVersions.map(v => String(v.syncId)));
        await reconcileDeletedRowsOnFullPull(activeDb, 'bible_versions', activeBibleIds, pendingByTable);
      }
    }
  } finally {
    setApplyingRemoteSync(false);
  }

  if (pulled.serverTime) {
    await activeDb.sync_meta.put({ key: 'lastSyncedAt', value: pulled.serverTime });
  }

  if (pushedAny) {
    broadcastWorkspaceSyncEvent(tenantId, 'pushed');
  }

  if (onNewRemoteNotices && newRemoteNotices.length > 0) {
    onNewRemoteNotices(newRemoteNotices, isFullPull);
  }
  if (onNewRemoteReplies && newRemoteReplies.length > 0) {
    onNewRemoteReplies(newRemoteReplies, isFullPull);
  }

  if (deferredPushWarnings.length > 0 && (await activeDb.sync_outbox.count()) > 0) {
    return {
      ok: true,
      serverTime: pulled.serverTime,
      error: deferredPushWarnings[0]
    };
  }

  return { ok: true, serverTime: pulled.serverTime };
}

export async function runCloudSync(
  options: RunCloudSyncOptions
): Promise<{ ok: boolean; serverTime?: string; pendingCount: number; error?: string }> {
  const activeDb = getTenantDatabase(options.tenantId);

  if (!navigator.onLine) {
    const pendingCount = await activeDb.sync_outbox.count();
    return { ok: false, pendingCount, error: 'Offline' };
  }

  if (activeSyncPromise) {
    // Queue one follow-up pass so mutations occurring mid-sync are never dropped
    queuedOptions = {
      ...options,
      forceFull: Boolean(options.forceFull || queuedOptions?.forceFull)
    };
    const result = await activeSyncPromise;
    const pendingCount = await activeDb.sync_outbox.count();
    return { ...result, pendingCount };
  }

  activeSyncPromise = (async () => {
    let nextOpts: RunCloudSyncOptions | null = options;
    let lastResult: { ok: boolean; serverTime?: string; error?: string } = { ok: true };

    try {
      let guard = 0;
      while (nextOpts && guard < 4) {
        guard++;
        const current = nextOpts;
        queuedOptions = null;
        lastResult = await executeSingleSyncPass(current);
        nextOpts = lastResult.ok ? queuedOptions : null;
      }
      return lastResult;
    } catch (err: any) {
      queuedOptions = null;
      return { ok: false, error: err?.message || 'Sync error' };
    } finally {
      activeSyncPromise = null;
    }
  })();

  const result = await activeSyncPromise;
  const pendingCount = await activeDb.sync_outbox.count();
  return { ...result, pendingCount };
}
