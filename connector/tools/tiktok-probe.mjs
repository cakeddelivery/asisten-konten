// Survey of the TikTok Studio upload page, so posting with the yellow cart (product link) can be automated on exactly
// the page TikTok shows this account. It NEVER posts: it opens the page, optionally picks a sample video so the
// caption/product/privacy form appears, opens the "add link" dialog, records what is on screen, and closes it.
//
//   node tools/tiktok-probe.mjs                      open TikTok Studio in Asiko's own Chrome window and survey it
//   node tools/tiktok-probe.mjs --video <file.mp4>   also pick that video, so the full posting form can be surveyed
//   On a Linux VPS desktop (VNC): DISPLAY=:1 node tools/tiktok-probe.mjs --profile-dir ~/.config/google-chrome
//
// First run: a Chrome window opens on TikTok. Log in there once (the login is kept in that window's own profile).
// The survey is saved to the connector folder (Windows %LOCALAPPDATA%\AsKO\connector, Linux ~/.asiko/connector) as tiktok-probe.json; send that file to whoever maintains Asiko.
// It holds page structure only (labels, buttons, field names), not cookies, passwords or messages.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readRenderSettings } from "../flow-renderer.mjs";
import { connectorHome, chromePath } from "../platform.mjs";

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : undefined; };
const root = connectorHome();
const port = Number(option("port") ?? 9500);
// --profile-dir uses an existing Chrome profile (e.g. the one already signed in to Flow on a VPS desktop).
const profileDir = option("profile-dir") ?? join(root, "chrome-profiles", option("id") ?? "tiktok-1");
// --url replaces the page (for testing the survey against a local copy).
const UPLOAD = option("url") ?? "https://www.tiktok.com/tiktokstudio/upload";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = text => console.log(text);

const chrome = () => chromePath();
const tabs = () => fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => undefined);

// One CDP session on a tab.
function session(tab) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let next = 1;
  return new Promise((resolve, reject) => {
    ws.onerror = () => reject(Error("cdp_unreachable"));
    ws.onopen = () => resolve({
      call(method, params = {}) {
        const id = next++;
        return new Promise((ok, fail) => {
          const timer = setTimeout(() => fail(Error("cdp_timeout " + method)), 60_000);
          ws.addEventListener("message", function onMessage(event) {
            const message = JSON.parse(event.data);
            if (message.id !== id) return;
            clearTimeout(timer); ws.removeEventListener("message", onMessage);
            message.error ? fail(Error(message.error.message)) : ok(message.result);
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      async eval(expression) {
        const { result, exceptionDetails } = await this.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw Error(exceptionDetails.exception?.description?.split("\n")[0] ?? "page_error");
        return result?.value;
      },
      close() { ws.close(); },
    });
  });
}

// What is on the page: fields, buttons, dialogs and anything about links, products, privacy, schedule or AI labels.
const SURVEY = `(() => {
  const text = e => (e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const describe = e => ({ tag: e.tagName.toLowerCase(), text: text(e), role: e.getAttribute('role'), aria: e.getAttribute('aria-label'),
    e2e: e.getAttribute('data-e2e') || e.getAttribute('data-tt'), placeholder: e.getAttribute('placeholder'), type: e.getAttribute('type'),
    accept: e.getAttribute('accept'), editable: e.isContentEditable || undefined, disabled: e.disabled || e.getAttribute('aria-disabled') || undefined,
    cls: (typeof e.className === 'string' ? e.className : '').split(/\\s+/).filter(c => !/^(css|e)[a-z0-9-]{4,}$/i.test(c)).slice(0, 4).join(' ') || undefined });
  const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const unique = list => { const seen = new Set(); return list.filter(item => { const key = JSON.stringify(item); if (seen.has(key)) return false; seen.add(key); return true; }); };
  const topic = /link|tautan|produk|product|keranjang|showcase|etalase|jadwal|schedule|privasi|privacy|siapa|who can|ai[- ]?generated|konten ai|ai-generated|posting|post|unggah|upload|deskripsi|description|caption|sampul|cover|lokasi|location|draf|draft|izin|allow/i;
  return {
    url: location.href, title: document.title, lang: document.documentElement.lang,
    loggedIn: !/\\/login/.test(location.pathname) && !document.querySelector('[data-e2e=top-login-button]'),
    fileInputs: [...document.querySelectorAll('input[type=file]')].map(describe),
    editors: [...document.querySelectorAll('[contenteditable=true],textarea,input[type=text]')].filter(visible).map(describe),
    buttons: unique([...document.querySelectorAll('button,[role=button],[role=switch],[role=checkbox],[role=radio],[role=combobox],[role=tab],select')].filter(visible).map(describe)).slice(0, 150),
    topical: unique([...document.querySelectorAll('body *')].filter(e => visible(e) && e.children.length <= 3 && topic.test(text(e)) && text(e).length < 100).map(describe)).slice(0, 150),
    dialogs: [...document.querySelectorAll('[role=dialog],[aria-modal=true]')].filter(visible).map(d => ({ ...describe(d), text: text(d).slice(0, 400),
      buttons: unique([...d.querySelectorAll('button,[role=button],[role=tab],[role=radio],[role=checkbox],input')].filter(visible).map(describe)).slice(0, 60) })),
    e2e: unique([...document.querySelectorAll('[data-e2e]')].filter(visible).map(e => e.getAttribute('data-e2e'))).slice(0, 200),
  };
})()`;

// The newest clip in Flow's output folder, as a sample video when --video is not given.
async function sampleVideo() {
  if (option("video")) return option("video");
  const settings = await readRenderSettings(join(root, "renderer.json")).catch(() => ({}));
  const found = [];
  const walk = dir => { try { for (const name of readdirSync(dir)) { const full = join(dir, name); const info = statSync(full);
    if (info.isDirectory()) walk(full); else if (/\.mp4$/i.test(name)) found.push({ full, time: info.mtimeMs }); } } catch { /* unreadable folder */ } };
  if (settings.output) walk(settings.output);
  return found.sort((a, b) => b.time - a.time)[0]?.full;
}

async function main() {
  if (!(await tabs())) {
    const exe = chrome();
    if (!exe) throw Error("Google Chrome tidak ditemukan. Set ASKO_CHROME_PATH ke chrome.exe.");
    log(`Membuka Chrome Asiko untuk TikTok (profil ${profileDir}, port ${port})…`);
    spawn(exe, ["--user-data-dir=" + profileDir, "--remote-debugging-port=" + port, "--no-first-run", "--no-default-browser-check",
      "--window-position=60,60", "--window-size=1200,900", UPLOAD], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    for (let i = 0; i < 30 && !(await tabs()); i++) await sleep(1000);
  }
  let list = await tabs();
  let tab = list?.find(item => item.type === "page" && (/tiktok\.com/.test(item.url) || item.url.startsWith(UPLOAD)));
  if (!tab) {
    await fetch(`http://127.0.0.1:${port}/json/new?${UPLOAD}`, { method: "PUT" }).catch(() => {});
    await sleep(3000);
    list = await tabs();
    tab = list?.find(item => item.type === "page" && (/tiktok\.com/.test(item.url) || item.url.startsWith(UPLOAD)));
  }
  if (!tab) throw Error("Tab TikTok tidak terbuka.");
  const cdp = await session(tab);
  try {
    await cdp.call("Page.enable");
    await cdp.call("Page.navigate", { url: UPLOAD });
    // Waits for the person to log in, up to 10 minutes.
    let page;
    for (let i = 0; i < 120; i++) {
      await sleep(5000);
      page = await cdp.eval(`({ url: location.href, ready: !!document.querySelector('input[type=file]') })`).catch(() => undefined);
      if (page?.ready) break;
      if (i === 0 || i % 6 === 0) log("Menunggu halaman upload TikTok Studio… Bila diminta, login TikTok di jendela Chrome yang terbuka (cukup sekali).");
      if (page && !page.url.startsWith(UPLOAD.split("?")[0]) && !/tiktokstudio\/upload/.test(page.url) && !/login|passport|signup/.test(page.url)) await cdp.call("Page.navigate", { url: UPLOAD }).catch(() => {});
    }
    if (!page?.ready) throw Error("Halaman upload belum siap dalam 10 menit (belum login?).");
    const result = { at: new Date().toISOString(), before: await cdp.eval(SURVEY) };
    log("Halaman upload terbaca.");

    const video = await sampleVideo();
    if (video && existsSync(video)) {
      log(`Memilih video contoh (tidak diposting): ${video}`);
      await cdp.call("DOM.enable");
      const { root } = await cdp.call("DOM.getDocument", { depth: 1 });
      const { nodeId } = await cdp.call("DOM.querySelector", { nodeId: root.nodeId, selector: "input[type=file]" });
      await cdp.call("DOM.setFileInputFiles", { nodeId, files: [video] });
      await sleep(25_000);
      result.form = await cdp.eval(SURVEY);
      // Opens the "add link" dialog (if there is one), records it, then closes it again with Escape.
      const opened = await cdp.eval(`(() => { const b = [...document.querySelectorAll('button,[role=button]')].find(e => /^(\\+\\s*)?(tambahkan tautan|tambah tautan|add link|link|tautan)$/i.test((e.innerText || e.getAttribute('aria-label') || '').trim())); if (!b) return false; b.click(); return true; })()`);
      if (opened) {
        await sleep(4000);
        result.linkDialog = await cdp.eval(SURVEY);
        const product = await cdp.eval(`(() => { const b = [...document.querySelectorAll('[role=dialog] *,[aria-modal=true] *')].find(e => e.children.length <= 2 && /^(produk|products?)$/i.test((e.innerText || '').trim())); if (!b) return false; b.click(); return true; })()`);
        if (product) { await sleep(4000); result.productStep = await cdp.eval(SURVEY); }
        for (let i = 0; i < 3; i++) { await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await sleep(800); }
      }
      log("Formulir posting terbaca. Video contoh TIDAK diposting; tab bisa ditutup (TikTok mungkin menanyakan apakah ingin membuang perubahan: pilih buang).");
    } else log("Tidak ada video contoh. Jalankan lagi dengan --video <file.mp4> supaya formulir posting lengkap ikut terbaca.");

    const out = join(root, "tiktok-probe.json");
    writeFileSync(out, JSON.stringify(result, null, 1));
    log(`\nSelesai. Hasil survei: ${out}`);
    log(`Ringkasan: login=${result.before.loggedIn} · form=${!!result.form} · dialog tautan=${!!result.linkDialog} · langkah produk=${!!result.productStep}`);
  } finally { cdp.close(); }
}

main().catch(error => { console.error("GAGAL: " + error.message); process.exit(1); });
