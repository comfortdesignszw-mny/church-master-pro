export interface AppAlertItem {
  id: string;
  title: string;
  body: string;
  category: 'bible' | 'event' | 'birthday' | 'notice' | 'system';
  route: string;
  createdAt: string;
  read: boolean;
}

const SOUND_PREF_KEY = 'cm_notification_sound';
export const NOTIFICATIONS_EVENT = 'cm-notifications-updated';

function getStoreKey(tenantId?: string | null): string {
  return `cm_notifications_${tenantId || 'local'}`;
}

export function isNotificationSoundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setNotificationSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_PREF_KEY, enabled ? 'on' : 'off');
  } catch {
    // safe ignore
  }
}

export function playAlertSound(): void {
  if (!isNotificationSoundEnabled()) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const notes = [523.25, 659.25, 783.99]; // C5 - E5 - G5 chime
    const now = ctx.currentTime;

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);

      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.45);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.48);
    });

    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1200);
  } catch {
    // Audio playback blocked before user gesture
  }
}

export function loadNotifications(tenantId?: string | null): AppAlertItem[] {
  try {
    const raw = localStorage.getItem(getStoreKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveNotifications(tenantId: string | null | undefined, list: AppAlertItem[]): void {
  try {
    localStorage.setItem(getStoreKey(tenantId), JSON.stringify(list.slice(0, 50)));
    window.dispatchEvent(new CustomEvent(NOTIFICATIONS_EVENT));
  } catch {
    // safe ignore
  }
}

export function markNotificationRead(tenantId: string | null | undefined, id: string): void {
  const list = loadNotifications(tenantId);
  const updated = list.map(item => (item.id === id ? { ...item, read: true } : item));
  saveNotifications(tenantId, updated);
}

export function dismissNotification(tenantId: string | null | undefined, id: string): void {
  const list = loadNotifications(tenantId);
  const updated = list.filter(item => item.id !== id);
  saveNotifications(tenantId, updated);
}

export function markAllNotificationsRead(tenantId: string | null | undefined): void {
  const list = loadNotifications(tenantId);
  const updated = list.map(item => ({ ...item, read: true }));
  saveNotifications(tenantId, updated);
}

export function clearAllNotifications(tenantId: string | null | undefined): void {
  saveNotifications(tenantId, []);
}

export async function requestPushPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') {
    return 'granted';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export async function dispatchPushNotification(options: {
  tenantId?: string | null;
  title: string;
  body: string;
  category: AppAlertItem['category'];
  route: string;
  tag?: string;
  playSound?: boolean;
}): Promise<void> {
  const {
    tenantId,
    title,
    body,
    category,
    route,
    tag,
    playSound = true
  } = options;

  const existing = loadNotifications(tenantId);
  const alertId = tag || `${category}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // Avoid duplicate entries if identical tag already exists unread
  if (!tag || !existing.some(n => n.id === tag)) {
    const nextItem: AppAlertItem = {
      id: alertId,
      title,
      body,
      category,
      route,
      createdAt: new Date().toISOString(),
      read: false
    };
    saveNotifications(tenantId, [nextItem, ...existing]);
  }

  if (playSound) {
    playAlertSound();
  }

  if (typeof window === 'undefined' || !('Notification' in window)) return;

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await requestPushPermission().then(res => (res === 'unsupported' ? 'denied' : res));
  }
  if (permission !== 'granted') return;

  const notifOptions: NotificationOptions & { vibrate?: number[] } = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/favicon-32x32.png',
    tag: alertId,
    vibrate: [200, 100, 200],
    data: { route }
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, notifOptions);
        return;
      }
    }
  } catch {
    // Fallback to Notification constructor below
  }

  try {
    const n = new Notification(title, notifOptions);
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('cm-navigate-route', { detail: { route } }));
      n.close();
    };
  } catch {
    // Some browsers require serviceWorker.showNotification
  }
}
