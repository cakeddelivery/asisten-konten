// Asiko's service worker: makes the dashboard installable as an app and shows push notifications.
// It does not cache pages: everything in Asiko is private and live, so it is always fetched from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let data = { title: 'Asiko', body: 'Ada kabar baru dari Asiko' };
  try { data = { ...data, ...(event.data ? event.data.json() : {}) }; } catch { /* a plain text push keeps the default */ }
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body, tag: data.tag || 'asko', renotify: true, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/dashboard' },
  }));
});
// Tapping a notification opens the page it is about, in an Asiko window that is already open when there is one.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/dashboard', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (open) { await open.focus(); return open.navigate(url).catch(() => undefined); }
    return self.clients.openWindow(url);
  })());
});
