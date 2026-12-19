import { productionQueue, type QueueItem } from './production-scheduler';
import { readConnectorStatus } from './connector-jobs';
import { forgetNotified, lastNotified, markNotified, notifyPush } from './push-notifications';
import type { Blocker } from './production-health';

// WHAT THE OWNER IS TOLD BY PUSH (phone / PC), checked every minute by the server:
// - a video held by its visual check: at once, then a reminder every 6 hours until it is approved;
// - a post that stopped, or a render that failed after credits were spent: once;
// - a video due within 2 hours while no connector has reported for 10 minutes (PC off): at most every 3 hours.
// A notice is never repeated by a check that runs again; once its cause is gone it is forgotten, so the same problem
// coming back later is told again.
export const HELD_REMINDER_MS = 6 * 3600_000;
const OFFLINE_REMINDER_MS = 3 * 3600_000;
const OFFLINE_AFTER_MS = 10 * 60_000;

export type Notice = { key: string; title: string; body: string; url: string; every?: number };
const short = (text: string | undefined) => (text ?? 'Video').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Video';

export function noticesFor(queue: QueueItem[], connector: { reportedAt: number } | undefined, now = Date.now()): Notice[] {
  const notices: Notice[] = [];
  for (const item of queue) {
    if (item.state === 'post_failed' && item.reason === 'qc_failed') notices.push({ key: `held:${item.draftId}`, every: HELD_REMINDER_MS,
      title: 'Video ditahan: tonton dulu', body: `${short(item.title)}: ${item.detail ?? 'karakter tidak konsisten'}. Buka Asiko lalu tekan Setujui & posting.`, url: '/dashboard?pc=1' });
    else if (item.state === 'post_failed' && (item.reason === 'cart_unavailable' || item.reason === 'shop_creator_disconnected')) notices.push({ key: `cart:${item.draftId}`,
      title: 'Video ditahan: keranjang kuning', body: `${short(item.title)} belum diposting karena keranjang kuning tidak bisa dipasang (${item.reason === 'cart_unavailable'
        ? 'ID produk TikTok Shop tidak ditemukan' : 'akun TikTok Shop tidak tersambung'}). Perbaiki; sesudah beres Asiko mempostingnya lagi otomatis.`, url: '/dashboard?pc=1' });
    else if (item.state === 'post_failed' && item.autoRetry?.owner) notices.push({ key: `post:${item.draftId}:${item.reason}`,
      title: 'Posting TikTok perlu keputusanmu', body: `${short(item.title)} belum tayang dan hasil postingnya tetap tidak pasti sesudah dicek ke TikTok. Periksa akunnya di Asiko.`, url: '/dashboard?pc=1' });
    else if (item.state === 'failed' && item.retry) notices.push({ key: `render:${item.draftId}`,
      title: 'Render video gagal', body: `${short(item.title)} gagal dibuat. Tekan Coba lagi di Asiko bila ingin merender ulang.`, url: '/dashboard?pc=1' });
  }
  const soon = queue.some(item => (item.state === 'queued' || item.state === 'not_queued' && item.reason === 'waiting_scheduler')
    && Date.parse(item.scheduledAt) - now < 2 * 3600_000 && Date.parse(item.scheduledAt) > now);
  if (soon && connector && now - connector.reportedAt > OFFLINE_AFTER_MS) notices.push({ key: 'pc-offline', every: OFFLINE_REMINDER_MS,
    title: 'Connector mati', body: 'Ada video yang jadwalnya kurang dari 2 jam lagi. Nyalakan Asiko Connector (PC atau VPS).', url: '/dashboard?pc=1' });
  return notices;
}

// Every other urgent production blocker (lib/production-health) that the notices above do not already cover:
// told at once and again every 3 hours until it is fixed.
export const URGENT_REMINDER_MS = 3 * 3600_000;
export function blockerNotices(blockers: Blocker[]): Notice[] {
  // A maintenance report (something repaired by itself) is told once; a problem again every 3 hours.
  return blockers.filter(item => item.push && (item.level === 'urgent' || item.notify)).map(item => ({ key: 'health:' + item.key, every: item.report ? undefined : URGENT_REMINDER_MS,
    title: (item.report ? '✅ ' : '⚠️ ') + item.title, body: item.body, url: item.href.startsWith('/') ? item.href : '/dashboard?pc=1' }));
}

// Sends what is due. Returns the notices sent (for tests and the log).
export async function runNotifier(now = Date.now(), send = notifyPush) {
  const queue = productionQueue(now);
  const { serverBlockers } = await import('./production-health-server');
  let blockers: Blocker[] = [];
  try { blockers = serverBlockers(now, { queue }); } catch { /* the queue notices still go out */ }
  const notices = [...noticesFor(queue, readConnectorStatus(now), now), ...blockerNotices(blockers)];
  const sent: Notice[] = [];
  for (const notice of notices) {
    const last = lastNotified(notice.key);
    if (last && (!notice.every || now - last.sent_at < notice.every)) continue;
    const result = await send(notice.title, notice.body, notice.key, notice.url);
    // Without push keys or a subscribed device nothing is recorded, so the notice goes out once a device subscribes.
    if (!result.configured || !result.sent) continue;
    markNotified(notice.key, now);
    sent.push(notice);
  }
  forgetNotified(notices.map(notice => notice.key));
  return sent;
}
