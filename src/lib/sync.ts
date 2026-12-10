import {
  getTenantDatabase,
  setApplyingRemoteSync,
  type ChurchMasterDatabase
} from '@/db';

export interface SyncStatusState {
  status: 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
  lastSyncedAt: string | null;
  pendingCount: number;
  errorMessage: string | null;
}

interface PullResponse {
  serverTime: string;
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
  };
}

let activeSyncPromise: Promise<{ ok: boolean; error?: string }> | null = null;

async function upsertBySyncId(
  table: ChurchMasterDatabase['members'] | ChurchMasterDatabase['events'] | ChurchMasterDatabase['transactions'] | ChurchMasterDatabase['settings_church'] | ChurchMasterDatabase['settings_personal'] | ChurchMasterDatabase['bible_interactions'] | ChurchMasterDatabase['study_notes'] | ChurchMasterDatabase['study_topics'] | ChurchMasterDatabase['reading_progress'] | ChurchMasterDatabase['bible_versions'],
  syncId: string,
  record: Record<string, unknown>,
  deletedAt: string | null
) {
  const existing = await (table as any).where('syncId').equals(syncId).first();
  if (deletedAt) {
    if (existing?.id !== undefined) {
      await (table as any).delete(existing.id);
    }
    return;
  }
  if (existing?.id !== undefined) {
    await (table as any).update(existing.id, record);
  } else {
    await (table as any).add(record);
  }
}

export async function runCloudSync(options: {
  tenantId: string;
  token: string;
  onServerProfileUpdate?: (tenant: PullResponse['tenant'], user: PullResponse['user']) => void;
}): Promise<{ ok: boolean; serverTime?: string; pendingCount: number; error?: string }> {
  const { tenantId, token, onServerProfileUpdate } = options;
  const activeDb = getTenantDatabase(tenantId);

  if (!navigator.onLine) {
    const pendingCount = await activeDb.sync_outbox.count();
    return { ok: false, pendingCount, error: 'Offline' };
  }

  if (activeSyncPromise) {
    const result = await activeSyncPromise;
    const pendingCount = await activeDb.sync_outbox.count();
    return { ...result, pendingCount };
  }

  activeSyncPromise = (async () => {
    try {
      // 1. Push local outbox mutations first (isolate large bible_versions payloads into individual requests)
      const outboxItems = await activeDb.sync_outbox.orderBy('id').toArray();
      if (outboxItems.length > 0) {
        const standardItems = outboxItems.filter(item => item.table !== 'bible_versions');
        const bibleItems = outboxItems.filter(item => item.table === 'bible_versions');

        const pushBatch = async (batch: typeof outboxItems) => {
          if (batch.length === 0) return;
          const pushRes = await fetch('/api/sync/push', {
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

          if (!pushRes.ok) {
            const rawErr = await pushRes.text().catch(() => '');
            let errMessage = '';
            try {
              errMessage = (JSON.parse(rawErr) as { error?: string })?.error || '';
            } catch {
              errMessage = '';
            }
            throw new Error(errMessage ? `${errMessage} (${pushRes.status})` : `Push sync failed (${pushRes.status})`);
          }

          const pushJson = (await pushRes.json()) as {
            applied?: string[];
            rejected?: Array<{ syncId: string; reason: string }>;
          };

          const processedSyncIds = new Set<string>([
            ...(pushJson.applied || []),
            ...(pushJson.rejected || []).map(r => r.syncId)
          ]);

          const idsToRemove = batch
            .filter(item => processedSyncIds.has(item.syncId) && item.id !== undefined)
            .map(item => item.id as number);

          if (idsToRemove.length > 0) {
            await activeDb.sync_outbox.bulkDelete(idsToRemove);
          }
        };

        await pushBatch(standardItems);
        for (const bibleItem of bibleItems) {
          await pushBatch([bibleItem]);
        }
      }

      // 2. Pull remote changes from Cloudflare D1
      const lastSyncMeta = await activeDb.sync_meta.get('lastSyncedAt');
      const since = lastSyncMeta?.value || '';
      const pullUrl = since
        ? `/api/sync/pull?since=${encodeURIComponent(since)}`
        : '/api/sync/pull';

      const pullRes = await fetch(pullUrl, {
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });

      if (!pullRes.ok) {
        const rawErr = await pullRes.text().catch(() => '');
        let errMessage = '';
        try {
          errMessage = (JSON.parse(rawErr) as { error?: string })?.error || '';
        } catch {
          errMessage = '';
        }
        throw new Error(errMessage ? `${errMessage} (${pullRes.status})` : `Pull sync failed (${pullRes.status})`);
      }

      const pulled = (await pullRes.json()) as PullResponse;

      if (onServerProfileUpdate && pulled.tenant && pulled.user) {
        onServerProfileUpdate(pulled.tenant, pulled.user);
      }

      // 3. Apply pulled records cleanly without re-triggering outbox hooks
      setApplyingRemoteSync(true);
      try {
        for (const r of pulled.data.settings_church || []) {
          await upsertBySyncId(
            activeDb.settings_church,
            String(r.syncId),
            {
              syncId: String(r.syncId),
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

        for (const r of pulled.data.settings_personal || []) {
          await upsertBySyncId(
            activeDb.settings_personal,
            String(r.syncId),
            {
              syncId: String(r.syncId),
              userId: String(r.userId || ''),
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

        for (const r of pulled.data.members || []) {
          await upsertBySyncId(
            activeDb.members,
            String(r.syncId),
            {
              syncId: String(r.syncId),
              fullName: String(r.fullName || ''),
              position: String(r.position || ''),
              gender: String(r.gender || 'Male'),
              group: String(r.group || 'Adult'),
              phone: String(r.phone || ''),
              email: String(r.email || ''),
              address: String(r.address || ''),
              dob: String(r.dob || ''),
              updatedAt: String(r.updatedAt || '')
            },
            (r.deletedAt as string | null) || null
          );
        }

        for (const r of pulled.data.events || []) {
          await upsertBySyncId(
            activeDb.events,
            String(r.syncId),
            {
              syncId: String(r.syncId),
              name: String(r.name || ''),
              venue: String(r.venue || ''),
              date: String(r.date || ''),
              endDate: String(r.endDate || ''),
              time: String(r.time || ''),
              expectedContribution: Number(r.expectedContribution || 0),
              reminderSet: Boolean(r.reminderSet),
              rsvps: (r.rsvps as Record<number, 'Attending' | 'Maybe' | 'Declined'>) || {},
              category: (r.category as any) || 'Service',
              updatedAt: String(r.updatedAt || '')
            },
            (r.deletedAt as string | null) || null
          );
        }

        for (const r of pulled.data.study_topics || []) {
          await upsertBySyncId(
            activeDb.study_topics,
            String(r.syncId),
            {
              syncId: String(r.syncId),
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

        for (const r of pulled.data.study_notes || []) {
          await upsertBySyncId(
            activeDb.study_notes,
            String(r.syncId),
            {
              syncId: String(r.syncId),
              title: String(r.title || ''),
              rawContent: String(r.rawContent || ''),
              htmlContent: String(r.htmlContent || ''),
              linkedVerses: Array.isArray(r.linkedVerses) ? (r.linkedVerses as string[]) : [],
              updatedAt: String(r.updatedAt || '')
            },
            (r.deletedAt as string | null) || null
          );
        }

        for (const r of pulled.data.bible_interactions || []) {
          await upsertBySyncId(
            activeDb.bible_interactions,
            String(r.syncId),
            {
              syncId: String(r.syncId),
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

        // Resolve parent local IDs for transactions & reading_progress
        for (const r of pulled.data.transactions || []) {
          let resolvedMemberId: number | null = null;
          if (r.memberSyncId === 'COLLECTIVE') {
            resolvedMemberId = -1;
          } else if (typeof r.memberSyncId === 'string' && r.memberSyncId) {
            const m = await activeDb.members.where('syncId').equals(r.memberSyncId).first();
            resolvedMemberId = m?.id ?? null;
          }

          let resolvedEventId: number | null = null;
          if (typeof r.eventSyncId === 'string' && r.eventSyncId) {
            const ev = await activeDb.events.where('syncId').equals(r.eventSyncId).first();
            resolvedEventId = ev?.id ?? null;
          }

          await upsertBySyncId(
            activeDb.transactions,
            String(r.syncId),
            {
              syncId: String(r.syncId),
              type: r.type === 'expense' ? 'expense' : 'income',
              category: String(r.category || ''),
              amount: Number(r.amount || 0),
              eventId: resolvedEventId,
              memberId: resolvedMemberId,
              date: String(r.date || ''),
              notes: String(r.notes || ''),
              updatedAt: String(r.updatedAt || '')
            },
            (r.deletedAt as string | null) || null
          );
        }

        for (const r of pulled.data.reading_progress || []) {
          let resolvedTopicId = 0;
          if (typeof r.topicSyncId === 'string' && r.topicSyncId) {
            const topic = await activeDb.study_topics.where('syncId').equals(r.topicSyncId).first();
            resolvedTopicId = topic?.id ?? 0;
          }

          await upsertBySyncId(
            activeDb.reading_progress,
            String(r.syncId),
            {
              syncId: String(r.syncId),
              groupName: String(r.groupName || ''),
              topicId: resolvedTopicId,
              completedVerses: Array.isArray(r.completedVerses) ? (r.completedVerses as string[]) : [],
              progressPercent: Number(r.progressPercent || 0),
              lastUpdated: String(r.lastUpdated || ''),
              updatedAt: String(r.updatedAt || '')
            },
            (r.deletedAt as string | null) || null
          );
        }

        for (const r of pulled.data.bible_versions || []) {
          const abbr = String(r.versionAbbreviation || '');
          if (abbr === 'SEED') continue;
          const existingByAbbr = await activeDb.bible_versions.where('versionAbbreviation').equals(abbr).first();
          const recordSyncId = String(r.syncId);
          if (existingByAbbr && existingByAbbr.syncId !== recordSyncId && existingByAbbr.id !== undefined) {
            await activeDb.bible_versions.delete(existingByAbbr.id);
          }
          await upsertBySyncId(
            activeDb.bible_versions,
            recordSyncId,
            {
              syncId: recordSyncId,
              versionId: String(r.versionId || abbr),
              versionAbbreviation: abbr,
              versionName: String(r.versionName || ''),
              language: String(r.language || 'English'),
              booksData: (r.booksData as Record<string, Record<string, string[]>>) || {},
              updatedAt: String(r.updatedAt || '')
            },
            (r.deletedAt as string | null) || null
          );
        }
      } finally {
        setApplyingRemoteSync(false);
      }

      if (pulled.serverTime) {
        await activeDb.sync_meta.put({ key: 'lastSyncedAt', value: pulled.serverTime });
      }

      return { ok: true, serverTime: pulled.serverTime };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Sync error' };
    } finally {
      activeSyncPromise = null;
    }
  })();

  const result = await activeSyncPromise;
  const pendingCount = await activeDb.sync_outbox.count();
  return { ...result, pendingCount };
}
