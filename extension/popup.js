// ASIKO extension — reads which TikTok and Google Flow accounts are signed in to THIS browser (no passwords,
// nothing is sent anywhere by itself) and, after the owner presses the button, hands the session to the ASIKO server
// named in the popup (auto-detected from an open dashboard, or typed by hand). Without a server/token the sessions
// can also be copied as JSON for the connector's own files (manual mode).

const DASHBOARD_HOST = 'asistenkonten.my.id';
const $ = id => document.getElementById(id);

const tiktok = { cookie: null, handle: '', name: '' };
const google = { cookies: [], detected: false };

document.addEventListener('DOMContentLoaded', async () => {
  $('year').textContent = new Date().getFullYear();

  // ---- server + token: auto-detected from an open dashboard tab, else from storage, else typed by hand ----
  const stored = await chrome.storage.local.get(['asko_server', 'asko_token']);
  $('server').value = stored.asko_server || '';
  $('token').value = stored.asko_token || '';

  const tabs = await chrome.tabs.query({ url: '*://' + DASHBOARD_HOST + '/*' }).catch(() => []);
  if (tabs.length) {
    $('server').value = $('server').value || 'https://' + DASHBOARD_HOST;
    $('dash-status').textContent = 'Dashboard ASIKO aktif terdeteksi';
    $('dash-name').textContent = DASHBOARD_HOST;
  } else {
    $('dash-status').textContent = 'Dashboard tidak terbuka (mode manual)';
  }

  function notLoggedIn(kind, message) {
    $(kind + '-badge').textContent = 'Belum login';
    $(kind + '-badge').className = 'badge yellow';
    $(kind + '-desc').textContent = message;
    $('card-' + kind).className = 'card';
    $('link-' + kind).classList.remove('hidden');
  }

  // ---- TikTok: the session cookie of tiktok.com says who is signed in ----
  async function detectTikTok() {
    try {
      const cookie = await chrome.cookies.get({ url: 'https://www.tiktok.com', name: 'sessionid' });
      if (!cookie?.value) return notLoggedIn('tiktok', 'Buka tiktok.com dan login terlebih dahulu.');
      tiktok.cookie = cookie.value;
      try {
        const data = await (await fetch('https://www.tiktok.com/passport/web/account/info/', { credentials: 'include' })).json();
        const user = data?.data ?? {};
        tiktok.handle = user.username ? '@' + user.username : '';
        tiktok.name = user.screen_name || user.username || 'Akun TikTok';
        if (user.avatar_url) $('tiktok-avatar').src = user.avatar_url;
      } catch { /* the cookie alone is enough */ }
      $('tiktok-badge').textContent = 'Siap disinkronkan';
      $('tiktok-badge').className = 'badge green';
      $('tiktok-desc').textContent = tiktok.handle ? `${tiktok.handle} (${tiktok.name})` : 'Sesi TikTok terdeteksi';
      $('card-tiktok').className = 'card ready';
      $('link-tiktok').classList.add('hidden');
    } catch { notLoggedIn('tiktok', 'Gagal memeriksa sesi TikTok.'); }
  }

  // ---- Google Flow: Google's sign-in cookies of the browser (flow.google.com uses them) ----
  async function detectGoogle() {
    try {
      const all = await chrome.cookies.getAll({ domain: 'google.com' });
      const names = new Set(['SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PAPISID', '__Secure-3PAPISID']);
      const auth = all.filter(c => names.has(c.name));
      if (!auth.length) return notLoggedIn('google', 'Buka flow.google.com dan login dengan akun Google.');
      google.cookies = all.map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path || '/' }));
      google.detected = true;
      $('google-badge').textContent = 'Siap disinkronkan';
      $('google-badge').className = 'badge green';
      $('google-desc').textContent = `${auth.length} cookie login Google terdeteksi`;
      $('card-google').className = 'card ready';
    } catch { notLoggedIn('google', 'Gagal memeriksa sesi Google.'); }
  }

  await Promise.all([detectTikTok(), detectGoogle()]);

  function showError(message) { $('error').textContent = message; $('error').classList.remove('hidden'); }

  $('link-tiktok').onclick = event => { event.preventDefault(); chrome.tabs.create({ url: 'https://www.tiktok.com/login' }); };
  $('link-google').onclick = event => { event.preventDefault(); chrome.tabs.create({ url: 'https://labs.google/fx/tools/flow' }); };

  await wireActions();
});

// ---- the two buttons: send to the server, or copy as JSON ----
async function wireActions() {
  const $ = id => document.getElementById(id);
  $('sync').onclick = async () => {
    $('error').classList.add('hidden');
    $('success').classList.add('hidden');
    const server = $('server').value.trim().replace(/\/$/, '');
    const token = $('token').value.trim();
    if (!/^https?:\/\//.test(server)) return showError('Alamat server tidak valid (harus diawali http:// atau https://).');
    if (!token) return showError('Token belum ada. Buka dashboard ASIKO di tab lain, atau isi token connector (asikoc_...) secara manual.');
    chrome.storage.local.set({ asko_server: server, asko_token: token });
    $('sync').disabled = true; $('sync-text').textContent = 'Mengirim...';
    try {
      const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token };
      const results = [];
      if (tiktok.cookie) {
        const response = await fetch(server + '/api/integrations/browser-session', { method: 'POST', headers, body: JSON.stringify({ kind: 'tiktok', sessionid: tiktok.cookie, handle: tiktok.handle, name: tiktok.name }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error('TikTok: ' + (data.error || data.code || 'HTTP ' + response.status));
        results.push('TikTok ' + (tiktok.handle || tiktok.name) + ' terhubung');
      }
      if (google.detected) {
        const response = await fetch(server + '/api/integrations/browser-session', { method: 'POST', headers, body: JSON.stringify({ kind: 'google', cookies: google.cookies }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error('Google Flow: ' + (data.error || data.code || 'HTTP ' + response.status));
        results.push('Google Flow terhubung');
      }
      if (!results.length) throw new Error('Tidak ada akun yang login di browser ini.');
      $('success-text').textContent = results.join(' • ');
      $('success').classList.remove('hidden');
    } catch (error) { showError(error.message); }
    $('sync').disabled = false; $('sync-text').textContent = 'Hubungkan ke ASIKO (1 klik)';
  };

  $('copy').onclick = async () => {
    const payload = { at: new Date().toISOString(),
      tiktok: tiktok.cookie ? { sessionid: tiktok.cookie, handle: tiktok.handle, name: tiktok.name } : null,
      google: google.detected ? { cookies: google.cookies } : null };
    if (!payload.tiktok && !payload.google) return showError('Tidak ada sesi yang bisa disalin: login TikTok atau Google Flow dulu.');
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      $('success-text').textContent = 'JSON session tersalin ke clipboard.';
      $('success').classList.remove('hidden'); $('error').classList.add('hidden');
    } catch { showError('Clipboard tidak tersedia di halaman ini.'); }
  };

  function showError(message) { $('error').textContent = message; $('error').classList.remove('hidden'); }
}