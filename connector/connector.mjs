import http from "node:http";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { loadProfiles, saveProfiles } from "./profiles-store.mjs";
import { refreshAtOf } from "./flow-refresh.mjs";
import { candidateMatchesSlot, chooseAccount, chooseSlotAccount, slotConstraintOf } from "./account-pick.mjs";
import { homedir, hostname } from "node:os";
import { dirname, join, isAbsolute } from "node:path";
import { spawn } from "node:child_process";
import { createWorker, readWorkerSettings } from "./connector-worker.mjs";
import { createRenderer, readRenderSettings } from "./flow-renderer.mjs";
import { enterPost, exitPost, isPosting, isRendering } from "./connector-worker.mjs";
import { postToTikTok, probeUploadPage, readTikTokAccount } from "./tiktok-poster.mjs";
import { MAINTENANCE_EVERY_MS, bundleVersion, createMaintenance, freeBytes, gb, removeOld, selfUpdate } from "./maintenance.mjs";
import { fileURLToPath } from "node:url";
import { rm, writeFile } from "node:fs/promises";
import { createScreen, isControlling } from "./remote-screen.mjs";
import { createGeminiRelay } from "./gemini-relay.mjs";
import { createProductGrab } from "./product-grab.mjs";
// Several Google accounts live in ONE Chrome window (the user signs in to each of them once); this module moves
// the window from account to account, so a few windows can serve many accounts.
import { authUserOf, closeGateTabs, closeOverlays, discoverAccounts, flowTabs, lastOpen, mergeScannedAccounts, openFirstProject, readActiveAccount, signInPending, switchAccount } from "./flow-accounts.mjs";
import { connectorHome, chromePath, stopChrome } from "./platform.mjs";
import { createResourceGuard, readResources, resourceGuardConfig } from "./resource-guard.mjs";

const port = Number(process.env.ASKO_CONNECTOR_PORT || 8787);
// How many Google account slots one Flow window is scanned for. Google numbers the accounts of a window /u/0/, /u/1/,
// ...; a window with many accounts needs more than the historical 30, while a larger number costs a longer scan.
const FLOW_ACCOUNT_SCAN_LIMIT = Math.min(100, Math.max(1, Number(process.env.ASKO_FLOW_ACCOUNT_LIMIT || 30) || 30));
const root = connectorHome();
const file = join(root, "profiles.json");
mkdirSync(root, {recursive:true});
let profiles = loadProfiles(file);
const save = () => saveProfiles(file, profiles);
const send = (res, status, data) => { res.writeHead(status, {"content-type":"application/json","cache-control":"no-store"}); res.end(JSON.stringify(data)); };
const read = req => new Promise((resolve, reject) => { const chunks=[]; req.on("data", c => chunks.push(c)); req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch { reject(Error("invalid_json")); } }); });
const chrome = () => chromePath();
// Where the Flow window sits. On the owner's PC: small, in the bottom-right corner of the main screen. On a server
// desktop (VNC) the screen is smaller, so a window at x=1300 would lie outside it: Chrome then marks the tab hidden and
// Flow stops responding. There it opens at the top-left. ASKO_CHROME_WINDOW="x,y,width,height" overrides both.
function windowArgs() {
  const custom = /^(\d+),(\d+),(\d+),(\d+)$/.exec(process.env.ASKO_CHROME_WINDOW ?? "");
  const [x, y, w, h] = custom ? custom.slice(1) : process.platform === "win32" ? ["1300", "60", "600", "900"] : ["0", "0", "1280", "860"];
  return ["--window-position=" + x + "," + y, "--window-size=" + w + "," + h];
}
// A profile may point at an existing Chrome profile directory (e.g. the Flow pilot sessions), so no new sign-in is needed.
function profileDir(p) { return p.profileDir ? p.profileDir : join(root,"chrome-profiles",p.id); }
async function open(profile) {
  const exe=chrome(); if(!exe) throw Error("chrome_not_found");
  const dir=profileDir(profile); mkdirSync(dir,{recursive:true});
  if(!profile.cdpPort) profile.cdpPort=9400+profiles.findIndex(x=>x.id===profile.id);
  // Reuse the existing managed browser. This guarantees one window and one active Flow tab per profile.
  try {
    const response=await fetch(`http://127.0.0.1:${profile.cdpPort}/json/version`,{signal:AbortSignal.timeout(700)});
    if(response.ok){ profile.status="OPEN"; profile.lastSeen=new Date().toISOString(); save(); return false; }
  } catch { /* start it below */ }
  profile.status="OPEN"; profile.lastSeen=new Date().toISOString(); save();
  // Google numbers the accounts of a window afresh in every browser session (/u/2/ was one account yesterday and
  // another one after a restart), so the remembered list is void once Chrome starts again: it is read again below.
  profile.accounts = []; profile.account = undefined; save();
  // NOT minimized and NOT off-screen: Chrome marks a tab `document.hidden` when its window is minimized or lies
  // outside every monitor, and Flow then ignores every click and key and never renders its asset list, so the pilot
  // waits for a list that cannot appear (seen 2026-11-27: every render ended in "waiting for Asset list"). The
  // window is kept small in the bottom-right corner of the main screen instead: on screen, out of the way.
  // Chrome's own messages go to chrome-<profile>.log next to the connector's data, so a Chrome that will not start
  // (no screen, a blocked sandbox) says why. ASKO_CHROME_ARGS adds switches, e.g. "--no-sandbox" on a server whose
  // system blocks Chrome's sandbox.
  const logFile = join(root, "chrome-" + profile.id + ".log");
  const out = openSync(logFile, "a");
  const extra = (process.env.ASKO_CHROME_ARGS ?? "").split(/\s+/).filter(arg => /^--[\w-]+(=[^\s]*)?$/.test(arg));
  const child=spawn(exe,["--user-data-dir="+dir,"--remote-debugging-port="+profile.cdpPort,"--no-first-run","--no-default-browser-check",...windowArgs(),...extra,"https://flow.google.com/?hl=en"],{detached:true,stdio:["ignore",out,out],windowsHide:true});
  child.unref(); closeSync(out);
  // Only reported as open once Chrome answers on its debugging port.
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const up = await fetch(`http://127.0.0.1:${profile.cdpPort}/json/version`, { signal: AbortSignal.timeout(700) }).then(r => r.ok, () => false);
    if (up) return true;
    if (child.exitCode !== null) break;
  }
  profile.status = "DISCONNECTED"; save();
  const tail = (() => { try { return readFileSync(logFile, "utf8").split("\n").filter(line => line && !/dbus|fontconfig|gtk/i.test(line)).slice(-3).join(" | "); } catch { return ""; } })();
  throw Error("chrome_not_started" + (tail ? ": " + tail.slice(0, 300) : ""));
}
// The accounts of a window: [{ authUser, account, credits, refresh, refreshKind }]. A profile saved before windows
// held several accounts has no list, so it is treated as holding the one account it already reported.
const accountsOf = p => Array.isArray(p.accounts) && p.accounts.length ? p.accounts : (p.account ? [{ authUser: authUserOf(p.lastUrl) ?? 0, account: p.account, credits: p.credits ?? 0, refresh: p.creditRefresh ?? null, refreshKind: p.creditRefreshKind ?? null }] : []);
// Every account that can pay for `credits`, across every running window, richest first. A window whose Chrome is
// not running cannot be used, however many accounts were remembered for it.
// Accounts whose Flow page was not ready to render (signed out meanwhile, no project could be opened) are left out
// for a while, so the next job goes to another account instead of failing on the same one again and again.
const resting = new Map();
const restKey = (profile, account) => `${profile.id}:${account.authUser ?? account.account ?? ""}`;
const machineName = () => process.env.ASKO_MACHINE_NAME || hostname();
const windowReady = p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED" && p.status !== "NEEDS_LOGIN";
const isResting = candidate => (resting.get(restKey(candidate.profile, candidate)) ?? 0) > Date.now();
// An account that can be tried right now: its window runs and is signed in, it is not resting after a
// flow_not_ready/usage-limit, and its Flow page is not an age/consent gate (its credits are unusable until
// its owner verifies the account in the Flow window).
const accountReady = candidate => windowReady(candidate.profile) && !isResting(candidate) && candidate.gate !== "AGE_RESTRICTED";
const allCandidates = () => profiles.flatMap(p => accountsOf(p).filter(a => a.account).map(a => ({ profile: p, ...a })));
// Legacy pool candidates (no slot constraint on the job): richest first. An account whose balance has not
// been read yet (just scanned, or never shown) is still tried, after the ones known to afford the job:
// chooseAccount reads its balance live before trusting it, and the renderer checks Flow's own balance
// before spending anything.
function candidates(credits) {
  return allCandidates()
    .filter(accountReady)
    .filter(a => a.credits === null || a.credits === undefined || (typeof a.credits === "number" && a.credits >= credits))
    .sort((a, b) => (typeof b.credits === "number" ? b.credits : -1) - (typeof a.credits === "number" ? a.credits : -1));
}
// Puts a window on an account and confirms that account is really showing, before a job is rendered there.
async function useAccount(profile, account) {
  if (!Number.isInteger(account?.authUser)) return false;
  const known = (profile.accounts ?? []).find(a => a.authUser === account.authUser);
  try {
    const state = await switchAccount(profile.cdpPort, account.authUser, account.account);
    if (known) { delete known.problem; if (Number.isFinite(state?.credits)) known.credits = state.credits; }
    return true;
  }
  catch (error) {
    // Why this account could not be used is shown in the dashboard (e.g. signed out of this Chrome window).
    if (known) known.problem = String(error.message).slice(0, 60);
    // Google's age gate ("You must be 18 or older") blocks the account for good until its owner verifies it in the
    // Flow window, so the account is remembered as unusable instead of being tried for every job.
    if (error.message === "account_age_restricted") {
      const known = (profile.accounts ?? []).find(a => a.authUser === account.authUser);
      if (known) { known.gate = "AGE_RESTRICTED"; save(); }
      profile.lastError = `age_restricted:${account.account}`;
    }
    return false;
  }
}
// The account a job WOULD be rendered on. It answers that question only: it never moves a window (GET /pick).
function pick(credits) { const best = candidates(credits)[0]; return best ? { ...best.profile, account: best.account, credits: best.credits, authUser: best.authUser } : undefined; }
// The account a job IS rendered on: the first that can pay, whose window is moved onto that account. They are
// tried in order, so one that cannot be reached (signed out meanwhile, Chrome closed) never blocks the rest.
//
// Slot jobs (review PR #59, Tinggi 3/4): the fallback the user approved is "only when the active account's
// balance is not enough" — nothing else. So the active account must be detected on THIS machine, in the
// bound window (slotMachine/slotProfileRef), ready (not resting, no age gate, signed in), and its LIVE
// balance must be proven below the job's credits before any fallback is tried. Not detected, resting,
// gated, needing login, unreachable, showing another account, or an unreadable balance all park the job
// as not_ready with a charged:0 attestation instead of moving it to a fallback. A fallback candidate must
// likewise match its own machine/profileRef binding.
async function takeAccount(credits, job) {
  const deps = {
    use: candidate => useAccount(candidate.profile, candidate),
    readLive: candidate => readActiveAccount(candidate.profile.cdpPort),
    remember: (candidate, balance) => {
      const known = accountsOf(candidate.profile).find(a => a.authUser === candidate.authUser);
      if (known) known.credits = balance;
      if (candidate.profile.account === candidate.account) candidate.profile.credits = balance;
      save();
    },
  };
  const shape = found => ({ ...found.profile, account: found.account, credits: found.credits,
    authUser: found.authUser, slotId: found.slotId, usedFallback: found.usedFallback === true });
  const constraint = slotConstraintOf(job);
  if (!constraint) {
    const found = await chooseAccount(candidates(credits), credits, deps);
    return found ? shape(found) : undefined;
  }
  const readyFor = slot => allCandidates()
    .filter(candidate => candidateMatchesSlot(candidate, slot, machineName()))
    .filter(accountReady);
  const result = await chooseSlotAccount(constraint, credits, { readyFor, ...deps });
  if (result.found) return shape(result.found);
  // Nothing was spent: park the job for the user's decision, with the explicit charged:0 attestation
  // the worker requires before it will park a job.
  throw Object.assign(new Error(result.wait), { fail: true, wait: true, charged: 0 });
}

// Flow's newer pages do not show the balance to the panel reader ("kredit belum terbaca" for every account), so it
// is asked of the pilot instead: at most once every 20 minutes per account, never during a render or a post.
const pilotReads = new Map();
const PILOT_READ_MS = 20 * 60_000;
async function pilotBalance(profile) {
  try {
    if (!renderer.settings.pilot || isRendering() || isPosting()) return undefined;
    return await Promise.race([renderer.balance(profile), new Promise(resolve => setTimeout(resolve, 45_000))]);
  } catch { return undefined; }
}
// SIGNED OUT: an account that was signed in to a window and is no longer, so the owner's phone is told (see
// statusPayload `signedOut`). A Flow account counts once two scans in a row missed it (one scan can miss an account
// whose page did not load); it is forgotten 3 days after it was last seen, as it may have been removed on purpose.
const FLOW_FORGET_MS = 3 * 24 * 3600_000;
function noteFlowAccounts(profile) {
  const now = Date.now();
  const seen = profile.flowSeen && typeof profile.flowSeen === "object" ? profile.flowSeen : {};
  const found = new Set((profile.accounts ?? []).map(a => String(a.account ?? "").toLowerCase()).filter(Boolean));
  for (const email of found) seen[email] = { at: new Date(now).toISOString(), missed: 0 };
  for (const [email, entry] of Object.entries(seen)) {
    if (found.has(email)) continue;
    if (now - Date.parse(entry.at) > FLOW_FORGET_MS) { delete seen[email]; continue; }
    seen[email] = { ...entry, missed: (entry.missed ?? 0) + 1, outSince: entry.outSince ?? new Date(now).toISOString() };
  }
  profile.flowSeen = seen;
  save();
}
function signedOutList() {
  return profiles.flatMap(p => [
    ...Object.entries(p.flowSeen ?? {}).filter(([, entry]) => (entry.missed ?? 0) >= 2)
      .map(([account, entry]) => ({ kind: "flow", profileId: p.id, account, since: entry.outSince ?? entry.at })),
    ...(p.tiktok?.loggedIn === false && p.tiktok.lastUsername ? [{ kind: "tiktok", profileId: p.id, account: p.tiktok.lastUsername, since: p.tiktok.outSince ?? p.tiktok.checkedAt }] : []),
  ]);
}
async function inspect(profile) {
  try {
    const port = profile.cdpPort;
    // A gate tab (age/consent) in this window would be picked by the pilot in place of the real Flow tab.
    if (await closeGateTabs(port)) save();
    // Not signed in yet, or signing in right now (Flow's /about page, Google's sign-in pages): no tab is opened or
    // moved, so the person typing their email and password in the VNC window is never interrupted.
    if (!(await flowTabs(port)).length && await signInPending(port)) { profile.status = "NEEDS_LOGIN"; profile.credits = null; profile.lastSeen = new Date().toISOString(); return; }
    // Chrome may be running on a fresh window with no Flow tab yet: open one, as the old inspector did.
    if (!(await flowTabs(port)).length) {
      await fetch(`http://127.0.0.1:${port}/json/new?https://flow.google.com/?hl=en`, { method: "PUT", signal: AbortSignal.timeout(3000) }).catch(() => {});
      for (let i = 0; i < 20 && !(await flowTabs(port)).length; i++) await new Promise(r => setTimeout(r, 500));
      if (!(await flowTabs(port)).length) { profile.status = "DISCONNECTED"; profile.credits = null; return; }
    }
    // The list of a window's accounts is read once, when it is not known yet: the scan opens each account's
    // address in turn, which takes a while, so it is not repeated every cycle. Afterwards only the active
    // account's balance is refreshed, which is quick and leaves the window where it is.
    if (!Array.isArray(profile.accounts) || !profile.accounts.length) {
      profile.accounts = mergeScannedAccounts(profile.accounts, await discoverAccounts(port, { limit: FLOW_ACCOUNT_SCAN_LIMIT, balance: () => pilotBalance(profile) }));
      noteFlowAccounts(profile);
      if (!profile.accounts.length) { profile.status = "NO_ACCOUNT_BUTTON"; return; }
      profile.account = profile.accounts[0].account;
    }
    const active = await readActiveAccount(port);
    const s = active ?? {};
    if (s.account && !Number.isFinite(s.credits) && (pilotReads.get(profile.id + "|" + s.account) ?? 0) < Date.now() - PILOT_READ_MS) {
      pilotReads.set(profile.id + "|" + s.account, Date.now());
      const credits = await pilotBalance(profile);
      if (Number.isFinite(credits)) s.credits = credits;
    }
    profile.lastUrl = s.href ?? null;
    profile.status = s.state ?? "UNKNOWN";
    profile.credits = s.credits ?? null;
    profile.creditRefresh = s.refresh ?? null;
    profile.creditRefreshKind = s.refreshKind ?? null;
    // The active account may be one that was not the first in the list.
    if (s.account) profile.account = s.account;
    // Refresh the balance of whichever account the window is on.
    if (s.account && Array.isArray(profile.accounts)) {
      const known = profile.accounts.find(a => a.account === s.account);
      if (known) Object.assign(known, { credits: s.credits ?? known.credits, refresh: s.refresh ?? known.refresh, refreshKind: s.refreshKind ?? known.refreshKind });
    }
    profile.lastSeen = new Date().toISOString();
  } catch { profile.status = "DISCONNECTED"; profile.credits = null; }
}

// Profiles are inspected one at a time: each check opens Flow's account panel, and overlapping checks on one
// tab would read each other's panel. A check can take several seconds (waiting for the panel), so requests
// never wait for it: they return the last known values and the check runs in the background.
const REFRESH_MS = Number(process.env.ASKO_CONNECTOR_REFRESH_MS || 15000);
let cycle = null, lastCycle = 0;
function refresh() {
  // Never open the account panel while a render is in progress (it shares the Flow tab with the pilot), nor while
  // a video is being posted in the same window.
  // Nor while the owner works in the window from the dashboard ("Layar connector"): the account panel would cover
  // the page they are signing in on.
  // Nor while the maintenance agent checks Flow: an account scan moves the Flow tab through every account's address
  // and puts it back on the home page, so the check saw the project it had just opened vanish (seen 2026-12-06:
  // "proyek Flow sudah dibuka tapi Flow belum menganggapnya siap", tab back on flow.google.com/u/7/).
  if (isRendering() || isPosting() || isControlling() || maintenanceBusy) return null;
  if (cycle) return cycle;
  if (Date.now() - lastCycle < REFRESH_MS) return null;
  cycle = (async () => {
    try { for (const p of profiles) await inspect(p); save(); } finally { cycle = null; lastCycle = Date.now(); }
  })();
  return cycle;
}
function kick() { refresh(); return profiles; }
// "Pindai akun Flow" pressed in the dashboard's screen page, right after signing in to another Google account there:
// runs even while the owner holds the window, but never during a render or a post.
// A rescan starts from an empty account list, but the useful metadata of accounts that are still signed in is kept by
// inspect()/mergeScannedAccounts: balances and refill times that the new scan cannot read yet are not thrown away.
function clearAccounts() { for (const p of profiles) p.accounts = []; }
async function scanNow() {
  if (isRendering() || isPosting()) throw Error("Sedang merender atau memposting");
  if (cycle) await cycle.catch(() => {});
  lastScan = Date.now();
  clearAccounts();
  cycle = (async () => { try { for (const p of profiles) await inspect(p); save(); } finally { cycle = null; lastCycle = Date.now(); } })();
  await cycle;
  await worker.report();
}

// The Google accounts signed in to each Flow window are found by themselves: once shortly after the connector starts
// (that is, when the PC is switched on), every hour, and right after the owner finishes with the window in "Layar
// connector" (where accounts are signed in), never while a video is rendering. A new account signed in to the
// window, or one signed out, shows up with its balance without anyone pressing "Pindai akun".
const RESCAN_MS = Number(process.env.ASKO_CONNECTOR_RESCAN_MS || 3600_000);
let lastScan = 0;
async function rescan() {
  if (isRendering() || isPosting() || isControlling() || maintenanceBusy || cycle) return false;
  lastScan = Date.now();
  lastCycle = 0;
  clearAccounts();
  const run = refresh();
  if (run) await run.catch(() => {});
  return true;
}
// Scans the windows once the owner has finished in "Layar connector"; waits for a render or a post to end first.
function afterRelease(tries = 0) {
  setTimeout(() => {
    (async () => {
      if (cycle) await cycle.catch(() => {});
      if (!(await rescan()) && tries < 20) return afterRelease(tries + 1);
      // The TikTok sign-in is read again too: the owner may have just signed in (or verified) there.
      await checkTikTok().catch(() => {});
      await worker.report().catch(() => {});
    })().catch(() => {});
  }, tries ? 30_000 : 2_000).unref();
}
setTimeout(function scanLoop() {
  const due = !lastScan || Date.now() - lastScan >= RESCAN_MS;
  (due ? rescan() : Promise.resolve(false)).catch(() => {}).finally(() => setTimeout(scanLoop, due && !lastScan ? 60_000 : 5 * 60_000).unref());
}, 45_000).unref();
// The TikTok account signed in to each window, so Asiko can post to it there (TikTok Studio, see tiktok-poster.mjs).
// Read shortly after start, every hour and right after the owner leaves "Layar connector", never during a render or
// a post. A sign-out is seen within the hour and the owner's phone is told (statusPayload `signedOut`). profiles.json may name the account
// by hand (`tiktokUsername`) when it cannot be read; ASKO_TIKTOK_USERNAME does the same for the first window.
const TIKTOK_CHECK_MS = Number(process.env.ASKO_TIKTOK_CHECK_MS || 3600_000);
async function checkTikTok(force = false) {
  for (const [index, p] of profiles.entries()) {
    if (typeof p.cdpPort !== "number" || p.status === "DISCONNECTED" || isRendering() || isPosting() || (isControlling() && !force)) continue;
    const manual = p.tiktokUsername || (index === 0 ? process.env.ASKO_TIKTOK_USERNAME : undefined);
    // Holds the window like a post does, so no render starts while a TikTok tab is in front of Flow's.
    enterPost();
    const read = await readTikTokAccount(p.cdpPort).catch(() => ({ loggedIn: null })).finally(() => { exitPost(); return activateFlow(p.cdpPort); });
    const username = read.username ?? (read.loggedIn !== false && manual ? String(manual).replace(/^@/, "") : undefined);
    const before = p.tiktok?.username ?? p.tiktok?.lastUsername;
    const out = !username && read.loggedIn === false;
    p.tiktok = { loggedIn: username ? true : read.loggedIn, username, displayName: read.displayName, checkedAt: new Date().toISOString(),
      // Who was signed in before it signed out (or TikTok asked to verify again), so the owner is told which account.
      ...(out && before ? { lastUsername: before, outSince: p.tiktok?.outSince ?? new Date().toISOString() } : {}) };
    if (username) console.log(`TikTok di jendela ${p.id}: @${username}`);
  }
  save();
}
setTimeout(function tiktokLoop() {
  checkTikTok().catch(() => {}).finally(() => setTimeout(tiktokLoop, TIKTOK_CHECK_MS).unref());
}, 90_000).unref();
const tiktokWindows = () => profiles.filter(p => typeof p.cdpPort === "number" && p.tiktok?.username && p.tiktok.loggedIn !== false && p.status !== "DISCONNECTED");
// Posts one claimed video in the window of its TikTok account, then puts Flow's tab in front again.
async function postVideo(job, bytes, cover) {
  adaptTried.clear();
  const profile = tiktokWindows().find(p => p.tiktok.username.toLowerCase() === String(job.username).toLowerCase());
  if (!profile) throw Object.assign(new Error("tiktok_window_missing"), { retry: true });
  const dir = join(root, "posts"); mkdirSync(dir, { recursive: true });
  const videoPath = join(dir, job.id + ".mp4");
  await writeFile(videoPath, bytes);
  // The product photo for the video's cover (TikTok Studio "Edit cover" → upload).
  const coverPath = cover ? join(dir, job.id + "-cover." + (/png/.test(cover.mime) ? "png" : /webp/.test(cover.mime) ? "webp" : "jpg")) : undefined;
  if (coverPath) await writeFile(coverPath, cover.bytes);
  // `scheduleAt`: the server asks for the post to be scheduled in TikTok Studio for that time (TikTok publishes it).
  const scheduleAt = Number.isFinite(job.scheduleAt) && job.scheduleAt > Date.now() ? job.scheduleAt : undefined;
  console.log(`${scheduleAt ? "Menjadwalkan di TikTok" : "Memposting ke TikTok"} @${profile.tiktok.username}: ${job.title ?? job.id}${scheduleAt ? " untuk " + new Date(scheduleAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) + " WIB" : ""}`);
  try {
    const result = await postToTikTok({ port: profile.cdpPort, videoPath, caption: job.caption, privacy: job.privacy, product: job.product, scheduleAt, coverPath,
      jobId: job.id, debugDir: join(root, "post-debug"), log: line => console.log(line), locate, learned: learnedSteps, onAdapt: adaptNote });
    // Whatever TikTok changed is handled now: earlier failures of its steps are over.
    maintenance.resolve("tiktok:");
    console.log(result?.scheduled ? `Terjadwal di TikTok @${profile.tiktok.username}` : `Terposting di @${profile.tiktok.username}${result?.url ? ": " + result.url : ""}`);
    return result;
  } catch (error) {
    console.error(`Posting gagal (${error?.step ?? "?"}): ${error?.message}`);
    // A step whose element TikTok moved and that could not be found again (adaptNote already told the ones it tried).
    const code = String(error?.message ?? "");
    if ((/^ui_changed_/.test(code) && !adaptTried.has(error?.step)) || code === "ai_label_not_set") maintenance.note({ id: "tiktok:" + (error?.step ?? "post"), label: "Tampilan TikTok Studio",
      state: "failed", note: `TikTok mengubah tampilan ${stepName(error?.step)} dan Asiko belum bisa menemukannya, jadi posting berhenti di langkah ini. Video dicoba lagi otomatis; bila tetap gagal, connector perlu diperbarui (laporkan ke pengembang Asiko).` });
    adaptTried.clear();
    if (error?.message === "tiktok_login_required") { profile.tiktok = { ...profile.tiktok, loggedIn: false, lastUsername: profile.tiktok?.username, outSince: new Date().toISOString() }; save(); }
    throw error;
  } finally {
    await rm(videoPath, { force: true }).catch(() => {});
    if (coverPath) await rm(coverPath, { force: true }).catch(() => {});
    await activateFlow(profile.cdpPort);
  }
}
// Flow only works in the tab that is in front (a hidden tab ignores clicks), so it is put back in front.
async function activateFlow(port) {
  const flow = await flowTabs(port).catch(() => []);
  if (flow[0]?.tab?.id) await fetch(`http://127.0.0.1:${port}/json/activate/${flow[0].tab.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
}

function pageHtml() {
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={READY:'Siap',NEEDS_LOGIN:'Perlu login',DISCONNECTED:'Chrome tidak berjalan',NO_ACCOUNT_BUTTON:'Tombol akun tidak ditemukan',NO_CREDIT_LINK:'Saldo tidak terbaca'};
  const rows=profiles.flatMap(p=>{const as=accountsOf(p); if(!as.length)return [`<tr><td>${esc(p.id)}</td><td>${esc(labels[p.status]??p.status)}</td><td colspan="3">Belum ada akun terbaca</td></tr>`]; return as.map((x,i)=>`<tr>${i?'':`<td rowspan="${as.length}">${esc(p.id)}<br><small>${esc(labels[p.status]??p.status??'')}</small></td>`}<td>${esc(x.account)}</td><td>${x.credits??'—'}</td><td>${x.refresh?esc(x.refresh):''}</td><td><button data-open="${esc(p.id)}" data-user="${Number.isInteger(x.authUser)?x.authUser:''}">Pakai akun ini</button></td></tr>`)}).join('');
  return `<!doctype html><html lang="id"><meta charset="utf-8"><title>AsKO Connector</title><style>body{font:15px system-ui;max-width:900px;margin:32px auto}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #ddd}button,input{padding:7px;font:inherit}#msg{margin-left:8px}</style><h1>AsKO Local Connector</h1><p>Satu window Chrome dapat melayani banyak akun Flow. Pilih akun untuk mengganti akun di tab Flow yang sama.</p><table><tr><th>Window</th><th>Akun</th><th>Kredit</th><th>Refresh</th><th></th></tr>${rows||'<tr><td colspan="5">Belum ada profil</td></tr>'}</table><p><button id="refresh">Periksa sekarang</button> <button id="scan">Pindai akun</button> <span id="msg" role="status"></span></p><form id="add"><input name="id" placeholder="id-window" pattern="[A-Za-z0-9_-]{1,40}" required><input name="email" type="email" placeholder="label email" required><button>Tambah window</button></form><script>const msg=t=>document.getElementById('msg').textContent=t;async function poll(){const r=await fetch('/profiles');if(!r.ok){msg('Connector error HTTP '+r.status);return}const x=await r.json();if(x.some(p=>(p.accounts??[]).length===0))location.reload()}document.getElementById('refresh').onclick=()=>{msg('Memeriksa…');void poll()};document.getElementById('scan').onclick=async()=>{msg('Memindai akun…');try{const r=await fetch('/scan',{method:'POST'});if(!r.ok)throw Error('HTTP '+r.status);msg('Pemindaian selesai.');location.reload()}catch(e){msg('Pemindaian gagal: '+e.message)}};document.getElementById('add').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);const r=await fetch('/profiles',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:f.get('id'),email:f.get('email')})});if(!r.ok){msg('Gagal menambah window: HTTP '+r.status);return}location.reload()};document.querySelectorAll('[data-open]').forEach(b=>b.onclick=async()=>{b.disabled=true;msg('Mengganti akun Flow…');try{const r=await fetch('/profiles/'+encodeURIComponent(b.dataset.open)+'/open?authUser='+encodeURIComponent(b.dataset.user),{method:'POST'});const data=await r.json();if(!r.ok)throw Error(data.code||('HTTP '+r.status));msg('Tab Flow sekarang memakai '+data.account+'. Tidak ada tab/window baru.')}catch(e){msg('Gagal mengganti akun: '+e.message);b.disabled=false}});poll();</script></html>`;
}

// The job worker takes an account that can pay for the job and moves that account's window onto it.
// ASKO_WORKER_LIMIT=N stops the worker after N delivered videos (a test that must not spend more credits).
// What the connector reports about itself: GET /status here, and the same report sent to the AsKO server by the
// worker, so a dashboard served from another machine (a VPS) can show whether Flow is ready.
// Resource guard (connector/resource-guard.mjs): refreshed on a timer so
// canClaim/postAccounts stay synchronous. A held machine takes no NEW
// render/post work; work already running is never killed by the guard.
// Snapshots expire: a refresh that keeps failing no longer keeps the last
// snapshot forever — after the max age the guard holds new work fail-safe
// with an explicit stale reason, until the machine can be read again.
const resourceGuard = createResourceGuard({ enabled: resourceGuardConfig().enabled });
async function refreshResources() {
  const openWindows = profiles.filter(p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED").length;
  const activeWindows = (isRendering() ? 1 : 0) + (isPosting() ? 1 : 0);
  try {
    const next = await readResources({ root, openWindows, activeWindows,
      wasHeld: resourceGuard.wasHeldForHysteresis() });
    return resourceGuard.update(next);
  } catch {
    return resourceGuard.current();
  }
}
void refreshResources();
setInterval(() => { void refreshResources(); }, 15_000).unref();
const resourceHeld = () => resourceGuard.held();

function statusPayload() {
  return { ok: true, online: true, machine: machineName(),
    resources: resourceGuard.current(),
    profiles: profiles.map(p => ({ id: p.id, status: p.status, credits: p.credits, account: p.account, lastSeen: p.lastSeen,
      accounts: Array.isArray(p.accounts) ? p.accounts.map(a => ({ ...a, refreshAt: refreshAtOf(a.refresh, a.refreshKind) })) : p.accounts })),
    // TikTok accounts signed in to this machine's windows: Asiko posts to them here (only the public username).
    tiktok: tiktokWindows().map(p => ({ profileId: p.id, username: p.tiktok.username, displayName: p.tiktok.displayName })),
    // Accounts that were signed in to a window and are no longer (Flow: missed by two scans; TikTok: signed out).
    signedOut: signedOutList(),
    // This connector can show its window in the dashboard ("Layar connector").
    screen: true,
    // The maintenance agent's last run and its recent repairs and failures (maintenance.mjs), shown on the Beranda.
    maintenance: maintenance.report(),
    worker: { running: worker.state.running, configured: !!startupWorkerSettings.server, renderer: !!renderer.settings.pilot,
      busy: isRendering(), posting: isPosting(), controlling: isControlling(), lastError: worker.state.lastError, handled: worker.state.handled, failed: worker.state.failed, posted: worker.state.posted } };
}
// Renders on the chosen account; when that account's Flow page is not ready (checked before any credit is spent),
// the account rests for 30 minutes and the next account that can pay is tried.
// A Flow window whose Chrome no longer answers on its debugging port (seen 2026-12-05: "connectOverCDP: Timeout
// 30000ms … retrieving websocket") is started again, at most once every 10 minutes per window. Nothing was generated
// yet, so nothing was paid; the server queues the video again by itself (flow_unreachable).
const restarted = new Map();
const answers = port => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) }).then(r => r.ok, () => false);
async function reviveWindow(profile, force = false) {
  const owner = profiles.find(p => p.id === profile.id);
  if (!owner || !force && (restarted.get(owner.id) ?? 0) > Date.now() - 10 * 60_000) return false;
  restarted.set(owner.id, Date.now());
  console.log(`Chrome jendela Flow ${owner.id} tidak menjawab; dinyalakan ulang.`);
  await stopChrome(profileDir(owner)).catch(() => false);
  await new Promise(resolve => setTimeout(resolve, 2000));
  await open(owner).catch(error => console.log("Chrome gagal dinyalakan ulang: " + error.message));
  rescan().catch(() => {});
  return true;
}
async function renderJob(job, profile) {
  let current = profile;
  for (let tries = 0; ; tries++) {
    try {
      // An account panel or menu left open over Flow hides the page's buttons from the pilot: closed first.
      await closeOverlays(current.cdpPort).catch(() => false);
      const result = await renderer.render(job, current);
      // Which photos Flow got as references (a pilot that could not take them rendered without them).
      if (result?.references) console.log(`[render] ${job.id.slice(0, 8)} referensi ke Flow: foto karakter ${result.references.character ? "ya" : "tidak"}, foto produk ${result.references.product ? "ya" : "tidak"}, foto background ${result.references.background ? "ya" : "tidak"}`);
      // A finished video proves Flow works in this window: an earlier "Flow not ready" from the maintenance agent is over.
      maintenance.resolve("flow:", `Flow di jendela ${current.id} bisa dipakai: video baru saja berhasil dirender.`);
      flowFailed = false;
      // Which Flow account paid, and the Flow project the clips are in, so the dashboard can link straight to them.
      const projectUrl = await flowTabs(current.cdpPort).then(tabs => tabs[0]?.tab?.url ?? null).catch(() => null);
      if (result && !Array.isArray(result)) result.billing = { ...(result.billing ?? {}), account: current.account ?? null, projectUrl,
        ...(current.slotId ? { usedSlotId: current.slotId, usedAccountRef: current.account ?? null,
          usedFallback: current.usedFallback === true } : {}) };
      // The balance Flow showed after the render is the account's newest figure.
      const after = result && !Array.isArray(result) ? result.billing?.balanceAfter : undefined;
      if (Number.isFinite(after)) {
        const owner = profiles.find(p => p.id === current.id);
        const known = (owner?.accounts ?? []).find(a => a.authUser === current.authUser);
        if (known) known.credits = after;
        if (owner && owner.account === current.account) owner.credits = after;
        save();
      }
      // A retake of a rejected shot (Review kuliner) goes to the same account and Flow project.
      if (result && !Array.isArray(result)) Object.defineProperty(result, "renderedOn", { value: current, enumerable: false });
      return result;
    }
    catch (error) {
      if (error?.message === "flow_unreachable") {
        // Busy for a moment: one more try on the same window. Not answering at all: restart its Chrome, and leave
        // the video to the server's next round (the accounts of a restarted window are read again first).
        if (tries === 0 && await answers(current.cdpPort)) { await new Promise(resolve => setTimeout(resolve, 5000)); continue; }
        await reviveWindow(current);
        throw error;
      }
      // Google's usage limit on this account (nothing was charged): the account rests until its credits refill (or
      // 6 hours when that time is not known) and the next account that can pay makes the video right away.
      const limited = error?.message === "flow_usage_limit";
      if (error?.message !== "flow_not_ready" && !limited) throw error;
      const owner = profiles.find(p => p.id === current.id);
      const known = (owner?.accounts ?? []).find(a => a.authUser === current.authUser);
      const refill = limited ? Date.parse(refreshAtOf(known?.refresh, known?.refreshKind) ?? "") : NaN;
      resting.set(restKey(current, current), limited ? (Number.isFinite(refill) && refill > Date.now() ? refill : Date.now() + 6 * 3600_000) : Date.now() + 30 * 60_000);
      if (known) known.problem = limited ? "flow_usage_limit" : "flow_not_ready";
      if (slotConstraintOf(job)) {
        // Slot job: flow_not_ready / usage limit is NOT the approved fallback case (only a proven
        // insufficient active balance is), so the job never moves to another account here. Both errors
        // are raised before any credit is spent; if billing says otherwise, the error travels as a
        // terminal failure with its billing instead of parking a charged job to render again.
        const charged = Number.isFinite(error?.charged) ? error.charged
          : Number.isFinite(error?.billing?.charged) ? error.billing.charged : undefined;
        if (charged !== undefined && charged !== 0) throw error;
        if (error?.billing && charged === undefined) throw error;
        console.log(limited ? `Akun Flow ${current.account ?? current.id} mencapai batas pemakaian Google; video slot menunggu, tidak pindah akun.` : `Akun Flow ${current.account ?? current.id} belum siap (login/proyek); video slot menunggu, tidak pindah akun.`);
        throw Object.assign(new Error("active_flow_slot_not_ready"),
          { fail: true, wait: true, charged: 0, ...(error?.billing ? { billing: error.billing } : {}) });
      }
      if (tries >= 3) throw error;
      console.log(limited ? `Akun Flow ${current.account ?? current.id} mencapai batas pemakaian Google; mencoba akun lain.` : `Akun Flow ${current.account ?? current.id} belum siap (login/proyek); mencoba akun lain.`);
      const next = await takeAccount(Number(job.credits ?? 0), job).catch(error2 => {
        if (error2?.wait) throw error2;
        return undefined;
      });
      if (!next) throw error;
      current = next;
    }
  }
}
// A character picture for the Karakter page: any ready account will do, since Flow charges 0 credits for images.
async function drawCharacter(prompt) {
  for (let tries = 0; tries < 4; tries++) {
    const profile = await takeAccount(0).catch(() => undefined);
    if (!profile) throw Object.assign(new Error("no_profile"), { fail: true });
    try { return await renderer.renderImage(prompt, profile); }
    catch (error) {
      if (error?.message !== "flow_not_ready") throw error;
      resting.set(restKey(profile, profile), Date.now() + 30 * 60_000);
    }
  }
  throw Object.assign(new Error("flow_not_ready"), { fail: true });
}
// ---------- THE MAINTENANCE AGENT (maintenance.mjs) ----------
// Checks and repairs while nothing renders or posts: every 30 minutes, and soon after a step failed because TikTok or
// Flow changed, or a window stopped answering. Renders and posts wait while it works (canClaim, postAccounts).
const appDir = dirname(fileURLToPath(import.meta.url));
let maintenanceBusy = false;
let restartAfterUpdate = false;
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitAnswer(port, ms = 45_000) { for (const until = Date.now() + ms; Date.now() < until; await settle(3000)) if (await answers(port)) return true; return false; }
const serverAuth = () => String(screenSettings.password ?? "").startsWith("asikoc_") ? "Bearer " + screenSettings.password : "Basic " + Buffer.from("owner:" + (screenSettings.password ?? "")).toString("base64");
// Only the Linux service updates itself: systemd starts the new version after the old one exits.
const autoUpdate = process.platform === "linux" && !!process.env.INVOCATION_ID && process.env.ASKO_AUTO_UPDATE !== "0";
let lastTikTokProbe = 0, lastFlowCheck = 0, flowFailed = false;
// Steps of a TikTok post as the owner knows them.
const STEP_NAMES = { open: "halaman TikTok Studio", upload: "kolom unggah video", processing: "tanda video selesai diproses", caption: "kolom caption",
  privacy: "pilihan siapa yang bisa menonton", privacy_option: "pilihan siapa yang bisa menonton", add_link: "tombol Add link (keranjang kuning)",
  product_search: "kolom cari produk", product_next: "tombol Next di daftar produk", product_add: "tombol Add produk", schedule_option: "pilihan Schedule",
  ai_label: "tombol AI-generated content", post: "tombol Post" };
const stepName = step => STEP_NAMES[step] ?? `langkah “${step ?? "?"}”`;
// Elements of TikTok Studio found again after a change (tiktok-poster.mjs ADAPT), kept for the next posts.
const learnedFile = join(root, "tiktok-learned.json");
let learnedSteps = {};
try { learnedSteps = JSON.parse(readFileSync(learnedFile, "utf8")) ?? {}; } catch { learnedSteps = {}; }
const adaptTried = new Set();
// Gemini (on the Asiko server) says where an element is on a screenshot; tiktok-poster checks the answer itself.
async function locate({ step, want, labels, image }) {
  if (!screenSettings.server) return { reason: "no_server" };
  const response = await fetch(screenSettings.server.replace(/\/$/, "") + "/api/connector/locate", { method: "POST", redirect: "error", signal: AbortSignal.timeout(90_000),
    headers: { "content-type": "application/json", authorization: serverAuth() }, body: JSON.stringify({ step, want, labels, image: image.toString("base64") }) });
  return response.ok ? response.json() : { reason: "http_" + response.status };
}
async function adaptNote(result) {
  adaptTried.add(result.step);
  if (result.ok) {
    await writeFile(learnedFile, JSON.stringify(learnedSteps)).catch(() => {});
    maintenance.note({ id: "tiktok:" + result.step, label: "Tampilan TikTok Studio", state: "adapted",
      note: `TikTok mengubah tampilan ${stepName(result.step)}. Asiko menemukannya lagi (tulisan “${String(result.text ?? "").slice(0, 40)}”) dan memakainya mulai sekarang. Tidak perlu tindakan.` });
  } else maintenance.note({ id: "tiktok:" + result.step, label: "Tampilan TikTok Studio", state: "failed",
    note: `TikTok mengubah tampilan ${stepName(result.step)} dan Asiko belum bisa menemukannya, jadi posting berhenti di langkah ini. Video dicoba lagi otomatis; bila tetap gagal, connector perlu diperbarui (laporkan ke pengembang Asiko).` +
      (/gemini/.test(String(result.reason)) ? " Gemini belum tersambung di Asiko, jadi pencarian otomatis tidak bisa dipakai." : "") });
}
const maintenanceChecks = [
  { id: "chrome", label: "Jendela Chrome connector", run: async () => {
    const list = profiles.filter(p => typeof p.cdpPort === "number" && (process.env.ASKO_OPEN_PROFILES_ON_START === "1" || p.status !== "DISCONNECTED"));
    if (!list.length) return null;
    const dead = [];
    for (const p of list) if (!await answers(p.cdpPort)) dead.push(p);
    if (!dead.length) return { state: "ok", note: `${list.length} jendela menjawab.` };
    const back = [], still = [];
    for (const p of dead) { await reviveWindow(p, true); (await waitAnswer(p.cdpPort) ? back : still).push(p.id); }
    return still.length ? { state: "failed", note: `Jendela ${still.join(", ")} mati dan tidak bisa dinyalakan ulang, jadi render dan posting di jendela itu berhenti. Mulai ulang VPS/PC, lalu periksa di Lihat layar.` }
      : { state: "repaired", note: `Jendela ${back.join(", ")} sempat mati dan sudah dinyalakan ulang otomatis.` };
  } },
  { id: "tiktok", label: "Halaman upload TikTok Studio", run: async trigger => {
    if (!trigger.includes("tiktok") && Date.now() - lastTikTokProbe < 6 * 3600_000) return null;
    const windows = tiktokWindows();
    if (!windows.length) return null;
    lastTikTokProbe = Date.now();
    const out = [];
    for (const p of windows) {
      const who = "@" + p.tiktok.username;
      const probe = async () => { try { return await probeUploadPage(p.cdpPort); } catch (error) { return { error: String(error?.message ?? error).slice(0, 60) }; } finally { await activateFlow(p.cdpPort); } };
      let seen = await probe();
      if (seen?.login !== false && !seen?.upload && !seen?.captcha) { await settle(5000); seen = await probe(); }
      const id = "tiktok-page:" + p.tiktok.username.toLowerCase();
      if (seen?.login === false) continue; // told already as a signed-out account
      if (seen?.captcha) out.push({ id, state: "failed", note: `TikTok meminta verifikasi (puzzle/captcha) di jendela ${who}, jadi posting tertahan. Buka Lihat layar → TikTok lalu selesaikan verifikasinya.` });
      else if (seen?.error) out.push({ id, state: "failed", note: `Halaman upload TikTok Studio ${who} tidak bisa dibuka (${seen.error}). Periksa jendela Chrome di Lihat layar.` });
      else if (!seen?.upload) out.push({ id, state: "failed", note: `TikTok mengubah halaman upload: kolom unggah video untuk ${who} tidak ditemukan, jadi video tidak bisa diposting. Connector perlu diperbarui (laporkan ke pengembang Asiko).` });
      else out.push({ id, state: "ok", note: `Halaman upload ${who} bisa dipakai.` });
    }
    return out;
  } },
  { id: "flow", label: "Google Flow", run: async trigger => {
    if (!renderer.settings.pilot) return null;
    // While Flow failed, it is checked again at every run (30 minutes), so a fixed window shows as fixed soon.
    if (!trigger.includes("flow") && !flowFailed && Date.now() - lastFlowCheck < 3 * 3600_000) return null;
    lastFlowCheck = Date.now();
    const out = [];
    for (const p of profiles.filter(item => typeof item.cdpPort === "number" && item.status !== "DISCONNECTED")) {
      const id = "flow:" + p.id;
      let seen = await renderer.check(p);
      // Between renders the Flow tab often rests on the account's home page, outside a project: that is normal (a
      // render opens a project first, for free), so a project is opened here too before anything is reported.
      // A project page is still loading right after it opens (Flow builds it after the page itself has loaded), so
      // Flow is asked again a few times before anything is reported.
      let opened;
      if (!seen.ok && seen.code === "flow_not_ready") {
        opened = await openFirstProject(p.cdpPort, undefined).catch(() => false);
        for (let i = 0; i < 4; i++) {
          await settle(5000);
          seen = await renderer.check(p);
          if (seen.ok || seen.code !== "flow_not_ready") break;
        }
      }
      if (!seen.ok && seen.code === "flow_unreachable") {
        await reviveWindow(p, true);
        await waitAnswer(p.cdpPort);
        await settle(15_000);
        seen = await renderer.check(p);
        out.push(seen.ok ? { id, state: "repaired", note: `Flow di jendela ${p.id} tidak menjawab; Chrome-nya dinyalakan ulang otomatis dan Flow siap lagi.` }
          : { id, state: "failed", note: `Flow di jendela ${p.id} tetap tidak bisa dipakai setelah Chrome-nya dinyalakan ulang (${seen.code}), jadi video tidak bisa dirender di jendela ini. Buka Lihat layar → Flow; bila Google mengubah tampilan Flow, robot Flow perlu diperbarui.` });
      } else if (!seen.ok && seen.code === "flow_not_ready") {
        // What Flow showed, so the owner (and the developer) know which part is missing.
        const tab = (await flowTabs(p.cdpPort).catch(() => []))[0]?.tab.url ?? "tidak ada tab Flow";
        const trace = opened === undefined ? "" : ` Langkah: ${lastOpen.steps.join(" → ").slice(0, 160)}.`;
        const why = seen.signedIn === false ? "Flow tidak membaca akun Google yang login"
          : seen.inProject === false ? (opened ? "proyek Flow sudah dibuka tapi Flow belum menganggapnya siap" : "proyek Flow tidak bisa dibuka") : "Flow belum siap";
        out.push({ id, state: "failed", note: `Flow di jendela ${p.id} belum bisa dipakai: ${why} (tab: ${String(tab).replace(/^https:\/\//, "").slice(0, 70)}). Buka Lihat layar → Flow: pastikan akun Google masih login dan sebuah proyek terbuka.${trace}` });
      }
      else if (!seen.ok) out.push({ id, state: "failed", note: `Flow di jendela ${p.id} belum bisa dipakai (${seen.code}).` });
      else out.push({ id, state: "ok", note: `Flow di jendela ${p.id} siap${Number.isFinite(seen.credits) ? ` (${seen.credits} kredit)` : ""}.` });
    }
    flowFailed = out.some(item => item.state === "failed");
    return out;
  } },
  { id: "disk", label: "Ruang disk connector", run: async () => {
    // Files of a post or a reference left behind by an interruption.
    await removeOld([join(root, "posts"), join(root, "product-refs")], 24 * 3600_000);
    const free = await freeBytes(root);
    if (free >= 2e9) return { state: "ok", note: `${gb(free)} kosong.` };
    await removeOld([join(root, "post-debug")], 0);
    const after = await freeBytes(root);
    if (after >= 1e9) return { state: "repaired", note: `Ruang disk tinggal ${gb(free)}; file sementara lama dihapus, sekarang ${gb(after)} kosong.` };
    return { state: "failed", note: `Ruang disk tinggal ${gb(after)}, jadi video baru bisa gagal disimpan. Hapus file besar di ${process.platform === "win32" ? "PC" : "VPS"}.` };
  } },
  { id: "update", label: "Versi connector", run: async () => {
    if (!autoUpdate || !screenSettings.server) return null;
    const server = screenSettings.server.replace(/\/$/, "");
    const answer = await fetch(server + "/api/connector/bundle?version=1", { headers: { authorization: serverAuth() }, redirect: "error", signal: AbortSignal.timeout(20_000) })
      .then(response => response.ok ? response.json() : null).catch(() => null);
    if (!answer?.version) return null;
    const mine = bundleVersion(appDir);
    if (mine === answer.version) return { state: "ok", note: `Versi ${mine}, sama dengan server.` };
    try {
      const version = await selfUpdate({ appDir, server, auth: serverAuth(), log: line => console.log(line) });
      await writeFile(join(root, "update.json"), JSON.stringify({ from: mine, to: version, at: new Date().toISOString() }));
      restartAfterUpdate = true;
      return { state: "repaired", note: `Connector diperbarui otomatis (versi ${mine} → ${version}) dengan perbaikan terbaru dari server, lalu dimulai ulang.` };
    } catch (error) {
      return { state: "failed", note: `Pembaruan otomatis connector gagal (${String(error?.message ?? error).slice(0, 120)}). Connector lama tetap berjalan; jalankan perintah update connector di VPS.` };
    }
  } },
];
const maintenance = createMaintenance({ checks: maintenanceChecks, file: join(root, "maintenance.json"), log: line => console.log(line) });
// After a self-update: was the new version really started?
try {
  const done = JSON.parse(readFileSync(join(root, "update.json"), "utf8"));
  await rm(join(root, "update.json"), { force: true });
  if (done?.to && bundleVersion(appDir) !== done.to) maintenance.note({ id: "update", label: "Versi connector", state: "failed",
    note: `Pembaruan connector ke versi ${done.to} tidak terpasang. Jalankan perintah update connector di VPS.` });
} catch { /* no update was waiting */ }
const triggers = new Set();
let seenError = null;
async function runMaintenance() {
  const trigger = triggers.size ? [...triggers].join("+") : "jadwal";
  triggers.clear();
  maintenanceBusy = true;
  // A window check or account scan already under way finishes first, so it never moves the Flow tab mid-check.
  if (cycle) await cycle.catch(() => {});
  try { await maintenance.run(trigger); }
  catch (error) { console.error("Perawatan berhenti: " + error?.message); }
  finally { maintenanceBusy = false; }
  // The new version starts as soon as this one exits (systemd: Restart=always).
  if (restartAfterUpdate) setTimeout(() => process.exit(0), 3000);
}
if (process.env.ASKO_MAINTENANCE !== "0") setInterval(() => {
  // A step that failed because a page changed or a window stopped answering: checked soon, not in 30 minutes.
  const error = String(worker.state.lastError ?? "");
  if (error && error !== seenError) {
    if (/ui_changed_|ai_label_not_set|chrome_unreachable|cdp_unreachable|tiktok_window_missing|browser_step_failed/.test(error)) triggers.add("tiktok");
    if (/flow_ui_changed|flow_unreachable/.test(error)) triggers.add("flow");
  }
  seenError = error;
  if (maintenanceBusy || restartAfterUpdate || isRendering() || isPosting() || isControlling()) return;
  if (triggers.size || Date.now() - maintenance.lastRunAt() >= MAINTENANCE_EVERY_MS) void runMaintenance();
}, 60_000).unref();
// A machine that cannot render yet (no Flow pilot configured, or no Flow window) only reports its state: it does not
// take jobs, so a second machine being set up never takes work away from the one that can do it.
// Nor while the owner works in the window from the dashboard.
const canClaim = () => !!renderer.settings.pilot && profiles.length > 0 && !isPosting() && !isControlling() && !maintenanceBusy && !resourceHeld();
const worker = createWorker({ machine: machineName,
  // Only accounts that could actually render right now are claimed for: a
  // resting, age-gated, or signed-out account must not pull a slot job onto
  // this machine only to park it (review PR #59, Tinggi 4). Recorded balance
  // is not filtered here — it can be stale after a refill, and the live
  // balance is read before any fallback decision.
  flowAccounts: () => allCandidates().filter(accountReady).map(a => a.account),
  // (account, window) pairs so a slot bound to a profileRef is only claimed
  // by the Chrome window that actually holds that account.
  flowProfiles: () => allCandidates().filter(accountReady)
    .map(a => ({ accountRef: a.account, profileRef: a.profile.id })),
  pendingDir: join(root, "pending-deliveries"), drawCharacter, canClaim, pickProfile: (credits, job) => takeAccount(credits, job), retake: (job, profile, shots) => renderer.retake(job, profile, shots), limit: Number(process.env.ASKO_WORKER_LIMIT || 0), report: () => statusPayload(),
  postAccounts: () => isControlling() || maintenanceBusy || resourceHeld() ? [] : tiktokWindows().map(p => p.tiktok.username), postVideo });
// Production never uses a Flow character asset: the Flow media picker for assets is unreliable in some projects, and
// a picker timeout would block an entire scheduled video. The active character's photo (Karakter), the product photo
// and the profile's active background photo ARE given to Flow as reference images (uploaded from this machine), so
// the video shows that person with the real product in the same place; a pilot that cannot take them, before any
// credit is spent, renders without them (connector/flow-renderer.mjs).
const renderer = createRenderer({ characterAsset: false });
// The renderer is configured once at startup so /worker reports truthfully whether rendering is possible.
await readRenderSettings(join(root, "renderer.json")).then(settings => renderer.configure(settings));
// Resume production as soon as the PC/connector is online. Posting times are delivery times; generation is queued now.
const startupWorkerSettings = await readWorkerSettings(join(root, "worker.json"));
if (startupWorkerSettings.server && startupWorkerSettings.password) {
  worker.configure(startupWorkerSettings.server, startupWorkerSettings.password, async (job, profile) => renderJob(job, profile));
  worker.start(startupWorkerSettings.server, startupWorkerSettings.password);
}
// "Layar connector": the dashboard can watch this machine's Chrome window (a render's progress) and, when nothing
// renders, use it (sign in to another Flow account). Uses the same server and key as the worker.
const screenSettings = { ...startupWorkerSettings };
const screen = createScreen({
  server: () => screenSettings.server,
  auth: () => screenSettings.password.startsWith("asikoc_") ? "Bearer " + screenSettings.password : "Basic " + Buffer.from("owner:" + screenSettings.password).toString("base64"),
  machine: machineName,
  windows: () => profiles.filter(p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED").map(p => ({ id: p.id, port: p.cdpPort })),
  busy: () => isPosting() ? "post" : isRendering() ? "render" : null,
  commands: { scan: () => scanNow(), tiktok: () => checkTikTok(true) },
  // The owner is done: Flow's tab goes back in front, since Flow ignores clicks in a hidden tab.
  // The window is scanned again right away, so an account just signed in there is used (with its balance) at once.
  onRelease: async () => { for (const p of profiles) if (typeof p.cdpPort === "number") await activateFlow(p.cdpPort); afterRelease(); },
  log: line => console.log(line),
});
if (process.env.ASKO_SCREEN !== "0") screen.start();
// Gemini for the Asiko server, from this machine's location (Google refuses the server's). ASKO_GEMINI_RELAY=0 turns it off.
const geminiRelay = createGeminiRelay({ server: () => screenSettings.server,
  auth: () => screenSettings.password.startsWith("asikoc_") ? "Bearer " + screenSettings.password : "Basic " + Buffer.from("owner:" + screenSettings.password).toString("base64"),
  log: line => console.log(line) });
if (process.env.ASKO_GEMINI_RELAY !== "0") geminiRelay.start();
// "Tambah dari link" in the dashboard: product pages are read here (in a background tab of a TikTok window, else of
// any window), where TikTok Shop and Tokopedia show them. ASKO_PRODUCT_GRAB=0 turns it off.
const productGrab = createProductGrab({ server: () => screenSettings.server,
  auth: () => screenSettings.password.startsWith("asikoc_") ? "Bearer " + screenSettings.password : "Basic " + Buffer.from("owner:" + screenSettings.password).toString("base64"),
  window: () => (tiktokWindows()[0] ?? profiles.find(p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED"))?.cdpPort,
  log: line => console.log(line) });
if (process.env.ASKO_PRODUCT_GRAB !== "0") productGrab.start();

const server=http.createServer(async(req,res)=>{const url=new URL(req.url,"http://127.0.0.1:"+port); try {
  // Worker control: status always available; start needs the server URL and owner password.
  if(url.pathname==="/worker"){ const settings=await readWorkerSettings(join(root,"worker.json"));
    if(req.method==="POST"){ const x=await read(req);
      if(x.action==="stop"){worker.stop();return send(res,200,{running:worker.state.running});}
      if(x.action==="start"){
        // The renderer returns the video's clips in order; the worker uploads them for the server to assemble.
        worker.configure(x.server??settings.server,x.password??settings.password,async(job,profile)=>renderJob(job,profile));
        Object.assign(screenSettings,{server:x.server??settings.server,password:x.password??settings.password});
        const ok=worker.start(x.server??settings.server,x.password??settings.password,x.limit);
        return ok?send(res,202,{running:true,renderer:!!renderer.settings.pilot}):send(res,409,{code:"worker_not_started"});
        }
      return send(res,400,{code:"invalid_action"}); }
    return send(res,200,{running:worker.state.running,configured:!!settings.server,renderer:!!renderer.settings.pilot,...worker.state,busy:isRendering()}); }
  if(req.method==="GET"&&url.pathname==="/"){ res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'self'; script-src 'unsafe-inline'"}); return res.end(pageHtml()); }
  if(req.method==="POST"&&url.pathname==="/refresh"){ lastCycle = 0; const run = refresh(); if (run) await run; return send(res,200,profiles); }
  // Explicitly rescan every running window: useful after the user logs another Google account into it.
  if(req.method==="POST"&&url.pathname==="/scan"){ lastCycle = 0; clearAccounts(); const run = refresh(); if (run) await run; return send(res,200,profiles); }
  // Reads the TikTok account of every window now (e.g. right after signing in to TikTok in the VNC window).
  if(req.method==="POST"&&url.pathname==="/tiktok"){ if(isRendering()||isPosting()) return send(res,409,{code:"busy"}); await checkTikTok(); return send(res,200,profiles.map(p=>({id:p.id,tiktok:p.tiktok??null}))); }
  if(req.method==="GET"&&url.pathname==="/health"){ kick(); return send(res,200,{ok:true,profiles:profiles.map(p=>({id:p.id,status:p.status,credits:p.credits,account:p.account,accounts:p.accounts,tiktok:p.tiktok??null,lastSeen:p.lastSeen}))}); }
  if(req.method==="GET"&&url.pathname==="/status"){ kick(); return send(res,200,statusPayload()); }
  if(req.method==="GET"&&url.pathname==="/profiles"){ kick(); return send(res,200,profiles); }
  if(req.method==="POST"&&url.pathname==="/profiles"){const x=await read(req); const dir=x.profileDir?String(x.profileDir):undefined; const cdpPort=Number(x.cdpPort); if(!x.id||!/^[A-Za-z0-9_-]{1,40}$/.test(String(x.id))||!String(x.email).includes("@")||(dir!==undefined&&!isAbsolute(dir))||(x.cdpPort!==undefined&&!(Number.isInteger(cdpPort)&&cdpPort>=1024&&cdpPort<65536&&cdpPort!==port&&!profiles.some(p=>p.cdpPort===cdpPort)))) return send(res,400,{code:"invalid_profile"}); if(profiles.some(p=>p.id===x.id)) return send(res,409,{code:"duplicate_profile"}); const p={id:String(x.id),email:String(x.email).toLowerCase(),status:"DISCONNECTED",credits:null,plan:null,lastSeen:null,...(dir?{profileDir:dir}:{}),...(x.cdpPort!==undefined?{cdpPort}:{})}; profiles.push(p);save();return send(res,201,p);}
  const m=new RegExp("^/profiles/([^/]+)/open$").exec(url.pathname); if(req.method==="POST"&&m){const p=profiles.find(x=>x.id===decodeURIComponent(m[1]));if(!p)return send(res,404,{code:"not_found"});const requested=url.searchParams.get("authUser");if(requested!==null){const authUser=Number(requested);const account=accountsOf(p).find(a=>a.authUser===authUser);if(!Number.isInteger(authUser)||!account)return send(res,400,{code:"invalid_account"});try{await open(p);await switchAccount(p.cdpPort,authUser,account.account);p.status="READY";p.account=account.account;p.lastUrl=`https://flow.google.com/u/${authUser}/`;save();return send(res,200,{id:p.id,authUser,account:account.account,status:p.status});}catch(e){return send(res,500,{code:e.message||"account_switch_failed"});}}await open(p);return send(res,202,p);}
  if(req.method==="GET"&&url.pathname==="/pick"){ kick(); const p=pick(Number(url.searchParams.get("credits")));return send(res,p?200:404,p||{code:"no_profile"});}
  send(res,404,{code:"not_found"});
} catch(e){send(res,e.message==="invalid_json"?400:500,{code:e.message||"connector_error"});}});
server.listen(port,"127.0.0.1",()=>{ console.log("AsKO Local Connector: http://127.0.0.1:"+port); setInterval(refresh, REFRESH_MS); refresh();
  // On a server (the Linux service sets this) nobody clicks "Buka Flow": every profile's Chrome is started here,
  // one after another, so renders can begin as soon as the machine is up.
  if (process.env.ASKO_OPEN_PROFILES_ON_START === "1") void (async () => {
    for (const p of profiles) {
      try { await open(p); console.log("Chrome profil " + p.id + " dibuka."); }
      catch (error) { console.error("Profil " + p.id + " gagal dibuka: " + error.message); }
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  })();
});