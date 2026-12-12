import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import {
  AtSign,
  Bell,
  BookOpen,
  Check,
  Copy,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Gift,
  Heart,
  Image as ImageIcon,
  Maximize2,
  Megaphone,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  db,
  setApplyingRemoteSync,
  type ChurchNotice,
  type NoticeAttachment,
  type NoticeReply,
  type NoticeTaggedUser
} from '@/db';
import { useAuth, type UserRole } from '@/lib/auth';
import { fetchWithRetry, parseJsonSafely } from '@/lib/api';
import {
  compressImageFile,
  downloadNoticeAttachment,
  formatFileSize,
  isSafeImageDataUrl,
  MAX_NOTICE_ATTACHMENTS,
  NOTICE_ATTACHMENT_ACCEPT,
  prepareNoticeAttachment
} from '@/lib/media';
import { dispatchPushNotification, requestPushPermission } from '@/lib/notifications';
import { broadcastWorkspaceSyncEvent } from '@/lib/sync';
import { useDailyBibleVerse } from '@/lib/verseOfTheDay';
import { VerseShareModal } from '@/components/VerseShareModal';

interface DirectoryPerson {
  key: string;
  userId: string;
  username: string;
  fullName: string;
  roleLabel: string;
  isAccount: boolean;
}

type FilterMode = 'all' | 'tagged' | 'files' | 'admin_edited';

function formatRoleLabel(role: UserRole | string): string {
  switch (role) {
    case 'admin':
      return 'Church Admin';
    case 'secretary':
      return 'Secretary';
    case 'finance_secretary':
      return 'Finance Secretary';
    case 'accountant':
      return 'Treasurer';
    case 'welfare_officer':
      return 'Welfare Officer';
    default:
      return 'Member';
  }
}

function formatNoticeDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatBannerEyebrow(iso?: string | null): string {
  if (!iso) return 'CHURCH NOTICE';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'CHURCH NOTICE';
  return d
    .toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })
    .toUpperCase();
}

/**
 * Safely renders plain text notice/reply bodies preserving line breaks and
 * highlighting @username mentions without injecting raw HTML.
 */
function renderTextWithMentions(text: string): React.ReactNode {
  const parts = text.split(/(@[a-zA-Z0-9._-]{2,32})/g);
  return parts.map((part, idx) => {
    if (/^@[a-zA-Z0-9._-]{2,32}$/.test(part)) {
      return (
        <span key={idx} className="text-gold-400 font-semibold">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

async function upsertLocalNoticeSilent(notice: ChurchNotice) {
  setApplyingRemoteSync(true);
  try {
    const existing = await db.church_notices.where('syncId').equals(notice.syncId).first();
    const record: Omit<ChurchNotice, 'id'> = {
      syncId: notice.syncId,
      heading: notice.heading,
      body: notice.body,
      bannerImage: notice.bannerImage || '',
      attachments: Array.isArray(notice.attachments) ? notice.attachments : [],
      taggedUsers: Array.isArray(notice.taggedUsers) ? notice.taggedUsers : [],
      likes: Array.isArray(notice.likes) ? notice.likes : [],
      authorUserId: notice.authorUserId,
      authorName: notice.authorName,
      authorRole: notice.authorRole,
      authorAvatar: notice.authorAvatar || '',
      createdAt: notice.createdAt,
      editedAt: notice.editedAt ?? null,
      editedByUserId: notice.editedByUserId ?? null,
      editedByName: notice.editedByName ?? null,
      editedByRole: notice.editedByRole ?? null,
      isAdminEdited: Boolean(notice.isAdminEdited),
      updatedAt: notice.updatedAt
    };
    if (existing?.id !== undefined) {
      await db.church_notices.update(existing.id, record);
    } else {
      await db.church_notices.add(record);
    }
  } finally {
    setApplyingRemoteSync(false);
  }
}

async function deleteLocalNoticeSilent(syncId: string) {
  setApplyingRemoteSync(true);
  try {
    const existing = await db.church_notices.where('syncId').equals(syncId).first();
    if (existing?.id !== undefined) {
      await db.church_notices.delete(existing.id);
    }
    const replies = await db.notice_replies.where('noticeSyncId').equals(syncId).toArray();
    for (const r of replies) {
      if (r.id !== undefined) await db.notice_replies.delete(r.id);
    }
  } finally {
    setApplyingRemoteSync(false);
  }
}

async function upsertLocalReplySilent(reply: NoticeReply) {
  setApplyingRemoteSync(true);
  try {
    const existing = await db.notice_replies.where('syncId').equals(reply.syncId).first();
    const record: Omit<NoticeReply, 'id'> = {
      syncId: reply.syncId,
      noticeSyncId: reply.noticeSyncId,
      body: reply.body,
      taggedUsers: Array.isArray(reply.taggedUsers) ? reply.taggedUsers : [],
      authorUserId: reply.authorUserId,
      authorName: reply.authorName,
      authorRole: reply.authorRole,
      authorAvatar: reply.authorAvatar || '',
      createdAt: reply.createdAt,
      updatedAt: reply.updatedAt
    };
    if (existing?.id !== undefined) {
      await db.notice_replies.update(existing.id, record);
    } else {
      await db.notice_replies.add(record);
    }
  } finally {
    setApplyingRemoteSync(false);
  }
}

async function deleteLocalReplySilent(syncId: string) {
  setApplyingRemoteSync(true);
  try {
    const existing = await db.notice_replies.where('syncId').equals(syncId).first();
    if (existing?.id !== undefined) {
      await db.notice_replies.delete(existing.id);
    }
  } finally {
    setApplyingRemoteSync(false);
  }
}

function getAttachmentIcon(mimeType: string) {
  if (mimeType.includes('sheet') || mimeType.includes('excel') || mimeType === 'text/csv') {
    return <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />;
  }
  return <FileText className="w-4 h-4 text-gold-400 shrink-0" />;
}

function isMemberBirthdayToday(dob?: string, today: Date = new Date()): boolean {
  const raw = String(dob || '').trim();
  if (!raw) return false;
  const targetMonth = today.getMonth() + 1;
  const targetDay = today.getDate();

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = raw.match(/^\d{4}[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return parseInt(isoMatch[1], 10) === targetMonth && parseInt(isoMatch[2], 10) === targetDay;
  }
  // DD/MM/YYYY or MM/DD/YYYY or MM-DD
  const slashOrDash = raw.match(/^(\d{1,2})[-/](\d{1,2})(?:[-/]\d{2,4})?$/);
  if (slashOrDash) {
    const a = parseInt(slashOrDash[1], 10);
    const b = parseInt(slashOrDash[2], 10);
    return (a === targetMonth && b === targetDay) || (b === targetMonth && a === targetDay);
  }
  return false;
}

export function NoticeBoard() {
  const { user, tenant, permissions, isLocalSandbox, syncState, syncNow, getAuthToken, markServerReauthNeeded } = useAuth();
  const navigate = useNavigate();

  const rawNotices = useLiveQuery(
    () => db.church_notices.orderBy('createdAt').reverse().toArray(),
    [tenant?.id]
  );
  const rawReplies = useLiveQuery(
    () => db.notice_replies.orderBy('createdAt').toArray(),
    [tenant?.id]
  );
  const membersList = useLiveQuery(() => db.members.toArray(), [tenant?.id]) || [];

  const notices = rawNotices || [];
  const replies = rawReplies || [];

  // Today's Birthday Members for the floating Birthday Carousel strip
  const todayBirthdays = useMemo(() => {
    const now = new Date();
    return membersList.filter(m => isMemberBirthdayToday(m.dob, now));
  }, [membersList]);
  const [birthdayBannerDismissed, setBirthdayBannerDismissed] = useState(false);

  // Unified Daily Verse of the Day (shared with Dashboard, picked once per day across English, Shona & Ndebele)
  const dailyVerse = useDailyBibleVerse(tenant?.id);
  const [votdMinimized, setVotdMinimized] = useState(false);
  const [votdCopied, setVotdCopied] = useState(false);
  const [votdShareOpen, setVotdShareOpen] = useState(false);

  const repliesByNotice = useMemo(() => {
    const map = new Map<string, NoticeReply[]>();
    for (const r of replies) {
      const list = map.get(r.noticeSyncId);
      if (list) list.push(r);
      else map.set(r.noticeSyncId, [r]);
    }
    return map;
  }, [replies]);

  // Workspace user directory for @tagging (persisted lightly in localStorage for offline support)
  const [accountUsers, setAccountUsers] = useState<Array<{ id: string; username: string; fullName: string; role: UserRole }>>(() => {
    if (!tenant?.id || tenant.id === 'LOCAL-SANDBOX') return [];
    try {
      const cached = localStorage.getItem(`cm_directory_${tenant.id}`);
      const parsed = cached ? JSON.parse(cached) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    if (!tenant?.id || tenant.id === 'LOCAL-SANDBOX' || !navigator.onLine) return;
    let cancelled = false;
    const token = getAuthToken();
    fetchWithRetry('/api/users', {
      method: 'GET',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, { maxAttempts: 2, baseDelayMs: 400 })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const { data } = await parseJsonSafely<{ users?: Array<{ id: string; username: string; fullName: string; role: UserRole; isActive?: boolean }> }>(res);
        if (cancelled || !Array.isArray(data?.users)) return;
        const compact = data.users
          .filter(u => u.isActive !== false)
          .map(u => ({ id: u.id, username: u.username, fullName: u.fullName, role: u.role }));
        setAccountUsers(compact);
        try {
          localStorage.setItem(`cm_directory_${tenant.id}`, JSON.stringify(compact));
        } catch {
          // safe ignore
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tenant?.id, getAuthToken]);

  const directory = useMemo<DirectoryPerson[]>(() => {
    const out: DirectoryPerson[] = [];
    const seenNames = new Set<string>();
    for (const acc of accountUsers) {
      const key = `acc:${acc.id}`;
      seenNames.add(acc.fullName.trim().toLowerCase());
      out.push({
        key,
        userId: acc.id,
        username: acc.username,
        fullName: acc.fullName,
        roleLabel: formatRoleLabel(acc.role),
        isAccount: true
      });
    }
    for (const m of membersList) {
      const cleanName = (m.fullName || '').trim();
      if (!cleanName || seenNames.has(cleanName.toLowerCase())) continue;
      seenNames.add(cleanName.toLowerCase());
      const handle = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 28);
      if (!handle) continue;
      out.push({
        key: `mem:${m.syncId || m.id || handle}`,
        userId: '',
        username: handle,
        fullName: cleanName,
        roleLabel: m.position || m.group || 'Member',
        isAccount: false
      });
    }
    return out;
  }, [accountUsers, membersList]);

  // Filter & feedback state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [sharedNoticeId, setSharedNoticeId] = useState<string | null>(null);
  const [expandedReplies, setExpandedReplies] = useState<Record<string, boolean>>({});
  const [confirmDeleteNoticeId, setConfirmDeleteNoticeId] = useState<string | null>(null);
  const [confirmDeleteReplyId, setConfirmDeleteReplyId] = useState<string | null>(null);
  const [likingIds, setLikingIds] = useState<Record<string, boolean>>({});
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string; subtitle?: string; attachment?: NoticeAttachment } | null>(null);
  const [pushPermission, setPushPermission] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  // Per-notice reply input state
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyTags, setReplyTags] = useState<Record<string, NoticeTaggedUser[]>>({});
  const [replyTagPickerFor, setReplyTagPickerFor] = useState<string | null>(null);
  const [replyTagQuery, setReplyTagQuery] = useState('');
  const [replySubmittingFor, setReplySubmittingFor] = useState<string | null>(null);

  // Notice composer / edit modal state
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<ChurchNotice | null>(null);
  const [bannerImage, setBannerImage] = useState('');
  const [bannerMeta, setBannerMeta] = useState<string | null>(null);
  const [heading, setHeading] = useState('');
  const [body, setBody] = useState('');
  const [attachments, setAttachments] = useState<NoticeAttachment[]>([]);
  const [taggedUsers, setTaggedUsers] = useState<NoticeTaggedUser[]>([]);
  const [tagSearch, setTagSearch] = useState('');
  const [showTagDropdown, setShowTagDropdown] = useState(false);
  const [isProcessingMedia, setIsProcessingMedia] = useState(false);
  const [isSubmittingNotice, setIsSubmittingNotice] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  const bannerInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFeedback = useCallback((type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  // Close lightbox or composer modal on Escape
  useEffect(() => {
    if (!lightboxImage && !composerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (lightboxImage) setLightboxImage(null);
      else if (composerOpen && !isSubmittingNotice) setComposerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage, composerOpen, isSubmittingNotice]);

  // Perform a background pull on entering Notice Board to ensure latest cross-device notices are present
  useEffect(() => {
    if (!isLocalSandbox && navigator.onLine) {
      void syncNow();
    }
  }, [tenant?.id, isLocalSandbox]);

  const isUserTagged = useCallback(
    (tags: NoticeTaggedUser[] | undefined) => {
      if (!user || !Array.isArray(tags) || tags.length === 0) return false;
      const myUsername = user.username.toLowerCase();
      return tags.some(t => (t.userId && t.userId === user.id) || (t.username && t.username.toLowerCase() === myUsername));
    },
    [user]
  );

  const stats = useMemo(() => {
    let tagged = 0;
    let withFiles = 0;
    let adminEdited = 0;
    for (const n of notices) {
      if (isUserTagged(n.taggedUsers)) tagged++;
      if ((n.attachments?.length || 0) > 0) withFiles++;
      if (n.isAdminEdited) adminEdited++;
    }
    return { total: notices.length, tagged, withFiles, adminEdited };
  }, [notices, isUserTagged]);

  const filteredNotices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notices.filter(n => {
      if (filterMode === 'tagged' && !isUserTagged(n.taggedUsers)) return false;
      if (filterMode === 'files' && (n.attachments?.length || 0) === 0) return false;
      if (filterMode === 'admin_edited' && !n.isAdminEdited) return false;
      if (!q) return true;
      return (
        n.heading.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        n.authorName.toLowerCase().includes(q) ||
        n.taggedUsers?.some(t => t.fullName.toLowerCase().includes(q) || t.username.toLowerCase().includes(q)) ||
        n.attachments?.some(a => a.name.toLowerCase().includes(q))
      );
    });
  }, [notices, filterMode, searchQuery, isUserTagged]);

  const openCreateComposer = () => {
    if (!permissions.canWriteNotices) return;
    setEditingNotice(null);
    setBannerImage('');
    setBannerMeta(null);
    setHeading('');
    setBody('');
    setAttachments([]);
    setTaggedUsers([]);
    setTagSearch('');
    setShowTagDropdown(false);
    setComposerError(null);
    setComposerOpen(true);
  };

  const openEditComposer = (notice: ChurchNotice) => {
    const canEdit = user && (notice.authorUserId === user.id || user.role === 'admin');
    if (!canEdit) return;
    setEditingNotice(notice);
    setBannerImage(notice.bannerImage || '');
    setBannerMeta(notice.bannerImage ? 'Current compressed banner' : null);
    setHeading(notice.heading);
    setBody(notice.body);
    setAttachments(Array.isArray(notice.attachments) ? [...notice.attachments] : []);
    setTaggedUsers(Array.isArray(notice.taggedUsers) ? [...notice.taggedUsers] : []);
    setTagSearch('');
    setShowTagDropdown(false);
    setComposerError(null);
    setComposerOpen(true);
  };

  const handleBannerSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (bannerInputRef.current) bannerInputRef.current.value = '';
    if (!file) return;
    setComposerError(null);
    setIsProcessingMedia(true);
    try {
      const compressed = await compressImageFile(file, {
        maxWidth: 1280,
        maxHeight: 720,
        maxDataUrlChars: 280_000,
        initialQuality: 0.82
      });
      setBannerImage(compressed.dataUrl);
      const formatLabel = compressed.mimeType === 'image/webp' ? 'WebP' : 'JPEG';
      setBannerMeta(
        `${compressed.width}×${compressed.height} · ${formatFileSize(compressed.originalSize)} → ${formatFileSize(compressed.size)} ${formatLabel}`
      );
    } catch (err: any) {
      setComposerError(err?.message || 'Unable to process banner image.');
    } finally {
      setIsProcessingMedia(false);
    }
  };

  const handleAttachmentsSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = e.target.files ? Array.from(e.target.files) : [];
    if (attachmentInputRef.current) attachmentInputRef.current.value = '';
    if (files.length === 0) return;
    setComposerError(null);

    const remainingSlots = MAX_NOTICE_ATTACHMENTS - attachments.length;
    if (remainingSlots <= 0) {
      setComposerError(`You can attach up to ${MAX_NOTICE_ATTACHMENTS} files per notice.`);
      return;
    }

    setIsProcessingMedia(true);
    try {
      const added: NoticeAttachment[] = [];
      for (const file of files.slice(0, remainingSlots)) {
        const prepared = await prepareNoticeAttachment(file);
        added.push(prepared);
      }
      setAttachments(prev => [...prev, ...added]);
      if (files.length > remainingSlots) {
        setComposerError(`Only the first ${remainingSlots} file(s) were added (max ${MAX_NOTICE_ATTACHMENTS} per notice).`);
      }
    } catch (err: any) {
      setComposerError(err?.message || 'Unable to attach file.');
    } finally {
      setIsProcessingMedia(false);
    }
  };

  const toggleComposerTag = (person: DirectoryPerson) => {
    const exists = taggedUsers.some(
      t => (person.userId && t.userId === person.userId) || t.username.toLowerCase() === person.username.toLowerCase()
    );
    if (exists) {
      setTaggedUsers(prev =>
        prev.filter(
          t => !((person.userId && t.userId === person.userId) || t.username.toLowerCase() === person.username.toLowerCase())
        )
      );
    } else {
      setTaggedUsers(prev => [...prev, { userId: person.userId, username: person.username, fullName: person.fullName }]);
      const mentionToken = `@${person.username}`;
      if (!body.toLowerCase().includes(mentionToken.toLowerCase())) {
        setBody(prev => (prev.trim().length === 0 ? `${mentionToken} ` : `${prev.trimEnd()} ${mentionToken} `));
      }
    }
  };

  const handleSaveNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !tenant) return;
    const cleanHeading = heading.trim();
    const cleanBody = body.trim();
    if (cleanHeading.length < 2) {
      setComposerError('Please enter a heading for this notice.');
      return;
    }
    if (!cleanBody) {
      setComposerError('Please enter the notice message.');
      return;
    }

    setComposerError(null);
    setIsSubmittingNotice(true);
    const token = getAuthToken();

    try {
      const payload = {
        heading: cleanHeading,
        body: cleanBody,
        bannerImage: bannerImage || '',
        attachments,
        taggedUsers
      };

      if (editingNotice) {
        if (!isLocalSandbox && navigator.onLine) {
          const res = await fetchWithRetry(`/api/notices/${encodeURIComponent(editingNotice.syncId)}`, {
            method: 'PATCH',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              ...(token ? { Authorization: `Bearer ${token}` } : {})
            },
            body: JSON.stringify(payload)
          });
          const { data } = await parseJsonSafely<{ notice?: ChurchNotice; error?: string }>(res);
          if (res.status === 401) {
            markServerReauthNeeded(true);
            setComposerError('Your server session expired. Please verify your PIN in Settings or sign in again.');
            return;
          }
          if (!res.ok || !data?.notice) {
            setComposerError(data?.error || `Failed to update notice (HTTP ${res.status}).`);
            return;
          }
          await upsertLocalNoticeSilent(data.notice);
          broadcastWorkspaceSyncEvent(tenant.id, 'notice_updated');
          showFeedback(
            'success',
            data.notice.isAdminEdited
              ? `Notice updated and marked as Edited by Admin ${data.notice.editedByName || user.fullName}.`
              : 'Notice updated and synced to all workspace devices.'
          );
        } else {
          // Offline / Sandbox edit — Dexie hook queues sync_outbox automatically
          const now = new Date().toISOString();
          const isAdmin = user.role === 'admin';
          if (editingNotice.id !== undefined) {
            await db.church_notices.update(editingNotice.id, {
              ...payload,
              editedAt: now,
              editedByUserId: user.id,
              editedByName: user.fullName,
              editedByRole: user.role,
              isAdminEdited: isAdmin ? true : editingNotice.isAdminEdited,
              updatedAt: now
            });
          }
          showFeedback(
            'success',
            isLocalSandbox
              ? 'Notice updated locally.'
              : 'Notice saved offline and queued to sync once connected.'
          );
        }
        setComposerOpen(false);
        return;
      }

      // Creating a brand-new notice
      const syncId = crypto.randomUUID();
      const seedKey = `cm_notices_seeded_${tenant.id}`;
      localStorage.setItem(seedKey, '1');

      if (!isLocalSandbox && navigator.onLine) {
        const res = await fetchWithRetry('/api/notices', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ syncId, ...payload })
        });
        const { data } = await parseJsonSafely<{ notice?: ChurchNotice; error?: string }>(res);
        if (res.status === 401) {
          markServerReauthNeeded(true);
          setComposerError('Your server session expired. Please verify your PIN in Settings or sign in again.');
          return;
        }
        if (!res.ok || !data?.notice) {
          setComposerError(data?.error || `Failed to publish notice (HTTP ${res.status}).`);
          return;
        }
        await upsertLocalNoticeSilent(data.notice);
        broadcastWorkspaceSyncEvent(tenant.id, 'notice_created');

        const preview = cleanBody.length > 110 ? `${cleanBody.slice(0, 107)}...` : cleanBody;
        void dispatchPushNotification({
          tenantId: tenant.id,
          title: `Church Notice: ${cleanHeading}`,
          body: `${data.notice.authorName}: ${preview}`,
          category: 'notice',
          route: '/notices',
          tag: `notice-push-${tenant.id}-${data.notice.syncId}`
        });
        showFeedback('success', 'Notice published, alerted, and synced across all workspace devices.');
      } else {
        const now = new Date().toISOString();
        await db.church_notices.add({
          syncId,
          ...payload,
          likes: [],
          authorUserId: user.id,
          authorName: user.fullName,
          authorRole: user.role,
          authorAvatar: user.profileImage || '',
          createdAt: now,
          editedAt: null,
          editedByUserId: null,
          editedByName: null,
          editedByRole: null,
          isAdminEdited: false,
          updatedAt: now
        });
        const preview = cleanBody.length > 110 ? `${cleanBody.slice(0, 107)}...` : cleanBody;
        void dispatchPushNotification({
          tenantId: tenant.id,
          title: `Church Notice: ${cleanHeading}`,
          body: `${user.fullName}: ${preview}`,
          category: 'notice',
          route: '/notices',
          tag: `notice-push-${tenant.id}-${syncId}`
        });
        showFeedback(
          'success',
          isLocalSandbox
            ? 'Notice posted to local board.'
            : 'Notice saved offline and queued to sync when online.'
        );
      }
      setComposerOpen(false);
    } catch (err: any) {
      setComposerError(err?.message || 'Unexpected error saving notice.');
    } finally {
      setIsSubmittingNotice(false);
    }
  };

  const handleDeleteNotice = async (notice: ChurchNotice) => {
    if (!tenant || !user) return;
    setConfirmDeleteNoticeId(null);
    const token = getAuthToken();

    try {
      if (!isLocalSandbox && navigator.onLine) {
        const res = await fetchWithRetry(`/api/notices/${encodeURIComponent(notice.syncId)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          }
        });
        const { data } = await parseJsonSafely<{ error?: string }>(res);
        if (!res.ok) {
          showFeedback('error', data?.error || `Unable to delete notice (HTTP ${res.status}).`);
          return;
        }
        await deleteLocalNoticeSilent(notice.syncId);
        broadcastWorkspaceSyncEvent(tenant.id, 'notice_deleted');
        showFeedback('success', 'Notice deleted across the workspace.');
      } else {
        if (notice.id !== undefined) {
          await db.church_notices.delete(notice.id);
        }
        const childReplies = await db.notice_replies.where('noticeSyncId').equals(notice.syncId).toArray();
        for (const r of childReplies) {
          if (r.id !== undefined) await db.notice_replies.delete(r.id);
        }
        showFeedback('success', isLocalSandbox ? 'Notice deleted.' : 'Notice deletion queued for cloud sync.');
      }
    } catch {
      showFeedback('error', 'Network error deleting notice.');
    }
  };

  const handleToggleLike = async (notice: ChurchNotice) => {
    if (!user || !tenant || likingIds[notice.syncId]) return;

    if (isLocalSandbox) {
      const nextLikes = notice.likes.includes(user.id)
        ? notice.likes.filter(id => id !== user.id)
        : [...notice.likes, user.id];
      if (notice.id !== undefined) {
        await db.church_notices.update(notice.id, { likes: nextLikes });
      }
      return;
    }

    if (!navigator.onLine) {
      showFeedback('error', 'Connect to the internet to record your like across devices.');
      return;
    }

    setLikingIds(prev => ({ ...prev, [notice.syncId]: true }));
    const optimisticLikes = notice.likes.includes(user.id)
      ? notice.likes.filter(id => id !== user.id)
      : [...notice.likes, user.id];
    await upsertLocalNoticeSilent({ ...notice, likes: optimisticLikes });

    try {
      const token = getAuthToken();
      const res = await fetchWithRetry(`/api/notices/${encodeURIComponent(notice.syncId)}/like`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });
      const { data } = await parseJsonSafely<{ likes?: string[]; updatedAt?: string; error?: string }>(res);
      if (!res.ok || !Array.isArray(data?.likes)) {
        // Revert optimistic toggle
        await upsertLocalNoticeSilent(notice);
        showFeedback('error', data?.error || 'Could not update like right now.');
        return;
      }
      await upsertLocalNoticeSilent({
        ...notice,
        likes: data.likes,
        updatedAt: data.updatedAt || notice.updatedAt
      });
      broadcastWorkspaceSyncEvent(tenant.id, 'notice_liked');
    } catch {
      await upsertLocalNoticeSilent(notice);
      showFeedback('error', 'Network error updating like.');
    } finally {
      setLikingIds(prev => {
        const next = { ...prev };
        delete next[notice.syncId];
        return next;
      });
    }
  };

  const handleShareNotice = async (notice: ChurchNotice) => {
    const churchName = tenant?.name || 'Church Master Pro';
    const shareText = `${churchName} — Notice\n\n${notice.heading}\n\n${notice.body}\n\nPosted by ${notice.authorName}${
      notice.isAdminEdited ? ` (Edited by Admin ${notice.editedByName || 'Administrator'})` : ''
    }`;
    const shareUrl = `${window.location.origin}/notices`;

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${notice.heading} · ${churchName}`,
          text: shareText,
          url: shareUrl
        });
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(`${shareText}\n${shareUrl}`);
      setSharedNoticeId(notice.syncId);
      showFeedback('success', 'Notice copied to clipboard for sharing.');
      setTimeout(() => {
        setSharedNoticeId(prev => (prev === notice.syncId ? null : prev));
      }, 2200);
    } catch {
      showFeedback('error', 'Clipboard access is blocked on this browser.');
    }
  };

  const toggleReplyTag = (noticeSyncId: string, person: DirectoryPerson) => {
    const current = replyTags[noticeSyncId] || [];
    const exists = current.some(
      t => (person.userId && t.userId === person.userId) || t.username.toLowerCase() === person.username.toLowerCase()
    );
    const next = exists
      ? current.filter(
          t => !((person.userId && t.userId === person.userId) || t.username.toLowerCase() === person.username.toLowerCase())
        )
      : [...current, { userId: person.userId, username: person.username, fullName: person.fullName }];
    setReplyTags(prev => ({ ...prev, [noticeSyncId]: next }));

    if (!exists) {
      const draft = replyDrafts[noticeSyncId] || '';
      const tokenStr = `@${person.username}`;
      if (!draft.toLowerCase().includes(tokenStr.toLowerCase())) {
        setReplyDrafts(prev => ({
          ...prev,
          [noticeSyncId]: draft.trim().length === 0 ? `${tokenStr} ` : `${draft.trimEnd()} ${tokenStr} `
        }));
      }
    }
    setReplyTagPickerFor(null);
    setReplyTagQuery('');
  };

  const handleSubmitReply = async (e: React.FormEvent, notice: ChurchNotice) => {
    e.preventDefault();
    if (!user || !tenant) return;
    const text = (replyDrafts[notice.syncId] || '').trim();
    if (!text) return;

    setReplySubmittingFor(notice.syncId);
    const tagged = replyTags[notice.syncId] || [];
    const replySyncId = crypto.randomUUID();
    const token = getAuthToken();

    try {
      if (!isLocalSandbox && navigator.onLine) {
        const res = await fetchWithRetry(`/api/notices/${encodeURIComponent(notice.syncId)}/replies`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ syncId: replySyncId, body: text, taggedUsers: tagged })
        });
        const { data } = await parseJsonSafely<{ reply?: NoticeReply; error?: string }>(res);
        if (!res.ok || !data?.reply) {
          showFeedback('error', data?.error || `Failed to post reply (HTTP ${res.status}).`);
          return;
        }
        await upsertLocalReplySilent(data.reply);
        broadcastWorkspaceSyncEvent(tenant.id, 'notice_reply_created');
      } else {
        const now = new Date().toISOString();
        await db.notice_replies.add({
          syncId: replySyncId,
          noticeSyncId: notice.syncId,
          body: text,
          taggedUsers: tagged,
          authorUserId: user.id,
          authorName: user.fullName,
          authorRole: user.role,
          authorAvatar: user.profileImage || '',
          createdAt: now,
          updatedAt: now
        });
      }
      setReplyDrafts(prev => ({ ...prev, [notice.syncId]: '' }));
      setReplyTags(prev => ({ ...prev, [notice.syncId]: [] }));
      setExpandedReplies(prev => ({ ...prev, [notice.syncId]: true }));
    } catch {
      showFeedback('error', 'Network error posting reply.');
    } finally {
      setReplySubmittingFor(null);
    }
  };

  const handleDeleteReply = async (noticeSyncId: string, reply: NoticeReply) => {
    if (!tenant || !user) return;
    setConfirmDeleteReplyId(null);
    const token = getAuthToken();

    try {
      if (!isLocalSandbox && navigator.onLine) {
        const res = await fetchWithRetry(
          `/api/notices/${encodeURIComponent(noticeSyncId)}/replies/${encodeURIComponent(reply.syncId)}`,
          {
            method: 'DELETE',
            credentials: 'include',
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
              ...(token ? { Authorization: `Bearer ${token}` } : {})
            }
          }
        );
        const { data } = await parseJsonSafely<{ error?: string }>(res);
        if (!res.ok) {
          showFeedback('error', data?.error || 'Could not delete reply.');
          return;
        }
        await deleteLocalReplySilent(reply.syncId);
        broadcastWorkspaceSyncEvent(tenant.id, 'notice_reply_deleted');
      } else if (reply.id !== undefined) {
        await db.notice_replies.delete(reply.id);
      }
    } catch {
      showFeedback('error', 'Network error deleting reply.');
    }
  };

  const filteredDirectoryForComposer = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return directory.slice(0, 12);
    return directory
      .filter(p => p.fullName.toLowerCase().includes(q) || p.username.toLowerCase().includes(q))
      .slice(0, 12);
  }, [directory, tagSearch]);

  const filteredDirectoryForReply = useMemo(() => {
    const q = replyTagQuery.trim().toLowerCase();
    if (!q) return directory.slice(0, 10);
    return directory
      .filter(p => p.fullName.toLowerCase().includes(q) || p.username.toLowerCase().includes(q))
      .slice(0, 10);
  }, [directory, replyTagQuery]);

  const safeBannerPreview = isSafeImageDataUrl(bannerImage) ? bannerImage : '';

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-midnight-800 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl md:text-3xl font-display font-bold tracking-tight text-white">
            Church Notice Board
          </h1>
          <p className="text-xs md:text-sm text-slate-400">
            Official church announcements synced across every device in {tenant?.name || 'your workspace'}.
          </p>
          <p className="text-xs text-slate-500 pt-1 tabular-nums">
            <span className="text-slate-200 font-semibold">{stats.total}</span>{' '}
            {stats.total === 1 ? 'notice' : 'notices'}
            <span className="mx-2 text-slate-700">·</span>
            <span className="text-slate-200 font-semibold">{stats.tagged}</span> tagging you
            <span className="mx-2 text-slate-700">·</span>
            <span className="text-slate-200 font-semibold">{stats.withFiles}</span> with attachments
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {!isLocalSandbox && (
            <button
              type="button"
              onClick={() => void syncNow({ forceFull: true })}
              disabled={syncState.status === 'syncing'}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-midnight-900 border border-midnight-800 text-slate-300 hover:text-white hover:border-midnight-700 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncState.status === 'syncing' ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          {permissions.canWriteNotices && (
            <button
              type="button"
              onClick={openCreateComposer}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gold-500 hover:bg-gold-400 text-[#020617] text-xs md:text-sm font-bold transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Notice
            </button>
          )}
        </div>
      </div>

      {/* Floating Single-Line Member Birthday Carousel (appears only when members celebrate birthdays today) */}
      {todayBirthdays.length > 0 && !birthdayBannerDismissed && (
        <div
          role="region"
          aria-label="Today's Church Member Birthdays"
          className="sticky top-2 z-20 marquee-group flex items-center gap-2.5 rounded-xl border border-gold-500/35 bg-midnight-900/92 backdrop-blur-md px-3 py-1.5 shadow-[0_8px_24px_rgba(2,6,23,0.45)] overflow-hidden"
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-gold-400 shrink-0 pr-2 border-r border-midnight-800">
            <Gift className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Today&apos;s Birthdays</span>
          </div>

          <div className="flex-1 overflow-hidden">
            <div className="animate-marquee-rtl whitespace-nowrap text-xs font-medium text-slate-200">
              {[0, 1].map((dupIdx) => (
                <div key={dupIdx} className="inline-flex items-center gap-6 pr-10">
                  {todayBirthdays.map((member) => (
                    <span key={`${dupIdx}-${member.id || member.fullName}`} className="inline-flex items-center gap-2">
                      <span className="text-gold-400 font-semibold">Happy Birthday, {member.fullName}</span>
                      {member.group && <span className="text-slate-400">({member.group})</span>}
                      <span className="text-slate-600">·</span>
                    </span>
                  ))}
                  <span className="text-slate-300">May God bless your new year of life with joy and grace!</span>
                  <span className="text-slate-600">·</span>
                </div>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setBirthdayBannerDismissed(true)}
            className="p-1 rounded-md text-slate-500 hover:text-slate-200 transition shrink-0 cursor-pointer"
            aria-label="Hide birthday line"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Feedback Strip */}
      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-lg border text-xs font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-500'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search & Segmented Filter Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search headings, messages, authors, or files..."
            className="w-full bg-midnight-900 border border-midnight-800 rounded-lg pl-9 pr-8 py-2 text-xs md:text-sm text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-gold-500/60 transition"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="inline-flex items-center p-1 rounded-lg bg-midnight-900 border border-midnight-800 self-start overflow-x-auto max-w-full">
          {(
            [
              { id: 'all', label: `All (${stats.total})` },
              { id: 'tagged', label: `Tagged Me (${stats.tagged})` },
              { id: 'files', label: `Files (${stats.withFiles})` },
              { id: 'admin_edited', label: `Admin Edited (${stats.adminEdited})` }
            ] as Array<{ id: FilterMode; label: string }>
          ).map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap tabular-nums transition cursor-pointer ${
                filterMode === tab.id
                  ? 'bg-midnight-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content + Side Utility Rail */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Notices Feed */}
        <div className="xl:col-span-8 space-y-6">
          {filteredNotices.length === 0 ? (
            <div className="bg-midnight-900 border border-midnight-800 rounded-xl px-6 py-16 text-center space-y-3">
              <div className="w-12 h-12 rounded-xl bg-midnight-950 border border-midnight-800 flex items-center justify-center mx-auto">
                <Megaphone className="w-5 h-5 text-gold-500" />
              </div>
              <h2 className="text-base font-semibold text-white">
                {notices.length === 0 ? 'No church notices posted yet' : 'No notices match this filter'}
              </h2>
              <p className="text-xs md:text-sm text-slate-400 max-w-md mx-auto leading-relaxed">
                {notices.length === 0
                  ? permissions.canWriteNotices
                    ? 'Publish your first announcement with a banner image, heading, documents, and tagged members. Every device in this workspace will receive a push alert.'
                    : 'Announcements published by your Church Admin, Secretary, or Finance Secretary will appear here automatically.'
                  : 'Try clearing your search term or switching back to all notices.'}
              </p>
              {notices.length === 0 && permissions.canWriteNotices && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={openCreateComposer}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gold-500 hover:bg-gold-400 text-[#020617] text-xs font-bold transition cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    Post First Notice
                  </button>
                </div>
              )}
            </div>
          ) : (
            filteredNotices.map(notice => {
              const noticeReplies = repliesByNotice.get(notice.syncId) || [];
              const hasLiked = Boolean(user && notice.likes?.includes(user.id));
              const canModify = Boolean(user && (notice.authorUserId === user.id || user.role === 'admin'));
              const repliesOpen = Boolean(expandedReplies[notice.syncId]);
              const bannerSrc = isSafeImageDataUrl(notice.bannerImage) ? notice.bannerImage : '';
              const imageAttachments = (notice.attachments || []).filter(
                a => a.kind === 'image' && isSafeImageDataUrl(a.dataUrl)
              );
              const docAttachments = (notice.attachments || []).filter(a => a.kind === 'document');
              const isEditedByAdmin = Boolean(notice.isAdminEdited);
              const draftTags = replyTags[notice.syncId] || [];

              return (
                <article
                  id={`notice-${notice.syncId}`}
                  key={notice.syncId}
                  className={`rounded-xl border overflow-hidden transition ${
                    isEditedByAdmin
                      ? 'bg-gold-500/[0.08] border-gold-500/50'
                      : 'bg-midnight-900 border-midnight-800'
                  }`}
                >
                  {/* Banner Header with Heading Overlaid on Image Background */}
                  <div
                    className={`relative w-full overflow-hidden flex flex-col justify-end ${
                      bannerSrc ? 'h-56 sm:h-64' : 'min-h-[128px] bg-gradient-to-br from-[#0f172a] via-[#172554] to-[#020617]'
                    }`}
                  >
                    {bannerSrc ? (
                      <>
                        <img
                          src={bannerSrc}
                          alt={notice.heading}
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-[#020617]/92 via-[#020617]/55 to-[#020617]/20" />
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              src: bannerSrc,
                              title: notice.heading,
                              subtitle: `Posted by ${notice.authorName}`
                            })
                          }
                          className="absolute top-3 right-3 p-2 rounded-lg bg-[#020617]/60 text-[#f8fafc] hover:bg-[#020617]/80 transition cursor-pointer"
                          title="View full banner image"
                          aria-label="View full banner image"
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : (
                      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.18),transparent_55%)]" />
                    )}

                    <div className="relative z-10 p-5 sm:p-6 space-y-1.5">
                      <p className="text-[11px] font-mono font-semibold tracking-wider text-[#fcd34d] tabular-nums">
                        {formatBannerEyebrow(notice.createdAt)}
                      </p>
                      <h2 className="text-xl sm:text-2xl font-display font-bold leading-snug text-[#f8fafc] drop-shadow-sm text-balance">
                        {notice.heading}
                      </h2>
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="p-5 sm:p-6 space-y-4">
                    {/* Author Metadata & Edit/Delete Actions */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full overflow-hidden bg-midnight-800 border border-midnight-700 flex items-center justify-center shrink-0">
                          {isSafeImageDataUrl(notice.authorAvatar) ? (
                            <img src={notice.authorAvatar} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-xs font-bold text-slate-200 uppercase">
                              {(notice.authorName || 'M').charAt(0)}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-white truncate">
                            {notice.authorName}
                          </p>
                          <p className="text-xs text-slate-400 truncate tabular-nums">
                            {formatRoleLabel(notice.authorRole)}
                            <span className="mx-1.5 text-slate-600">·</span>
                            {formatNoticeDate(notice.createdAt)}
                            {notice.editedAt && !isEditedByAdmin && (
                              <>
                                <span className="mx-1.5 text-slate-600">·</span>
                                Edited {formatNoticeDate(notice.editedAt)}
                              </>
                            )}
                          </p>
                        </div>
                      </div>

                      {canModify && (
                        <div className="flex items-center gap-1 shrink-0">
                          {confirmDeleteNoticeId === notice.syncId ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleDeleteNotice(notice)}
                                className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-[#f8fafc] text-xs font-semibold transition cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteNoticeId(null)}
                                className="px-2 py-1 rounded-md text-slate-400 hover:text-white text-xs transition cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditComposer(notice)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-400 hover:text-gold-400 hover:bg-midnight-800/70 transition cursor-pointer"
                                title={
                                  user?.role === 'admin' && notice.authorUserId !== user.id
                                    ? 'Edit notice as Admin'
                                    : 'Edit notice'
                                }
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteNoticeId(notice.syncId)}
                                className="p-1.5 rounded-md text-slate-400 hover:text-rose-400 hover:bg-midnight-800/70 transition cursor-pointer"
                                title="Delete notice"
                                aria-label="Delete notice"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Explicit Admin-Edited Caption & Visual Notice */}
                    {isEditedByAdmin && (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-gold-500/15 border border-gold-500/40 text-xs font-semibold text-gold-400">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Edited by Admin {notice.editedByName || 'Administrator'}
                          {notice.editedAt ? ` · ${formatNoticeDate(notice.editedAt)}` : ''}
                        </span>
                      </div>
                    )}

                    {/* Notice Body */}
                    <div
                      className={`text-sm leading-relaxed whitespace-pre-wrap break-words max-w-[74ch] ${
                        isEditedByAdmin
                          ? 'text-gold-400 bg-gold-500/[0.06] border border-gold-500/25 rounded-lg px-4 py-3'
                          : 'text-slate-200'
                      }`}
                    >
                      {renderTextWithMentions(notice.body)}
                    </div>

                    {/* Tagged People (Clean inline unboxed typography) */}
                    {notice.taggedUsers && notice.taggedUsers.length > 0 && (
                      <p className="text-xs text-slate-400 leading-relaxed">
                        <span className="text-slate-500 mr-1.5">Tagged:</span>
                        {notice.taggedUsers.map((t, idx) => (
                          <React.Fragment key={`${t.userId || t.username}-${idx}`}>
                            {idx > 0 && <span className="mx-1.5 text-slate-600">·</span>}
                            <span
                              className={
                                user && (t.userId === user.id || t.username.toLowerCase() === user.username.toLowerCase())
                                  ? 'text-gold-400 font-semibold'
                                  : 'text-slate-300 font-medium'
                              }
                            >
                              {t.fullName} (@{t.username})
                            </span>
                          </React.Fragment>
                        ))}
                      </p>
                    )}

                    {/* Compressed Image Attachments */}
                    {imageAttachments.length > 0 && (
                      <div
                        className={`grid gap-2.5 ${
                          imageAttachments.length === 1
                            ? 'grid-cols-1 max-w-md'
                            : imageAttachments.length === 2
                              ? 'grid-cols-2'
                              : 'grid-cols-2 sm:grid-cols-3'
                        }`}
                      >
                        {imageAttachments.map(att => (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: att.dataUrl,
                                title: att.name,
                                subtitle: formatFileSize(att.size),
                                attachment: att
                              })
                            }
                            className="group relative aspect-[4/3] rounded-lg overflow-hidden border border-midnight-800 bg-midnight-950 text-left cursor-pointer"
                          >
                            <img
                              src={att.dataUrl}
                              alt={att.name}
                              className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                            />
                            <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-[#020617]/85 to-transparent flex items-center justify-between gap-2">
                              <span className="text-[11px] text-[#f8fafc] truncate">{att.name}</span>
                              <span className="text-[10px] font-mono text-[#cbd5e1] shrink-0 tabular-nums">
                                {formatFileSize(att.size)}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Document Attachments */}
                    {docAttachments.length > 0 && (
                      <div className="divide-y divide-midnight-800 border border-midnight-800 rounded-lg overflow-hidden bg-midnight-950/60">
                        {docAttachments.map(att => (
                          <div key={att.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              {getAttachmentIcon(att.mimeType)}
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-slate-200 truncate">{att.name}</p>
                                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                  {formatFileSize(att.size)}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const ok = downloadNoticeAttachment(att);
                                if (!ok) showFeedback('error', 'Unable to download this attachment.');
                              }}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold text-gold-400 hover:bg-midnight-800 transition shrink-0 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Action Bar: Like, Reply, Share */}
                    <div className="pt-3 border-t border-midnight-800/80 flex items-center gap-1 sm:gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void handleToggleLike(notice)}
                        disabled={Boolean(likingIds[notice.syncId])}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold tabular-nums transition cursor-pointer ${
                          hasLiked
                            ? 'text-rose-400 bg-rose-500/10'
                            : 'text-slate-400 hover:text-slate-100 hover:bg-midnight-800/70'
                        }`}
                      >
                        <Heart className={`w-4 h-4 ${hasLiked ? 'fill-current' : ''}`} />
                        <span>{hasLiked ? 'Liked' : 'Like'}</span>
                        {(notice.likes?.length || 0) > 0 && <span>{notice.likes.length}</span>}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedReplies(prev => ({ ...prev, [notice.syncId]: !prev[notice.syncId] }))
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold tabular-nums transition cursor-pointer ${
                          repliesOpen
                            ? 'text-blue-400 bg-blue-500/10'
                            : 'text-slate-400 hover:text-slate-100 hover:bg-midnight-800/70'
                        }`}
                      >
                        <MessageSquare className="w-4 h-4" />
                        <span>Reply</span>
                        {noticeReplies.length > 0 && <span>{noticeReplies.length}</span>}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleShareNotice(notice)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-100 hover:bg-midnight-800/70 transition cursor-pointer ml-auto"
                      >
                        {sharedNoticeId === notice.syncId ? (
                          <>
                            <Check className="w-4 h-4 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Share2 className="w-4 h-4" />
                            <span>Share</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Threaded Replies Panel */}
                    {repliesOpen && (
                      <div className="pt-3 border-t border-midnight-800/70 space-y-4">
                        {noticeReplies.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No replies yet. Be the first member to respond.
                          </p>
                        ) : (
                          <div className="space-y-3 divide-y divide-midnight-800/60">
                            {noticeReplies.map(reply => {
                              const canDeleteReply = Boolean(
                                user && (reply.authorUserId === user.id || user.role === 'admin')
                              );
                              return (
                                <div key={reply.syncId} className="pt-3 first:pt-0 flex items-start gap-2.5">
                                  <div className="w-7 h-7 rounded-full bg-midnight-800 border border-midnight-700 flex items-center justify-center shrink-0 mt-0.5 overflow-hidden">
                                    {isSafeImageDataUrl(reply.authorAvatar) ? (
                                      <img src={reply.authorAvatar} alt="" className="w-full h-full object-cover" />
                                    ) : (
                                      <span className="text-[10px] font-bold text-slate-200 uppercase">
                                        {(reply.authorName || 'M').charAt(0)}
                                      </span>
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <p className="text-xs text-slate-400 truncate tabular-nums">
                                        <span className="font-semibold text-slate-100">{reply.authorName}</span>
                                        <span className="mx-1.5 text-slate-600">·</span>
                                        {formatRoleLabel(reply.authorRole)}
                                        <span className="mx-1.5 text-slate-600">·</span>
                                        {formatNoticeDate(reply.createdAt)}
                                      </p>
                                      {canDeleteReply && (
                                        confirmDeleteReplyId === reply.syncId ? (
                                          <div className="flex items-center gap-1.5 shrink-0">
                                            <button
                                              type="button"
                                              onClick={() => void handleDeleteReply(notice.syncId, reply)}
                                              className="text-[11px] font-semibold text-rose-400 hover:underline cursor-pointer"
                                            >
                                              Confirm
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setConfirmDeleteReplyId(null)}
                                              className="text-[11px] text-slate-500 hover:text-slate-300 cursor-pointer"
                                            >
                                              Cancel
                                            </button>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteReplyId(reply.syncId)}
                                            className="p-1 text-slate-500 hover:text-rose-400 transition shrink-0 cursor-pointer"
                                            title="Delete reply"
                                            aria-label="Delete reply"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        )
                                      )}
                                    </div>
                                    <p className="text-xs md:text-sm text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
                                      {renderTextWithMentions(reply.body)}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Add Reply Form (Available to all workspace members) */}
                        <form onSubmit={(e) => void handleSubmitReply(e, notice)} className="space-y-2 relative">
                          {draftTags.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                              <span>Tagging:</span>
                              {draftTags.map(t => (
                                <button
                                  key={t.userId || t.username}
                                  type="button"
                                  onClick={() =>
                                    setReplyTags(prev => ({
                                      ...prev,
                                      [notice.syncId]: (prev[notice.syncId] || []).filter(x => x.username !== t.username)
                                    }))
                                  }
                                  className="inline-flex items-center gap-1 text-gold-400 hover:text-rose-400 font-medium cursor-pointer"
                                >
                                  @{t.username}
                                  <X className="w-3 h-3" />
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="flex items-center gap-2">
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() => {
                                  setReplyTagPickerFor(prev => (prev === notice.syncId ? null : notice.syncId));
                                  setReplyTagQuery('');
                                }}
                                className="p-2 rounded-lg bg-midnight-950 border border-midnight-800 text-slate-400 hover:text-gold-400 transition cursor-pointer"
                                title="Tag a workspace member"
                                aria-label="Tag a workspace member"
                              >
                                <AtSign className="w-4 h-4" />
                              </button>

                              {replyTagPickerFor === notice.syncId && (
                                <div className="absolute bottom-full left-0 mb-2 w-60 bg-midnight-900 border border-midnight-700 rounded-xl shadow-xl z-30 overflow-hidden">
                                  <div className="p-2 border-b border-midnight-800">
                                    <input
                                      type="text"
                                      value={replyTagQuery}
                                      onChange={(e) => setReplyTagQuery(e.target.value)}
                                      placeholder="Find member to tag..."
                                      className="w-full bg-midnight-950 border border-midnight-800 rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-gold-500/60"
                                      autoFocus
                                    />
                                  </div>
                                  <div className="max-h-44 overflow-y-auto divide-y divide-midnight-800/60">
                                    {filteredDirectoryForReply.length === 0 ? (
                                      <p className="p-3 text-[11px] text-slate-500 text-center">No matching people</p>
                                    ) : (
                                      filteredDirectoryForReply.map(person => (
                                        <button
                                          key={person.key}
                                          type="button"
                                          onClick={() => toggleReplyTag(notice.syncId, person)}
                                          className="w-full text-left px-3 py-2 hover:bg-midnight-800 transition flex items-center justify-between gap-2 cursor-pointer"
                                        >
                                          <span className="text-xs font-medium text-slate-200 truncate">
                                            {person.fullName}
                                          </span>
                                          <span className="text-[10px] font-mono text-slate-500 shrink-0">
                                            @{person.username}
                                          </span>
                                        </button>
                                      ))
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>

                            <input
                              type="text"
                              value={replyDrafts[notice.syncId] || ''}
                              onChange={(e) =>
                                setReplyDrafts(prev => ({ ...prev, [notice.syncId]: e.target.value }))
                              }
                              placeholder="Write a reply to the congregation..."
                              className="flex-1 bg-midnight-950 border border-midnight-800 rounded-lg px-3.5 py-2 text-xs md:text-sm text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-gold-500/60 transition"
                            />

                            <button
                              type="submit"
                              disabled={
                                replySubmittingFor === notice.syncId || !(replyDrafts[notice.syncId] || '').trim()
                              }
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-gold-500 hover:bg-gold-400 text-[#020617] text-xs font-bold transition disabled:opacity-50 cursor-pointer shrink-0"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Send</span>
                            </button>
                          </div>
                        </form>
                      </div>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>

        {/* Clean Sticky Side Rail */}
        <aside className="xl:col-span-4 space-y-5 xl:sticky xl:top-4">
          {pushPermission !== 'granted' && pushPermission !== 'unsupported' && (
            <div className="bg-midnight-900 border border-gold-500/30 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <Bell className="w-4 h-4 text-gold-400 shrink-0" />
                <h3 className="text-sm font-semibold text-white">Instant Notice Alerts</h3>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Turn on device push notifications so you are notified immediately whenever a new church notice is published or you are tagged.
              </p>
              <button
                type="button"
                onClick={async () => {
                  const res = await requestPushPermission();
                  setPushPermission(res);
                  if (res === 'granted') {
                    showFeedback('success', 'Device push alerts enabled for Church Notice Board.');
                  }
                }}
                className="w-full py-2 px-3 rounded-lg bg-gold-500 hover:bg-gold-400 text-[#020617] text-xs font-bold transition cursor-pointer"
              >
                Enable Push Notifications
              </button>
            </div>
          )}

          {/* Quick Jump Headlines */}
          {notices.length > 0 && (
            <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Recent Headlines
              </h3>
              <ul className="divide-y divide-midnight-800/70">
                {notices.slice(0, 5).map(n => (
                  <li key={n.syncId} className="py-2.5 first:pt-0 last:pb-0">
                    <a
                      href={`#notice-${n.syncId}`}
                      onClick={(e) => {
                        e.preventDefault();
                        setFilterMode('all');
                        setSearchQuery('');
                        setTimeout(() => {
                          document.getElementById(`notice-${n.syncId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }, 40);
                      }}
                      className="block group space-y-0.5"
                    >
                      <p className="text-xs font-semibold text-slate-200 group-hover:text-gold-400 transition line-clamp-2">
                        {n.heading}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {n.authorName} · {formatNoticeDate(n.createdAt)}
                        {n.isAdminEdited ? ' · Admin edited' : ''}
                      </p>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Board Access Rules */}
          <div className="bg-midnight-900 border border-midnight-800 rounded-xl p-5 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Board Permissions
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Your role is <span className="font-semibold text-white">{permissions.roleLabel}</span>.{' '}
              {permissions.canWriteNotices
                ? 'You can publish notices, attach compressed images and documents, and edit or delete your own posts.'
                : 'You can read all notices offline and online, download attachments, like, share, and post replies.'}
            </p>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Only Admins, Secretaries, and Finance Secretaries can post notices. Any edit made by an Admin is highlighted with the Admin’s name.
            </p>
          </div>
        </aside>
      </div>

      {/* Create / Edit Notice Modal */}
      {composerOpen && (
        <div
          className="fixed inset-0 z-[260] bg-[#020617]/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
          onClick={() => {
            if (!isSubmittingNotice) setComposerOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingNotice ? 'Edit Church Notice' : 'Create Church Notice'}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-midnight-900 border border-midnight-700 rounded-2xl shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col"
          >
            {/* Modal Header */}
            <div className="px-5 sm:px-6 py-4 border-b border-midnight-800 flex items-center justify-between gap-3 shrink-0">
              <div>
                <h2 className="text-base sm:text-lg font-display font-bold text-white">
                  {editingNotice ? 'Edit Church Notice' : 'Post Church Notice'}
                </h2>
                <p className="text-xs text-slate-400">
                  {editingNotice
                    ? 'Updated notices synchronize immediately to every device.'
                    : 'Publishing sends a push notification alert to workspace members.'}
                </p>
              </div>
              <button
                type="button"
                disabled={isSubmittingNotice}
                onClick={() => setComposerOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-midnight-800 transition cursor-pointer"
                aria-label="Close composer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveNotice(e)} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
              {composerError && (
                <div className="px-3.5 py-2.5 rounded-lg bg-rose-950/40 border border-rose-500/35 text-xs font-medium text-rose-300">
                  {composerError}
                </div>
              )}

              {editingNotice && user?.role === 'admin' && (
                <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-gold-500/12 border border-gold-500/35 text-xs text-slate-200">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-gold-400" />
                  <span>
                    Saving this edit as Administrator will highlight the notice in a distinct color with the caption{' '}
                    <strong className="text-gold-400">Edited by Admin {user.fullName}</strong>.
                  </span>
                </div>
              )}

              {/* 1. Banner Background Image + Live Heading Overlay Preview */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-200">
                    1. Header Image &amp; Live Heading Preview
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      ref={bannerInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      className="sr-only"
                      onChange={(e) => void handleBannerSelected(e)}
                    />
                    <button
                      type="button"
                      disabled={isProcessingMedia}
                      onClick={() => bannerInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-midnight-950 border border-midnight-700 text-xs font-semibold text-slate-200 hover:border-gold-500/60 transition cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5 text-gold-400" />
                      {safeBannerPreview ? 'Replace Image' : 'Upload Image'}
                    </button>
                    {safeBannerPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setBannerImage('');
                          setBannerMeta(null);
                        }}
                        className="px-2.5 py-1.5 rounded-md text-xs font-medium text-rose-400 hover:bg-rose-950/30 transition cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {/* Live Hero Banner showing Heading directly over the image background */}
                <div
                  onClick={() => {
                    if (!safeBannerPreview && !isProcessingMedia) bannerInputRef.current?.click();
                  }}
                  className={`relative w-full h-44 sm:h-52 rounded-xl overflow-hidden border border-midnight-700 flex flex-col justify-end ${
                    safeBannerPreview
                      ? ''
                      : 'bg-gradient-to-br from-[#0f172a] via-[#172554] to-[#020617] cursor-pointer group'
                  }`}
                >
                  {safeBannerPreview ? (
                    <>
                      <img
                        src={safeBannerPreview}
                        alt="Notice banner preview"
                        className="absolute inset-0 w-full h-full object-cover"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#020617]/92 via-[#020617]/50 to-[#020617]/15" />
                    </>
                  ) : (
                    <>
                      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.2),transparent_55%)]" />
                      <div className="absolute top-3.5 right-3.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-[#cbd5e1] bg-[#020617]/55 px-2.5 py-1 rounded-md group-hover:text-[#fcd34d] transition">
                        <ImageIcon className="w-3.5 h-3.5" />
                        Click to add compressed backdrop
                      </div>
                    </>
                  )}
                  <div className="relative z-10 p-4 sm:p-5 space-y-1">
                    <p className="text-[10px] font-mono font-semibold tracking-wider text-[#fcd34d]">
                      {formatBannerEyebrow(editingNotice?.createdAt || new Date().toISOString())}
                    </p>
                    <p
                      className={`text-lg sm:text-2xl font-display font-bold leading-snug ${
                        heading.trim() ? 'text-[#f8fafc]' : 'text-[#94a3b8]'
                      }`}
                    >
                      {heading.trim() || 'Your notice heading will appear over this background'}
                    </p>
                  </div>
                </div>
                {bannerMeta && (
                  <p className="text-[11px] text-emerald-400 font-mono tabular-nums">
                    Compressed: {bannerMeta}
                  </p>
                )}
              </div>

              {/* 2. Notice Heading (First text entry — overlays the header image above) */}
              <div className="space-y-1.5">
                <label htmlFor="notice-heading-input" className="block text-xs font-semibold text-slate-200">
                  2. Notice Heading <span className="text-rose-400">*</span>
                </label>
                <input
                  id="notice-heading-input"
                  type="text"
                  required
                  maxLength={200}
                  value={heading}
                  onChange={(e) => setHeading(e.target.value)}
                  placeholder="e.g. Combined Sunday Thanksgiving & Elders Briefing"
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3.5 py-2.5 text-sm font-medium text-white placeholder:text-slate-500 focus:outline-none focus:border-gold-500 transition"
                />
              </div>

              {/* 3. Notice Message Body */}
              <div className="space-y-1.5">
                <label htmlFor="notice-body-input" className="block text-xs font-semibold text-slate-200">
                  3. Notice Message <span className="text-rose-400">*</span>
                </label>
                <textarea
                  id="notice-body-input"
                  required
                  rows={5}
                  maxLength={12000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Write the full church announcement here. Include times, venue instructions, or action points..."
                  className="w-full bg-midnight-950 border border-midnight-700 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-gold-500 transition resize-y leading-relaxed"
                />
              </div>

              {/* 4. Tag Users */}
              <div className="space-y-2 relative">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-200">
                    4. Tag Users <span className="text-slate-500 font-normal">(optional)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowTagDropdown(prev => !prev)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-gold-400 hover:text-gold-300 cursor-pointer"
                  >
                    <AtSign className="w-3.5 h-3.5" />
                    {showTagDropdown ? 'Hide directory' : 'Pick people to tag'}
                  </button>
                </div>

                {taggedUsers.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                    {taggedUsers.map(t => (
                      <button
                        key={t.userId || t.username}
                        type="button"
                        onClick={() =>
                          setTaggedUsers(prev => prev.filter(x => x.username.toLowerCase() !== t.username.toLowerCase()))
                        }
                        className="inline-flex items-center gap-1 text-gold-400 hover:text-rose-400 font-medium cursor-pointer"
                      >
                        <span>
                          {t.fullName} (@{t.username})
                        </span>
                        <X className="w-3 h-3" />
                      </button>
                    ))}
                  </div>
                )}

                {showTagDropdown && (
                  <div className="border border-midnight-700 rounded-lg bg-midnight-950 overflow-hidden">
                    <div className="p-2 border-b border-midnight-800">
                      <input
                        type="text"
                        value={tagSearch}
                        onChange={(e) => setTagSearch(e.target.value)}
                        placeholder="Search workspace accounts or members..."
                        className="w-full bg-midnight-900 border border-midnight-800 rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-gold-500/60"
                      />
                    </div>
                    <div className="max-h-40 overflow-y-auto divide-y divide-midnight-800/70">
                      {filteredDirectoryForComposer.length === 0 ? (
                        <p className="p-3 text-xs text-slate-500 text-center">No matching people found.</p>
                      ) : (
                        filteredDirectoryForComposer.map(person => {
                          const selected = taggedUsers.some(
                            t =>
                              (person.userId && t.userId === person.userId) ||
                              t.username.toLowerCase() === person.username.toLowerCase()
                          );
                          return (
                            <button
                              key={person.key}
                              type="button"
                              onClick={() => toggleComposerTag(person)}
                              className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-midnight-900 transition cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-slate-200 truncate">{person.fullName}</p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  @{person.username} · {person.roleLabel}
                                </p>
                              </div>
                              {selected && <Check className="w-3.5 h-3.5 text-gold-400 shrink-0" />}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 5. File Attachments (Docs & Auto-Compressed Images) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-200">
                    5. Attachments{' '}
                    <span className="text-slate-500 font-normal">
                      (Images auto-compressed; PDF/Office docs up to 2 MB · max {MAX_NOTICE_ATTACHMENTS})
                    </span>
                  </label>
                  <input
                    ref={attachmentInputRef}
                    type="file"
                    multiple
                    accept={NOTICE_ATTACHMENT_ACCEPT}
                    className="sr-only"
                    onChange={(e) => void handleAttachmentsSelected(e)}
                  />
                  <button
                    type="button"
                    disabled={isProcessingMedia || attachments.length >= MAX_NOTICE_ATTACHMENTS}
                    onClick={() => attachmentInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-midnight-950 border border-midnight-700 text-xs font-semibold text-slate-200 hover:border-gold-500/60 transition cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-gold-400" />
                    {isProcessingMedia ? 'Processing...' : 'Attach Files'}
                  </button>
                </div>

                {attachments.length > 0 && (
                  <div className="divide-y divide-midnight-800 border border-midnight-800 rounded-lg bg-midnight-950 overflow-hidden">
                    {attachments.map(att => (
                      <div key={att.id} className="flex items-center justify-between gap-3 px-3 py-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {att.kind === 'image' && isSafeImageDataUrl(att.dataUrl) ? (
                            <img
                              src={att.dataUrl}
                              alt=""
                              className="w-9 h-9 rounded object-cover border border-midnight-800 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded bg-midnight-900 border border-midnight-800 flex items-center justify-center shrink-0">
                              {getAttachmentIcon(att.mimeType)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-200 truncate">{att.name}</p>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                              {att.kind === 'image' ? 'Compressed image · ' : ''}
                              {formatFileSize(att.size)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setAttachments(prev => prev.filter(item => item.id !== att.id))}
                          className="p-1.5 rounded-md text-slate-500 hover:text-rose-400 transition cursor-pointer"
                          aria-label={`Remove ${att.name}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Submit Footer */}
              <div className="pt-4 border-t border-midnight-800 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isSubmittingNotice}
                  onClick={() => setComposerOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingNotice || isProcessingMedia}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-gold-500 hover:bg-gold-400 text-[#020617] text-xs md:text-sm font-bold transition disabled:opacity-50 cursor-pointer"
                >
                  <Megaphone className="w-4 h-4" />
                  {isSubmittingNotice
                    ? editingNotice
                      ? 'Saving...'
                      : 'Publishing...'
                    : editingNotice
                      ? 'Save Changes'
                      : 'Publish & Notify'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[300] bg-[#020617]/90 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-4xl w-full space-y-3 flex flex-col items-center"
          >
            <div className="w-full flex items-center justify-between gap-3 text-[#f8fafc]">
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate">{lightboxImage.title}</p>
                {lightboxImage.subtitle && (
                  <p className="text-xs text-[#cbd5e1]">{lightboxImage.subtitle}</p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {lightboxImage.attachment && (
                  <button
                    type="button"
                    onClick={() => downloadNoticeAttachment(lightboxImage.attachment!)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1e293b] hover:bg-[#334155] text-[#f8fafc] text-xs font-semibold cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxImage(null)}
                  className="p-2 rounded-lg bg-[#1e293b] hover:bg-[#334155] text-[#f8fafc] cursor-pointer"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <img
              src={lightboxImage.src}
              alt={lightboxImage.title}
              className="max-h-[80vh] w-auto max-w-full rounded-xl border border-[#334155] object-contain"
            />
          </div>
        </div>
      )}

      {/* Compact Floating Daily Verse of the Day Banner (Unified across Dashboard & Notices) */}
      {votdMinimized ? (
        <div className="fixed bottom-3 right-3 z-30 inline-flex items-center gap-1 rounded-lg border border-gold-500/40 bg-midnight-900/95 backdrop-blur-md shadow-lg px-2.5 py-1.5">
          <button
            type="button"
            onClick={() => setVotdMinimized(false)}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-gold-400 hover:text-gold-300 transition cursor-pointer whitespace-nowrap"
            aria-label="Show Verse of the Day"
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>Verse · {dailyVerse.reference}</span>
          </button>
          <button
            type="button"
            onClick={() => setVotdShareOpen(true)}
            className="p-1 rounded text-slate-300 hover:text-gold-400 hover:bg-midnight-800 transition cursor-pointer"
            title="Share Verse of the Day"
            aria-label="Share Verse of the Day"
          >
            <Share2 className="w-3 h-3" />
          </button>
        </div>
      ) : (
        <aside
          aria-label="Verse of the Day"
          className="fixed bottom-3 right-3 z-30 w-[calc(100vw-1.5rem)] sm:w-[272px] rounded-lg border border-gold-500/35 bg-midnight-900/95 backdrop-blur-md shadow-[0_12px_30px_rgba(2,6,23,0.68)] px-3 py-2 transition-all duration-200"
        >
          <div className="flex items-center justify-between gap-1.5 mb-1">
            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-gold-400 min-w-0 truncate">
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>Verse of the Day</span>
              <span aria-hidden="true" className="text-slate-500">·</span>
              <span className="text-[10px] font-normal text-slate-400 truncate">{dailyVerse.language}</span>
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setVotdShareOpen(true)}
                className="p-1 rounded text-slate-300 hover:text-gold-400 hover:bg-midnight-800 transition cursor-pointer"
                title="Share Verse of the Day"
                aria-label="Share Verse of the Day"
              >
                <Share2 className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(`"${dailyVerse.text}" — ${dailyVerse.reference} (${dailyVerse.version})`);
                    setVotdCopied(true);
                    setTimeout(() => setVotdCopied(false), 1800);
                  } catch {
                    // safe ignore
                  }
                }}
                className="p-1 rounded text-slate-400 hover:text-emerald-400 hover:bg-midnight-800 transition cursor-pointer"
                title="Copy verse"
                aria-label="Copy verse"
              >
                {votdCopied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
              <button
                type="button"
                onClick={() => setVotdMinimized(true)}
                className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-midnight-800 transition cursor-pointer"
                title="Minimize Verse of the Day"
                aria-label="Minimize Verse of the Day"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>

          <p className="text-[11px] text-slate-200 leading-snug line-clamp-2">
            &ldquo;{dailyVerse.text}&rdquo;
          </p>

          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-gold-400 truncate">
              {dailyVerse.reference} · {dailyVerse.version}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setVotdShareOpen(true)}
                className="inline-flex items-center gap-1 text-gold-400 hover:text-gold-300 font-semibold transition cursor-pointer whitespace-nowrap"
              >
                Share
              </button>
              <button
                type="button"
                onClick={() =>
                  navigate(
                    `/bible-study?book=${encodeURIComponent(dailyVerse.book)}&chapter=${dailyVerse.chapter}&verse=${dailyVerse.verse}&version=${encodeURIComponent(dailyVerse.version)}`
                  )
                }
                className="inline-flex items-center gap-1 text-slate-300 hover:text-gold-400 font-semibold transition cursor-pointer whitespace-nowrap"
              >
                <BookOpen className="w-3 h-3" />
                Read
              </button>
            </div>
          </div>
        </aside>
      )}

      <VerseShareModal
        verse={dailyVerse}
        isOpen={votdShareOpen}
        onClose={() => setVotdShareOpen(false)}
        onSharedToNotices={(msg) => setFeedback({ type: 'success', text: msg })}
      />
    </div>
  );
}
