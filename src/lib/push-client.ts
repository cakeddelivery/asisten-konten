'use client';
// The browser side of Asiko's push notifications and app install (see public/asko-sw.js).

export type PushState = 'unsupported' | 'install_first' | 'denied' | 'off' | 'on' | 'no_server';
const ios = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export async function registerWorker() {
  if (!('serviceWorker' in navigator)) return undefined;
  return navigator.serviceWorker.register('/asko-sw.js', { scope: '/' }).catch(() => undefined);
}
const toKey = (base64: string) => {
  const padded = (base64 + '='.repeat((4 - base64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
};
async function serverKey() {
  const value = await fetch('/api/notifications/push', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).catch(() => undefined);
  return typeof value?.publicKey === 'string' ? value.publicKey as string : undefined;
}
async function save(subscription: PushSubscription) {
  const response = await fetch('/api/notifications/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(subscription.toJSON()) });
  if (!response.ok) throw new Error('subscription_not_saved');
}

export async function pushState(): Promise<PushState> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  // On an iPhone push exists only inside the app added to the home screen.
  if (!('PushManager' in window) || typeof Notification === 'undefined') return ios() && !standalone() ? 'install_first' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const registration = await registerWorker();
  const subscription = await registration?.pushManager.getSubscription().catch(() => null);
  return subscription && Notification.permission === 'granted' ? 'on' : 'off';
}

// Asked from a button (browsers only show the permission prompt after a tap).
export async function enablePush(): Promise<PushState> {
  const state = await pushState();
  if (state === 'unsupported' || state === 'install_first' || state === 'denied') return state;
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const registration = await registerWorker();
  const key = await serverKey();
  if (!registration || !key) return 'no_server';
  await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  // A subscription made with another server key (keys changed) cannot receive: replace it.
  if (subscription && subscription.options.applicationServerKey) {
    const current = new Uint8Array(subscription.options.applicationServerKey);
    const wanted = toKey(key);
    if (current.length !== wanted.length || current.some((byte, i) => byte !== wanted[i])) { await subscription.unsubscribe(); subscription = null; }
  }
  // The browser asks its push service (Google, Apple, Mozilla) for an address; a blocked network would hang here.
  subscription ??= await Promise.race([registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(key) }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('push_service_timeout')), 20_000))]);
  await save(subscription);
  return 'on';
}

export async function disablePush() {
  const registration = await registerWorker();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await fetch('/api/notifications/push', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: subscription.endpoint }) }).catch(() => undefined);
  await subscription.unsubscribe();
}

// Keeps an existing permission working: the subscription is re-sent so the server always has it (after a server move,
// or a browser that renewed it). Never asks for permission by itself.
export async function refreshPush() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  await enablePush().catch(() => undefined);
}

export type PushDevice = { name: string; status: string; at: number; mine: boolean };
async function myEndpoint() {
  const registration = await registerWorker();
  return (await registration?.pushManager.getSubscription().catch(() => null))?.endpoint;
}
// "Kirim tes": to this device only, so what the owner sees (or does not) is about the device in their hand.
export async function sendTestPush(): Promise<{ sent: boolean; status: string }> {
  const endpoint = await myEndpoint();
  const response = await fetch('/api/notifications/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ test: true, endpoint }) });
  const value = await response.json().catch(() => undefined) as { sent?: number; devices?: { status: string }[] } | undefined;
  return { sent: response.ok && !!value?.sent, status: value?.devices?.[0]?.status ?? (value ? 'none' : 'network') };
}
export async function pushDeviceList(): Promise<PushDevice[]> {
  const endpoint = await myEndpoint();
  const value = await fetch(`/api/notifications/push${endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : ''}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).catch(() => undefined);
  return Array.isArray(value?.list) ? value.list : [];
}
