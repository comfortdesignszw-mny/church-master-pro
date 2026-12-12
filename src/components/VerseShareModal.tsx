import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  Copy,
  ExternalLink,
  Mail,
  Megaphone,
  MessageCircle,
  Send,
  Share2,
  Sparkles,
  X
} from 'lucide-react';
import { db, setApplyingRemoteSync, type ChurchNotice } from '@/db';
import { useAuth } from '@/lib/auth';
import { fetchWithRetry, parseJsonSafely } from '@/lib/api';
import { dispatchPushNotification } from '@/lib/notifications';
import { broadcastWorkspaceSyncEvent } from '@/lib/sync';
import type { DailyBibleVerse } from '@/lib/verseOfTheDay';

interface VerseShareModalProps {
  verse: DailyBibleVerse | null;
  isOpen: boolean;
  onClose: () => void;
  onSharedToNotices?: (message: string) => void;
}

export function buildVerseDeepLink(verse: DailyBibleVerse): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/bible-study?book=${encodeURIComponent(verse.book)}&chapter=${verse.chapter}&verse=${verse.verse}&version=${encodeURIComponent(verse.version)}`;
}

export function VerseShareModal({
  verse,
  isOpen,
  onClose,
  onSharedToNotices
}: VerseShareModalProps) {
  const { user, tenant, permissions, isLocalSandbox, getAuthToken } = useAuth();
  const navigate = useNavigate();

  const [noticeHeading, setNoticeHeading] = useState('');
  const [reflectionNote, setReflectionNote] = useState('');
  const [publishingNotice, setPublishingNotice] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (isOpen && verse) {
      setNoticeHeading(`Verse of the Day · ${verse.reference}`);
      setReflectionNote('');
      setStatusFeedback(null);
      setCopiedText(false);
    }
  }, [isOpen, verse?.reference, verse?.text]);

  if (!isOpen || !verse) {
    return null;
  }

  const churchName = tenant?.name || 'Church Master Pro';
  const deepLink = buildVerseDeepLink(verse);
  const formattedShareText = [
    `Verse of the Day (${verse.language} · ${verse.version})`,
    `"${verse.text}" — ${verse.reference}`,
    reflectionNote.trim() ? `\nReflection: ${reflectionNote.trim()}` : '',
    `\nShared from ${churchName}`,
    `Open in app: ${deepLink}`
  ]
    .filter(Boolean)
    .join('\n');

  const encodedText = encodeURIComponent(formattedShareText);
  const encodedUrl = encodeURIComponent(deepLink);
  const encodedTitle = encodeURIComponent(`Verse of the Day · ${verse.reference} (${churchName})`);

  const handlePublishToNotices = async () => {
    if (!user || !tenant) return;
    if (!permissions.canWriteNotices) {
      setStatusFeedback({
        type: 'error',
        text: 'Only Church Admin, Secretary, or Finance Secretary can publish directly to Church Notices.'
      });
      return;
    }

    const cleanHeading = noticeHeading.trim() || `Verse of the Day · ${verse.reference}`;
    const bodyParts = [
      `"${verse.text}"`,
      `— ${verse.reference} (${verse.language} · ${verse.version})`,
      reflectionNote.trim() ? `\n${reflectionNote.trim()}` : ''
    ].filter(Boolean);
    const fullBody = bodyParts.join('\n');

    setPublishingNotice(true);
    setStatusFeedback(null);
    try {
      const syncId = crypto.randomUUID();
      const token = getAuthToken();
      localStorage.setItem(`cm_notices_seeded_${tenant.id}`, '1');

      if (!isLocalSandbox && navigator.onLine) {
        const res = await fetchWithRetry('/api/notices', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({
            syncId,
            heading: cleanHeading,
            body: fullBody,
            bannerImage: '',
            attachments: [],
            taggedUsers: []
          })
        });
        const { data } = await parseJsonSafely<{ notice?: ChurchNotice; error?: string }>(res);
        if (!res.ok || !data?.notice) {
          throw new Error(data?.error || `Failed to publish to Church Notices (HTTP ${res.status})`);
        }
        setApplyingRemoteSync(true);
        try {
          const existing = await db.church_notices.where('syncId').equals(data.notice.syncId).first();
          await db.church_notices.put(
            existing?.id !== undefined ? { ...data.notice, id: existing.id } : data.notice
          );
        } finally {
          setApplyingRemoteSync(false);
        }
        broadcastWorkspaceSyncEvent(tenant.id, 'notice_created');
      } else {
        const now = new Date().toISOString();
        await db.church_notices.add({
          syncId,
          heading: cleanHeading,
          body: fullBody,
          bannerImage: '',
          attachments: [],
          taggedUsers: [],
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
      }

      const preview = fullBody.length > 110 ? `${fullBody.slice(0, 107)}...` : fullBody;
      void dispatchPushNotification({
        tenantId: tenant.id,
        title: `Church Notice: ${cleanHeading}`,
        body: `${user.fullName}: ${preview}`,
        category: 'notice',
        route: '/notices',
        tag: `notice-push-${tenant.id}-${syncId}`
      });

      const msg = `Shared "${verse.reference}" to Church Notices!`;
      setStatusFeedback({ type: 'success', text: msg });
      onSharedToNotices?.(msg);
      setTimeout(() => {
        onClose();
      }, 650);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not publish Verse of the Day to Church Notices.';
      setStatusFeedback({ type: 'error', text: msg });
    } finally {
      setPublishingNotice(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="verse-share-modal-title"
      className="fixed inset-0 z-[260] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
    >
      <div className="bg-midnight-900 border border-midnight-800 rounded-xl w-full max-w-lg shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="p-4 md:p-5 border-b border-midnight-800 bg-midnight-950/80 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Share2 className="w-4 h-4 text-gold-400 shrink-0" />
            <div className="min-w-0">
              <h3 id="verse-share-modal-title" className="text-sm font-bold text-white truncate">
                Share Verse of the Day
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                {verse.reference} · {verse.language} · {verse.version}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-midnight-800 transition cursor-pointer shrink-0"
            aria-label="Close share modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 md:p-5 space-y-4 overflow-y-auto">
          {/* Scripture Preview */}
          <div className="bg-midnight-950 border border-midnight-800 rounded-lg p-3.5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gold-400">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{verse.reference}</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-400 font-normal">
                {verse.language} · {verse.version}
              </span>
            </div>
            <p className="text-xs text-slate-200 italic leading-relaxed">
              &ldquo;{verse.text}&rdquo;
            </p>
          </div>

          {statusFeedback && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                statusFeedback.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-950/40 border-rose-500/30 text-rose-300'
              }`}
            >
              {statusFeedback.text}
            </div>
          )}

          {/* 1. In-App Share to Church Notices */}
          <div className="bg-midnight-950 border border-midnight-800 rounded-lg p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <Megaphone className="w-3.5 h-3.5 text-gold-400" />
                <span>Share In-App to Church Notices</span>
              </h4>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/notices');
                }}
                className="text-[11px] font-semibold text-gold-400 hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                Open Notices
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>

            {permissions.canWriteNotices ? (
              <div className="space-y-2">
                <input
                  type="text"
                  value={noticeHeading}
                  onChange={(e) => setNoticeHeading(e.target.value)}
                  maxLength={180}
                  placeholder="Notice heading..."
                  className="w-full bg-midnight-900 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-gold-500"
                />
                <textarea
                  rows={2}
                  value={reflectionNote}
                  onChange={(e) => setReflectionNote(e.target.value)}
                  placeholder="Optional devotional note or prayer point for the congregation..."
                  className="w-full bg-midnight-900 border border-midnight-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-gold-500 resize-none"
                />
                <button
                  type="button"
                  disabled={publishingNotice}
                  onClick={() => void handlePublishToNotices()}
                  className="w-full py-2 px-4 rounded-lg bg-gold-500 hover:bg-gold-400 text-midnight-950 text-xs font-bold inline-flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Megaphone className="w-3.5 h-3.5" />
                  <span>{publishingNotice ? 'Publishing to Notices...' : 'Publish Verse to Church Notices'}</span>
                </button>
              </div>
            ) : (
              <p className="text-xs text-slate-400 leading-relaxed">
                Publishing top-level notices is restricted to Admin, Secretary, or Finance Secretary roles. You can copy the verse below or share externally to social channels.
              </p>
            )}
          </div>

          {/* 2. External Social Share with Deep Link */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-300">Share Externally (Includes App Deep Link)</h4>
              <span className="text-[11px] text-slate-500 truncate max-w-[180px]" title={deepLink}>
                Returns to {verse.reference}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.share({
                        title: `Verse of the Day · ${verse.reference}`,
                        text: formattedShareText,
                        url: deepLink
                      });
                    } catch {
                      // User cancelled native share sheet
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-gold-500/50 text-xs font-semibold text-slate-200 transition cursor-pointer whitespace-nowrap"
                >
                  <Share2 className="w-3.5 h-3.5 text-gold-400" />
                  Device Share
                </button>
              )}

              <a
                href={`https://wa.me/?text=${encodedText}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-emerald-500/50 text-xs font-semibold text-slate-200 transition whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                WhatsApp
              </a>

              <a
                href={`https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}&quote=${encodedText}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-blue-500/50 text-xs font-semibold text-slate-200 transition whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
                Facebook
              </a>

              <a
                href={`https://twitter.com/intent/tweet?text=${encodedText}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-slate-500 text-xs font-semibold text-slate-200 transition whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5 text-slate-300" />
                X / Twitter
              </a>

              <a
                href={`https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-sky-500/50 text-xs font-semibold text-slate-200 transition whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5 text-sky-400" />
                Telegram
              </a>

              <a
                href={`mailto:?subject=${encodedTitle}&body=${encodedText}`}
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-amber-500/50 text-xs font-semibold text-slate-200 transition whitespace-nowrap"
              >
                <Mail className="w-3.5 h-3.5 text-amber-400" />
                Email
              </a>

              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(formattedShareText);
                    setCopiedText(true);
                    setTimeout(() => setCopiedText(false), 2000);
                  } catch {
                    setStatusFeedback({ type: 'error', text: 'Clipboard permission is blocked on this browser.' });
                  }
                }}
                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-midnight-950 border border-midnight-800 hover:border-gold-500/50 text-xs font-semibold text-slate-200 transition cursor-pointer col-span-2 sm:col-span-3 whitespace-nowrap"
              >
                {copiedText ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Copied Verse &amp; App Deep Link</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-400" />
                    <span>Copy Verse &amp; App Deep Link</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
