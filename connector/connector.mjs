import http from "node:http";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { loadProfiles, saveProfiles } from "./profiles-store.mjs";
import { refreshAtOf } from "./flow-refresh.mjs";
import { DRAW_MAX_ACCOUNTS, candidateMatchesSlot, chooseAccount, chooseSlotAccount, compareCandidatesForCredits, drawRotationFor, isExcludedAccount, parseExcludedAccounts, recordAccountProblem, recoverProblemAccounts, slotConstraintOf } from "./account-pick.mjs";
import { mapFlowFailCode } from "./fail-code.mjs";
import { machineNameOf } from "./machine-name.mjs";
import { homedir, hostname, totalmem } from "node:os";
import { dirname, join, isAbsolute } from "node:path";
import { spawn } from "node:child_process";
import { createWorker, readWorkerSettings } from "./connector-worker.mjs";
import { CONNECTOR_BRIEF_VERSION } from "./brief-version.mjs";
import { createRenderer, readRenderSettings } from "./flow-renderer.mjs";
import { enterPost, exitPost, isPosting, isRendering } from "./connector-worker.mjs";
import { checkTikTokPresence, postToTikTok, probeUploadPage, readTikTokAccount } from "./tiktok-poster.mjs";
import { MAINTENANCE_EVERY_MS, bundleRelease, bundleUpdateDecision, bundleVersion, createMaintenance, freeBytes, gb, removeOld, selfUpdate } from "./maintenance.mjs";
import { fileURLToPath } from "node:url";
import { rm, writeFile } from "node:fs/promises";
import { createScreen, isControlling } from "./remote-screen.mjs";
import { createGeminiRelay } from "./gemini-relay.mjs";
import { createProductGrab } from "./product-grab.mjs";
// Several Google accounts live in ONE Chrome window (the user signs in to each of them once); this module moves
// the window from account to account, so a few windows can serve many accounts.
import { authUserOf, closeDuplicateFlowTabs, closeGateTabs, closeOverlays, discoverAccounts, flowTabs, lastOpen, mergeScannedAccounts, openFirstProject, readActiveAccount, signInPending, switchAccount, sweepSafePopups, uiFingerprints } from "./flow-accounts.mjs";
import { UI_WATCH_EVERY_MS, uiChange, uiFingerprintHash } from "./ui-watch.mjs";
import { clearStaleSingletonLocks, connectorHome, chromePath, stopChrome } from "./platform.mjs";
import { createResourceGuard, readResources, resourceGuardConfig } from "./resource-guard.mjs";
import { maintenanceOnlyWhileHeld, nextGuardReopen, planIdleWindowClose } from "./guard-recovery.mjs";
import { chromeDeathNote, classifyChromeDeath, nextWatchdogReopen, profileWasUsed, watchdogBackoffMs } from "./chrome-watchdog.mjs";
import { UPDATE_BUSY_RETRY_MS, UPDATE_CHECK_EVERY_MS, UPDATE_RETRY_MS, updateLaneDecision } from "./update-lane.mjs";
import { flowScanDecision, flowScanEveryMs, flowScanStaggerMs, oldestBalanceReadAt, scanBatch, scanBatchSize, scanPaceMs } from "./flow-scan-schedule.mjs";

const port = Number(process.env.ASKO_CONNECTOR_PORT || 8787);
// How many Google account slots one Flow window is scanned for. Google numbers the accounts of a window /u/0/, /u/1/,
// ...; a window with many accounts needs more than the historical 30, while a larger number costs a longer scan.
const FLOW_ACCOUNT_SCAN_LIMIT = Math.min(100, Math.max(1, Number(process.env.ASKO_FLOW_ACCOUNT_LIMIT || 30) || 30));
const root = connectorHome();
// Self-supervise on Windows (2026-12-20): however the connector was
// started (old Startup shortcut, protocol link, manual node), hand over
// to the supervisor script once so auto-update can restart it. The
// supervisor sets ASKO_WINDOWS_SUPERVISED=1, so this never loops; if the
// spawn fails the connector simply keeps running unsupervised. Chrome
// profiles/worker.json/cookies are never touched.
if (process.platform === "win32" && process.env.ASKO_WINDOWS_SUPERVISED !== "1"
  && process.env.ASKO_NO_SELF_SUPERVISE !== "1") {
  const script = join(dirname(fileURLToPath(import.meta.url)), "tools", "start-connector.ps1");
  if (existsSync(script)) {
    try {
      const child = spawn("powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script, "-Supervise"],
        { detached: true, stdio: "ignore", windowsHide: true });
      child.on("spawn", () => { child.unref(); setTimeout(() => process.exit(0), 500); });
      child.on("error", () => { /* keep running unsupervised */ });
    } catch { /* keep running unsupervised */ }
  }
}
const file = join(root, "profiles.json");
mkdirSync(root, {recursive:true});
let profiles = loadProfiles(file);
const save = () => saveProfiles(file, profiles);

// Resource guard (connector/resource-guard.mjs), refreshed on a timer so the
// gates stay synchronous. A held machine starts no NEW load — no claim, post,
// maintenance probe, account scan/rescan, TikTok check, Chrome revive/open,
// or profile start (review PR #59, Tinggi 7). What still runs while held is
// only what helps recovery or reporting: the resource refresh itself, status
// reporting to the server, the owner's screen, a manual profile open from
// the local page, maintenance's disk cleanup, and a cooled-down self-update
// check (guard-recovery.mjs). Work already running is
// never killed by the guard. Snapshots expire fail-safe (stale/future-dated/
// failed refresh holds) until the machine can be read again.
const resourceGuard = createResourceGuard({ enabled: resourceGuardConfig().enabled });
const loadHeld = () => resourceGuard.held();
const resourceHeld = loadHeld;
const heldReason = () => resourceGuard.current().reason
  ?? "Pekerjaan baru ditahan agar mesin tetap responsif.";
const chromeAnswers = port => fetch(`http://127.0.0.1:${port}/json/version`,
  { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false);

// Revoked accounts (review PR #59, Tinggi 2): the server's authoritative
// excludedAccounts/revokedAccountRefs list, learned from claim jobs (and,
// once the worker forwards them, claim/report responses via onServerPayload)
// and persisted here, so a connector restart does not resurrect a revoked
// account into the legacy pool before the next server answer. A payload
// without the field is "no news" and keeps the list; an empty list clears it
// (deliberate re-bind). See account-pick.mjs parseExcludedAccounts.
const excludedFile = join(root, "excluded-accounts.json");
let excludedAccounts = (() => {
  try {
    const saved = JSON.parse(readFileSync(excludedFile, "utf8"));
    return new Set(Array.isArray(saved?.excludedAccounts) ? saved.excludedAccounts : []);
  } catch { return new Set(); }
})();
function updateExcludedAccounts(payload) {
  const parsed = parseExcludedAccounts(payload);
  if (!parsed) return false;
  const before = [...excludedAccounts].sort().join("\n");
  excludedAccounts = parsed;
  if ([...excludedAccounts].sort().join("\n") === before) return true;
  try {
    writeFileSync(excludedFile, JSON.stringify(
      { excludedAccounts: [...excludedAccounts], updatedAt: new Date().toISOString() }));
  } catch { /* the in-memory list still applies for this run */ }
  console.log(excludedAccounts.size
    ? `Akun tercabut dari server tidak akan dipakai lagi: ${[...excludedAccounts].join(", ")}`
    : "Daftar akun tercabut dari server sekarang kosong.");
  return true;
}
const accountExcluded = ref => isExcludedAccount(ref, excludedAccounts, "flow");
const tiktokExcluded = ref => isExcludedAccount(ref, excludedAccounts, "tiktok");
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
// Why a window is dead, persisted on the profile so the dashboard can say
// it (and the watchdog can back off) instead of a bare DISCONNECTED.
function markChromeDead(profile, code, detail) {
  profile.status = "DISCONNECTED";
  profile.scanState = "disconnected";
  profile.scanReason = "chrome_unreachable";
  profile.scannedAt = new Date().toISOString();
  profile.credits = null;
  if (!profile.chromeDeadSince) profile.chromeDeadSince = new Date().toISOString();
  profile.chromeDeadReason = code;
  if (detail) profile.chromeDeadDetail = String(detail).slice(0, 200);
  save();
}
function markChromeAlive(profile) {
  delete profile.guardClosed; delete profile.guardReopenFailedAt;
  delete profile.chromeDeadSince; delete profile.chromeDeadReason;
  delete profile.chromeDeadDetail; delete profile.chromeReopenAttempts;
  delete profile.chromeReopenNextAt;
}
async function open(profile, { manual = false, forceOne = false } = {}) {
  // Opening Chrome is load: automatic opens (startup, revive) wait out a
  // resource hold. The owner opening a profile by hand from the local page
  // is recovery (e.g. to sign a revoked account out) and stays possible.
  if (!manual && !forceOne && loadHeld()) throw Error("resource_held: " + heldReason());
  const exe=chrome(); if(!exe) throw Error("chrome_not_found");
  const dir=profileDir(profile); mkdirSync(dir,{recursive:true});
  if(!profile.cdpPort) profile.cdpPort=9400+profiles.findIndex(x=>x.id===profile.id);
  // Reuse the existing managed browser. This guarantees one window and one active Flow tab per profile.
  try {
    const response=await fetch(`http://127.0.0.1:${profile.cdpPort}/json/version`,{signal:AbortSignal.timeout(700)});
    if(response.ok){ profile.status="OPEN"; profile.lastSeen=new Date().toISOString(); markChromeAlive(profile); save(); return false; }
  } catch { /* start it below */ }
  // A dead Chrome can leave Singleton locks that block relaunch; clear
  // only those three lock files (never profile/session data).
  const staleLocks = clearStaleSingletonLocks(dir);
  if (staleLocks.length) console.log(`Kunci Singleton basi profil ${profile.id} dibersihkan (${staleLocks.join(", ")}); profil/sesi utuh.`);
  profile.status="OPEN"; profile.lastSeen=new Date().toISOString(); save();
  // Google numbers the accounts of a window afresh in every browser session (/u/2/ was one account yesterday and
  // another one after a restart), so authUser numbers are re-read by the next scan. The known account list is
  // KEPT meanwhile (balances keep their original creditsReadAt, so nothing reads as live): wiping it here made
  // a VPS whose Chrome died mid-scan vanish from the panel entirely, leaving only the Desktop accounts.
  // switchAccount verifies the email at an address before any job uses it, so a renumbered account is never
  // rendered on by mistake.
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
  // A Chrome this connector spawned dying later (OOM kill, X server gone)
  // is recorded with its exit code/signal at once; the watchdog reopens
  // it. A guard-closed window is expected dead and keeps its own mark.
  child.on("exit", async (code, signal) => {
    if (profile.guardClosed || profile.status === "DISCONNECTED") return;
    if (await chromeAnswers(profile.cdpPort)) return; // duplicate instance exit; real Chrome still answers
    markChromeDead(profile, classifyChromeDeath(signal ? `killed ${signal}` : "chrome_exited"),
      `Chrome berhenti (kode ${code ?? "-"}${signal ? ", sinyal " + signal : ""})`);
    console.log(`Chrome profil ${profile.id} mati (${profile.chromeDeadReason}); watchdog membuka lagi otomatis.`);
    void worker.report().catch(() => {});
  });
  // Only reported as open once Chrome answers on its debugging port.
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const up = await fetch(`http://127.0.0.1:${profile.cdpPort}/json/version`, { signal: AbortSignal.timeout(700) }).then(r => r.ok, () => false);
    if (up) { profile.status = "OPEN"; if (profile.scanState === "disconnected") { profile.scanState = "scan_failed"; profile.scanReason = "scan_failed"; } markChromeAlive(profile); save(); return true; }
    if (child.exitCode !== null) break;
  }
  const tail = (() => { try { return readFileSync(logFile, "utf8").split("\n").filter(line => line && !/dbus|fontconfig|gtk/i.test(line)).slice(-3).join(" | "); } catch { return ""; } })();
  markChromeDead(profile, classifyChromeDeath("chrome_not_started " + tail), tail.slice(0, 200));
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
// Rests survive a restart: the rest end is persisted on the account row
// (restingUntil in profiles.json) and reloaded here, so restarting the
// connector never clears a usage-limit rest before its refill.
for (const p of profiles) for (const a of p.accounts ?? []) {
  if (Number(a.restingUntil) > Date.now()) resting.set(restKey(p, a), Number(a.restingUntil));
}
const restingUntilOf = (profile, account) => Math.max(
  resting.get(restKey(profile, account)) ?? 0, Number(account?.restingUntil ?? 0) || 0);
function setRest(profile, account, until) {
  resting.set(restKey(profile, account), until);
  const known = (profile.accounts ?? []).find(a => a.authUser === account.authUser);
  if (known) known.restingUntil = until;
  save();
}
// The machine name every claim/report/screen call uses: sanitised the
// same way the server sanitises it (PC O'Brien -> PC O-Brien-<hash>), with
// an explicit distinct fallback (and a log line) for a token-shaped name —
// never a silent legacy claim, stall, or shared "default" report. The raw
// name is never logged: a refused name is refused for looking like a token.
let machineNameLogged = false;
const machineName = () => {
  const raw = process.env.ASKO_MACHINE_NAME || hostname();
  const resolved = machineNameOf(raw);
  if (resolved.sanitized && !machineNameLogged) {
    machineNameLogged = true;
    console.log(resolved.refused
      ? `Nama mesin tidak berbentuk nama host yang aman; connector memakai nama "${resolved.name}". Atur ASKO_MACHINE_NAME ke nama host pendek bila ingin nama lain.`
      : `Nama mesin dipakai sebagai "${resolved.name}" agar server menerimanya dan tidak bertabrakan dengan mesin lain.`);
  }
  return resolved.name;
};
const windowReady = p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED" && p.status !== "NEEDS_LOGIN";
const isResting = candidate => restingUntilOf(candidate.profile, candidate) > Date.now();
// An account that can be tried right now: its window runs and is signed in, it is not resting after a
// flow_not_ready/usage-limit, and its Flow page is not an age/consent gate (its credits are unusable until
// its owner verifies the account in the Flow window).
const accountReady = candidate => windowReady(candidate.profile) && !isResting(candidate) && !candidate.problem && candidate.gate !== "AGE_RESTRICTED";
const allCandidates = () => profiles.flatMap(p => accountsOf(p).filter(a => a.account && !accountExcluded(a.account)).map(a => ({ profile: p, ...a })));
// Legacy pool candidates (no slot constraint on the job): richest first. An account whose balance has not
// been read yet (just scanned, or never shown) is still tried, after the ones known to afford the job:
// chooseAccount reads its balance live before trusting it, and the renderer checks Flow's own balance
// before spending anything.
function candidates(credits) {
  return allCandidates()
    .filter(accountReady)
    .filter(a => a.credits === null || a.credits === undefined || (typeof a.credits === "number" && a.credits >= credits))
    // Positive balance > unread > known 0 (audit 2026-12-21): a 0-credit
    // still must not prefer a proven-empty account over an unread one.
    .sort(compareCandidatesForCredits);
}
// Puts a window on an account and confirms that account is really showing, before a job is rendered there.
async function useAccount(profile, account) {
  if (!Number.isInteger(account?.authUser)) return false;
  const known = (profile.accounts ?? []).find(a => a.authUser === account.authUser);
  try {
    const state = await switchAccount(profile.cdpPort, account.authUser, account.account);
    if (known) { delete known.problem; delete known.problemAt; delete known.restingUntil; resting.delete(restKey(profile, account)); if (Number.isFinite(state?.credits)) { known.credits = state.credits; known.creditsReadAt = new Date().toISOString(); } }
    return true;
  }
  catch (error) {
    // Why this account could not be used is shown in the dashboard (e.g.
    // signed out of this Chrome window) as a known code with a persisted
    // rest, so it recovers by itself after the rest/refresh instead of
    // locking affinity until a manual rescan. Raw error text never lands
    // in the row or the report.
    if (known) {
      recordAccountProblem(known, String(error.message).split(":")[0].trim());
      if (known.restingUntil) resting.set(restKey(profile, account), known.restingUntil);
      save();
    }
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
  updateExcludedAccounts(job);
  // Elapsed rests/problems clear before judging readiness, so an account
  // whose rest just ended is tried again instead of waiting for a scan.
  recoverProblems();
  const deps = {
    excludedAccounts,
    use: candidate => useAccount(candidate.profile, candidate),
    readLive: candidate => readActiveAccount(candidate.profile.cdpPort),
    remember: (candidate, balance) => {
      const known = accountsOf(candidate.profile).find(a => a.authUser === candidate.authUser);
      if (known) { known.credits = balance; known.creditsReadAt = new Date().toISOString(); }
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
const PILOT_UNREADABLE_RETRY_MS = 3 * 60_000; // active balance unreadable: retry soon, bounded
async function pilotBalance(profile) {
  try {
    if (!renderer.settings.pilot || isRendering() || isPosting()) return undefined;
    return await Promise.race([renderer.balance(profile), new Promise(resolve => setTimeout(resolve, 20_000))]);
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
let scanGeneration = 0;
// A scan must finish well inside its 5-minute cadence: at 10 minutes a
// slow VPS was scanning almost continuously (load -> resource hold ->
// balances still unreadable -> next scan), and production starved
// behind it (2026-12-19). Partial results merge over the previous list.
const SCAN_WINDOW_TIMEOUT_MS = Number(process.env.ASKO_SCAN_WINDOW_TIMEOUT_MS || 240_000);
function setScanProgress(profile, patch) {
  const prev = profile.scanProgress ?? {};
  profile.scanProgress = { state: 'scanning', startedAt: prev.startedAt ?? new Date().toISOString(), done: 0, total: null,
    currentAuthUser: null, currentAccount: null, reason: null, results: [], ...prev, ...patch, updatedAt: new Date().toISOString() };
  save();
}
async function inspect(profile, { forceScan = false, generation = scanGeneration } = {}) {
  if (profile.status === "DISCONNECTED") return; // watchdog owns recovery; scan must not race a reopening Chrome
  try {
    const port = profile.cdpPort;
    // A gate tab (age/consent) in this window would be picked by the pilot in place of the real Flow tab.
    if (await closeGateTabs(port)) save();
    // Duplicate Flow tabs make the pilot land on a home tab while another
    // tab sits in a project (balance unreadable) and load Chrome twice.
    if (await closeDuplicateFlowTabs(port).catch(() => 0)) save();
    // Not signed in yet, or signing in right now (Flow's /about page, Google's sign-in pages): no tab is opened or
    // moved, so the person typing their email and password in the VNC window is never interrupted.
    if (!(await flowTabs(port)).length && await signInPending(port)) { profile.status = "NEEDS_LOGIN"; profile.scanState = "needs_login"; profile.scanReason = "needs_login"; profile.scannedAt = new Date().toISOString(); profile.credits = null; profile.lastSeen = new Date().toISOString(); return; }
    // Chrome may be running on a fresh window with no Flow tab yet: open one, as the old inspector did.
    if (!(await flowTabs(port)).length) {
      await fetch(`http://127.0.0.1:${port}/json/new?https://flow.google.com/?hl=en`, { method: "PUT", signal: AbortSignal.timeout(3000) }).catch(() => {});
      for (let i = 0; i < 20 && !(await flowTabs(port)).length; i++) await new Promise(r => setTimeout(r, 500));
      if (!(await flowTabs(port)).length) {
        // Chrome answering but no Flow tab is not a dead Chrome: keep the
        // window usable instead of flipping it DISCONNECTED (which used
        // to exclude it from every recovery path).
        if (await chromeAnswers(port)) { profile.status = "OPEN"; profile.scanState = "scan_failed"; profile.scanReason = "no_flow_tab"; profile.scannedAt = new Date().toISOString(); return; }
        markChromeDead(profile, "chrome_unreachable"); return;
      }
    }
    // The list of a window's accounts is read once, when it is not known yet: the scan opens each account's
    // address in turn, which takes a while, so it is not repeated every cycle. Afterwards only the active
    // account's balance is refreshed, which is quick and leaves the window where it is.
    // Full discovery only when asked (manual / first run / owner just used
    // the window). The 5-minute tick is 'batch': active account (read
    // below, profile clicked, realtime) + the stalest few others, sized
    // and paced for this machine's RAM — scanning every account every
    // 5 minutes kept the 4 GB VPS in swap and starved renders.
    const activeAccountBeforeScan = profile.account;
    const batchAuthUsers = forceScan === 'batch' && Array.isArray(profile.accounts) && profile.accounts.length
      ? scanBatch(profile.accounts, { batchSize: scanBatchSize(totalmem()), activeAccount: profile.account }) : null;
    if (forceScan === true || (batchAuthUsers?.length) || !Array.isArray(profile.accounts) || !profile.accounts.length) {
      const previous = Array.isArray(profile.accounts) ? profile.accounts : [];
      const startedAt = Date.now();
      setScanProgress(profile, { state: 'scanning', startedAt: new Date().toISOString(), done: 0, total: batchAuthUsers?.length ?? FLOW_ACCOUNT_SCAN_LIMIT, results: [], reason: null });
      const scanned = await discoverAccounts(port, { limit: FLOW_ACCOUNT_SCAN_LIMIT, balance: () => pilotBalance(profile),
        onlyAuthUsers: batchAuthUsers, paceMs: scanPaceMs(totalmem()),
        // Creating a project just to read a balance is the heaviest step;
        // the rotating batch never creates one (manual/full scan may).
        allowProjectCreate: !batchAuthUsers,
        deadlineAt: startedAt + SCAN_WINDOW_TIMEOUT_MS, known: previous,
        shouldStop: () => Date.now() - startedAt > SCAN_WINDOW_TIMEOUT_MS ? 'scan_timeout'
          : generation !== scanGeneration || isRendering() || isPosting() || isControlling() || maintenanceBusy || (loadHeld() && !swapOnlyHeld()) ? 'scan_cancelled' : false,
        onProgress: progress => {
          const results = [...(profile.scanProgress?.results ?? [])];
          if (progress.state === 'ready' || progress.state === 'failed' || progress.state === 'timeout')
            results.push({ authUser: progress.authUser, account: progress.account ?? null, state: progress.state, reason: progress.reason ?? null });
          setScanProgress(profile, { state: progress.state === 'cancelled' ? 'cancelled' : progress.state === 'timeout' ? 'timeout' : 'scanning',
            currentAuthUser: progress.authUser ?? null, currentAccount: progress.account ?? null,
            done: progress.done ?? results.length, total: progress.total ?? FLOW_ACCOUNT_SCAN_LIMIT,
            reason: progress.reason ?? null, results });
          void worker.report().catch(() => {});
        } });
      // Partial/timeout/cancelled scans merge over the previous list: an old
      // balance keeps its original creditsReadAt, never re-stamped live.
      if (scanned.length) profile.accounts = mergeScannedAccounts(previous, scanned, { keepUnvisited: !!batchAuthUsers });
      else if (!previous.length) profile.accounts = scanned;
      const timedOut = Date.now() - startedAt > SCAN_WINDOW_TIMEOUT_MS;
      if (profile.scanProgress?.state === 'scanning')
        setScanProgress(profile, { state: generation !== scanGeneration ? 'cancelled' : timedOut ? 'timeout' : 'done',
          reason: generation !== scanGeneration ? 'scan_cancelled' : timedOut ? 'scan_timeout' : null, done: scanned.length });
      // Only a COMPLETE scan may mark accounts signed out: a partial/
      // cancelled/timed-out scan never reached the later accounts, and
      // counting them missed twice reported 6 Flow accounts "keluar"
      // that were still signed in (2026-12-19 10.51 WIB).
      // Only a FULL discovery may mark accounts signed out; a rotating
      // batch never visited the others.
      if (profile.scanProgress?.state === 'done' && !batchAuthUsers) noteFlowAccounts(profile);
      if (!profile.accounts.length) { profile.status = "NO_ACCOUNT_BUTTON"; profile.scanState = "scan_failed"; profile.scanReason = "no_account_button"; profile.scannedAt = new Date().toISOString(); return; }
      // Batch scan navigated the tab through other accounts: return to
      // the previously active account before reading its balance, or the
      // active balance stays unreadable (VPS 2026-12-20). Never stamp
      // accounts[0] as active.
      if (activeAccountBeforeScan) profile.account = activeAccountBeforeScan;
      const restore = (profile.accounts ?? []).find(a => a.account === activeAccountBeforeScan);
      if (restore && Number.isInteger(restore.authUser) && !isRendering() && !isPosting() && !isControlling())
        await switchAccount(port, restore.authUser, restore.account).catch(() => {});
    }
    const active = await readActiveAccount(port);
    const s = active ?? {};
    if (s.account && !Number.isFinite(s.credits) && (pilotReads.get(profile.id + "|" + s.account) ?? 0) < Date.now() - PILOT_UNREADABLE_RETRY_MS) {
      pilotReads.set(profile.id + "|" + s.account, Date.now());
      const credits = await pilotBalance(profile);
      if (Number.isFinite(credits)) s.credits = credits;
    }
    profile.lastUrl = s.href ?? null;
    profile.status = s.state ?? "UNKNOWN";
    // One transient unreadable panel read must not erase a balance read
    // live minutes ago for the SAME account (saldo 5 -> null -> 0 siap
    // render flicker, 2026-12-21): keep the fresh figure and its
    // creditsReadAt until it ages out of the freshness window.
    const prevKnown = s.account && Array.isArray(profile.accounts)
      ? profile.accounts.find(a => String(a.account).toLowerCase() === String(s.account).toLowerCase())
      : undefined;
    const prevFresh = prevKnown && typeof prevKnown.credits === "number" &&
      Number.isFinite(Date.parse(prevKnown.creditsReadAt ?? "")) &&
      Math.abs(Date.now() - Date.parse(prevKnown.creditsReadAt)) <= 20 * 60_000;
    const keptFreshBalance = !Number.isFinite(s.credits) && !!prevFresh;
    if (keptFreshBalance) {
      s.credits = prevKnown.credits;
      if (s.state === "NO_CREDIT_LINK") s.state = "READY";
    }
    profile.credits = s.credits ?? null;
    profile.creditRefresh = s.refresh ?? null;
    profile.creditRefreshKind = s.refreshKind ?? null;
    // The active account may be one that was not the first in the list.
    if (s.account) profile.account = s.account;
    // Refresh the balance of whichever account the window is on.
    if (s.account && Array.isArray(profile.accounts)) {
      const known = profile.accounts.find(a => String(a.account).toLowerCase() === String(s.account).toLowerCase());
      if (known) {
        Object.assign(known, { credits: s.credits ?? known.credits, refresh: s.refresh ?? known.refresh, refreshKind: s.refreshKind ?? known.refreshKind,
          scanState: Number.isFinite(s.credits) ? "ready" : profile.status === "NO_CREDIT_LINK" ? "credits_unreadable" : known.scanState ?? "credits_unreadable",
          scanReason: Number.isFinite(s.credits) ? null : "credits_not_shown",
          // scannedAt only moves on a real read; a transient failure
          // keeps the last successful read time (freshness honesty).
          ...(Number.isFinite(s.credits) && !keptFreshBalance ? { scannedAt: new Date().toISOString() } : {}) });
        // When this balance was actually read, so the server can tell a
        // fresh read from a remembered figure reported again every poll.
        // Never re-stamp a kept balance: it ages out honestly.
        if (Number.isFinite(s.credits) && !keptFreshBalance) known.creditsReadAt = new Date().toISOString();
        // The window is on this account and Flow answers READY: an old
        // transient problem (or an age gate the owner has since passed)
        // is over and must not lock affinity forever.
        if (profile.status === "READY" && Number.isFinite(s.credits)) { delete known.problem; delete known.problemAt; delete known.restingUntil; delete known.gate; resting.delete(restKey(profile, known)); }
      }
    }
    profile.scanState = profile.status === "READY" && Number.isFinite(profile.credits) ? "ready"
      : profile.status === "READY" ? "credits_unreadable"
      : profile.status === "NEEDS_LOGIN" ? "needs_login" : profile.status === "NO_CREDIT_LINK" ? "credits_unreadable" : "scan_failed";
    profile.scanReason = profile.scanState === "ready" ? null : profile.scanState === "needs_login" ? "needs_login" : "credits_not_shown";
    profile.scannedAt = new Date().toISOString();
    profile.lastSeen = new Date().toISOString();
  } catch {
    // A transient inspect error while Chrome still answers must not flip
    // the window DISCONNECTED; only a dead debugging port is a death.
    if (typeof profile.cdpPort === "number" && await chromeAnswers(profile.cdpPort)) {
      profile.scanState = "scan_failed"; profile.scanReason = "scan_failed";
      profile.scannedAt = new Date().toISOString();
    } else markChromeDead(profile, "chrome_unreachable");
  }
}

// Profiles are inspected one at a time: each check opens Flow's account panel, and overlapping checks on one
// tab would read each other's panel. A check can take several seconds (waiting for the panel), so requests
// never wait for it: they return the last known values and the check runs in the background.
// Garbage env must not become NaN (which would disable the cadence), and
// the account-panel click is the expensive part on a 4 GB VPS: never
// faster than 30 s, default a minute. Balance scans keep their own
// 5-minute batch cadence and click the profile for a realtime read.
const REFRESH_MS = Math.min(300_000, Math.max(30_000, Number(process.env.ASKO_CONNECTOR_REFRESH_MS) || 60_000));
let cycle = null, lastCycle = 0, lastCycleEndedAt = 0;
// Storyboard stills may only claim while no scan/refresh cycle owns the
// Flow tab (canStoryboard), and the worker ticks every 15 s. A slow VPS
// cycle (batch scan up to the 240 s window + restore + balance read) can
// run back-to-back with the next refresh/rescan, so no tick ever lands in
// a gap and Mukena storyboard/QC starves while the panel says the machine
// is ready and waiting (2026-12-21, PR #111 added !cycle). After every
// cycle, hold the next automatic cycle off for one claim window longer
// than the worker poll, so a storyboard claim is guaranteed a slot.
// A manual scan the owner pressed still runs at once.
export const STORYBOARD_CLAIM_WINDOW_MS = 25_000;
function refresh(forceScan = false, { manual = false } = {}) {
  if (!manual && !cycle && lastCycleEndedAt && Date.now() - lastCycleEndedAt < STORYBOARD_CLAIM_WINDOW_MS) return null;
  // Never open the account panel while a render is in progress (it shares the Flow tab with the pilot), nor while
  // a video is being posted in the same window.
  // Nor while the owner works in the window from the dashboard ("Layar connector"): the account panel would cover
  // the page they are signing in on.
  // Nor while the maintenance agent checks Flow: an account scan moves the Flow tab through every account's address
  // and puts it back on the home page, so the check saw the project it had just opened vanish (seen 2026-12-06:
  // "proyek Flow sudah dibuka tapi Flow belum menganggapnya siap", tab back on flow.google.com/u/7/).
  if (isRendering() || isPosting() || isControlling() || maintenanceBusy) return null;
  // Inspecting windows (account scan, balance reads, pilot reads) is load:
  // while held, the last known state is reported as-is and nothing is read.
  // Exception: a swap-only hold must not block the balance refresh itself,
  // or scan and render lock each other (swap stays high because Chrome
  // stays loaded, balances stay unreadable, the queue waits forever).
  // Claiming new work stays held either way (canClaim).
  const heldReasons = resourceGuard.current().reasons ?? [];
  if (loadHeld() && !heldReasons.every(reason => reason.code === "swap_used_high")) return null;
  if (cycle) return cycle;
  if (Date.now() - lastCycle < REFRESH_MS) return null;
  cycle = (async () => {
    const generation = scanGeneration;
    try { for (const p of profiles) await inspect(p, { forceScan, generation }); save(); } finally { cycle = null; lastCycle = Date.now(); lastCycleEndedAt = lastCycle; }
  })();
  return cycle;
}
function kick() { refresh(); return profiles; }
// "Pindai akun Flow" pressed in the dashboard's screen page, right after signing in to another Google account there:
// runs even while the owner holds the window, but never during a render or a post.
// A rescan starts from an empty account list, but the useful metadata of accounts that are still signed in is kept by
// inspect()/mergeScannedAccounts: balances and refill times that the new scan cannot read yet are not thrown away.
const swapOnlyHeld = () => loadHeld() &&
  (resourceGuard.current().reasons ?? []).every(reason => reason.code === "swap_used_high");
async function scanNow() {
  if (loadHeld() && !swapOnlyHeld()) throw Error("Pindai akun ditahan: " + heldReason());
  if (isRendering() || isPosting()) throw Error("Sedang merender atau memposting");
  if (cycle) await cycle.catch(() => {});
  lastScan = Date.now();
  for (const p of profiles) p.lastAutoScanAt = new Date(lastScan).toISOString();
  save();
  const generation = ++scanGeneration;
  cycle = (async () => { try { for (const p of profiles) await inspect(p, { forceScan: true, generation }); save(); } finally { cycle = null; lastCycle = Date.now(); lastCycleEndedAt = lastCycle; } })();
  // Window timeout is inspect's own deadline (state 'timeout', partial
  // results merged). Bumping the generation here relabelled that timeout
  // 'Pindai dibatalkan' and hid why balances stayed stale (2026-12-24).
  await cycle;
  await worker.report();
}
function scanCancel() {
  scanGeneration++;
  for (const p of profiles) if (p.scanProgress?.state === 'scanning')
    setScanProgress(p, { state: 'cancelled', reason: 'scan_cancelled' });
  void worker.report().catch(() => {});
}

// The Google accounts signed in to each Flow window are found by
// themselves: shortly after the connector starts, then EVERY 5 MINUTES on
// every active connector (owner order 2026-12-18), and right after the
// owner finishes with the window in "Layar connector". A new account
// signed in to the window, or one signed out, shows up with its balance
// without anyone pressing "Pindai akun". The cadence logic and its guards
// live in flow-scan-schedule.mjs: render/posting/controlling/maintenance
// and the resource guard defer the scan with a reported reason and a
// 30-second retry, never a silent skip of a whole interval.
const RESCAN_MS = flowScanEveryMs();
const SCAN_STAGGER_MS = flowScanStaggerMs(process.env.ASKO_MACHINE_NAME || hostname());
let lastScan = 0;
// Last auto-scan decision, reported to the dashboard per machine so a
// deferred scan says why (rendering, resource_held, ...) instead of
// balances silently going stale.
let autoScanState = { everyMs: RESCAN_MS, lastAt: null, nextAt: null, state: "scheduled", reason: null };
function scanDecisionNow(force = false) {
  // Persisted last-scan START counts after a restart. Deliberately NOT
  // profile.scannedAt: that is refreshed by every active-balance read,
  // which used to postpone the full scan forever (balances 40 min stale
  // while the dashboard looked alive, 2026-12-18).
  const persisted = Math.max(0, ...profiles.map(p => Date.parse(p.lastAutoScanAt ?? "") || 0));
  return flowScanDecision({
    now: Date.now(), lastScanAt: force ? 0 : Math.max(lastScan, persisted),
    everyMs: RESCAN_MS, staggerMs: SCAN_STAGGER_MS,
    held: loadHeld(), swapOnlyHeld: swapOnlyHeld(),
    rendering: isRendering(), posting: isPosting(), controlling: isControlling(),
    maintenanceBusy, scanning: !!cycle,
  });
}
async function rescan(force = false) {
  const decision = scanDecisionNow(force);
  if (decision.action === "wait" || decision.action === "idle") {
    autoScanState = { everyMs: RESCAN_MS, lastAt: autoScanState.lastAt,
      nextAt: new Date(decision.nextAt).toISOString(),
      state: decision.action === "wait" ? "deferred" : "scheduled", reason: decision.reason };
    return false;
  }
  lastCycle = 0;
  scanGeneration++;
  // Swap-only held: refresh the active balance only. A full force scan of
  // every account is the load that keeps swap high, so auto-rescan must not
  // feed the hold it is meant to recover from (2026-12-18). Manual scan and
  // the not-held rescan still discover every account.
  const run = refresh(decision.action === "scan" ? (force ? true : 'batch') : false);
  if (!run) {
    // Refresh throttled/refused: do not stamp the scan as done; the loop
    // retries in 30 s with the reason visible.
    autoScanState = { everyMs: RESCAN_MS, lastAt: autoScanState.lastAt,
      nextAt: new Date(Date.now() + 30_000).toISOString(), state: "deferred", reason: "refresh_throttled" };
    return false;
  }
  // Stamp only once the scan really starts, persisted so a restart does
  // not rescan immediately nor forget the cadence.
  lastScan = Date.now();
  for (const p of profiles) p.lastAutoScanAt = new Date(lastScan).toISOString();
  save();
  autoScanState = { everyMs: RESCAN_MS, lastAt: new Date(lastScan).toISOString(),
    nextAt: new Date(lastScan + RESCAN_MS + SCAN_STAGGER_MS).toISOString(),
    state: decision.action === "active-only" ? "active-only" : "scanning", reason: decision.reason };
  void worker.report().catch(() => {});
  await run.catch(() => {});
  autoScanState = { ...autoScanState, state: decision.action === "active-only" ? "active-only" : "done" };
  void worker.report().catch(() => {});
  return true;
}
// Scans the windows once the owner has finished in "Layar connector"; waits for a render or a post to end first.
function afterRelease(tries = 0) {
  setTimeout(() => {
    (async () => {
      if (cycle) await cycle.catch(() => {});
      if (!(await rescan(true)) && tries < 20) return afterRelease(tries + 1);
      // The TikTok sign-in is read again too: the owner may have just signed in (or verified) there.
      await checkTikTok().catch(() => {});
      await worker.report().catch(() => {});
    })().catch(() => {});
  }, tries ? 30_000 : 2_000).unref();
}
setTimeout(function scanLoop() {
  // Ask the schedule every 15 s: a due scan runs, a deferred one retries
  // in 30 s, an idle one wakes at its next slot. First check shortly
  // after start so a freshly booted connector reads balances at once
  // (unless the persisted cadence says it scanned minutes ago).
  const decision = scanDecisionNow();
  const delay = decision.action === "idle" ? Math.min(decision.retryMs, 60_000) : 15_000;
  (decision.due ? rescan() : Promise.resolve(false)).catch(() => {})
    .finally(() => setTimeout(scanLoop, delay).unref());
}, 20_000).unref();
// The TikTok account signed in to each window, so Asiko can post to it there (TikTok Studio, see tiktok-poster.mjs).
// Read shortly after start, every hour and right after the owner leaves "Layar connector", never during a render or
// a post. A sign-out is seen within the hour and the owner's phone is told (statusPayload `signedOut`). profiles.json may name the account
// by hand (`tiktokUsername`) when it cannot be read; ASKO_TIKTOK_USERNAME does the same for the first window.
const TIKTOK_CHECK_MS = Number(process.env.ASKO_TIKTOK_CHECK_MS || 3600_000);
async function checkTikTok(force = false) {
  // Reading the TikTok sign-in opens tabs in the window: load, held or not
  // forced. The last known sign-in state keeps being reported meanwhile.
  // A forced check is the posting path recovering its account after a
  // restart/update: posting is never held by the resource guard, so the
  // account read that unblocks it is not held either (throttled by the
  // caller, ensurePostAccounts).
  if (loadHeld() && !force) return false;
  for (const [index, p] of profiles.entries()) {
    if (typeof p.cdpPort !== "number" || p.status === "DISCONNECTED" || isRendering() || isPosting() || (isControlling() && !force)) continue;
    const manual = p.tiktokUsername || (index === 0 ? process.env.ASKO_TIKTOK_USERNAME : undefined);
    // Holds the window like a post does, so no render starts while a TikTok tab is in front of Flow's.
    enterPost();
    const read = await readTikTokAccount(p.cdpPort).catch(() => ({ loggedIn: null })).finally(() => { exitPost(); return activateFlow(p.cdpPort); });
    const before = p.tiktok?.username ?? p.tiktok?.lastUsername;
    // An inconclusive read (loggedIn=null: tab slow, Studio changed) must
    // not erase the known account: erasing it emptied postAccounts, so no
    // claim_post was ever sent and queued posts sat unclaimed until the
    // next hourly check (2026-12-25). Only an explicit sign-out clears it.
    const username = read.username ?? (read.loggedIn !== false && manual ? String(manual).replace(/^@/, "") : undefined)
      ?? (read.loggedIn !== false ? before : undefined);
    const out = !username && read.loggedIn === false;
    p.tiktok = { loggedIn: username ? true : read.loggedIn, username, displayName: read.displayName, checkedAt: new Date().toISOString(),
      // Who was signed in before it signed out (or TikTok asked to verify again), so the owner is told which account.
      ...(out && before ? { lastUsername: before, outSince: p.tiktok?.outSince ?? new Date().toISOString() } : {}) };
    if (username) console.log(`TikTok di jendela ${p.id}: @${username}`);
  }
  save();
  return true;
}
setTimeout(function tiktokLoop() {
  checkTikTok().catch(() => {}).finally(() =>
    // No posting window known: re-check in a minute, not an hour, so a
    // restart/update cannot strand the posting queue (2026-12-25).
    setTimeout(tiktokLoop, tiktokWindows().length ? TIKTOK_CHECK_MS : 60_000).unref());
}, 90_000).unref();
// Worker hook: postNext found no TikTok account to claim for. Re-read the
// sign-in now (throttled) instead of silently returning until the hourly
// check; the next worker tick then claims with the recovered username.
let lastEnsurePostAccounts = 0;
async function ensurePostAccounts() {
  if (tiktokWindows().length || isPosting() || isRendering() || isControlling()) return;
  if (Date.now() - lastEnsurePostAccounts < 60_000) return;
  lastEnsurePostAccounts = Date.now();
  await checkTikTok(true).catch(() => {});
}
const tiktokWindows = () => profiles.filter(p => typeof p.cdpPort === "number" && p.tiktok?.username && !tiktokExcluded(p.tiktok.username) && p.tiktok.loggedIn !== false && p.status !== "DISCONNECTED");
// Posts one claimed video in the window of its TikTok account, then puts Flow's tab in front again.
async function postVideo(job, bytes, cover) {
  updateExcludedAccounts(job);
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
    await refreshLearnedSteps().catch(() => {});
    const result = await postToTikTok({ port: profile.cdpPort, videoPath, caption: job.caption, privacy: job.privacy, product: job.product, scheduleAt, username: profile.tiktok.username, coverPath,
      jobId: job.id, debugDir: join(root, "post-debug"), log: line => console.log(line), locate, learned: learnedSteps, onAdapt: adaptNote });
    // Self-healing: a selector learned from the changed UI is stored
    // (server + local) only now, after filled -> results -> attached
    // verified inside the post; the panel says so in plain words.
    if (result?.learned) await saveLearnedSelector(result.learned).catch(() => {});
    // Whatever TikTok changed is handled now: earlier failures of its steps are over.
    maintenance.resolve("tiktok:");
    console.log(result?.scheduled ? `Terjadwal di TikTok @${profile.tiktok.username}` : `Terposting di @${profile.tiktok.username}${result?.url ? ": " + result.url : ""}`);
    return result;
  } catch (error) {
    console.error(`Posting gagal (${error?.step ?? "?"}): ${error?.message}`);
    // A step whose element TikTok moved and that could not be found again (adaptNote already told the ones it tried).
    const code = String(error?.message ?? "");
    const uiDetail = typeof error?.detail === "string" && error.detail.includes("tampilan terlihat")
      ? " Bukti tampilan yang tercatat: " + error.detail.replace(/\d{9,}/g, "[angka]").slice(0, 560) : "";
    if ((/^ui_changed_/.test(code) && (!adaptTried.has(error?.step) || uiDetail)) || code === "ai_label_not_set") maintenance.note({ id: "tiktok:" + (error?.step ?? "post"), label: "Tampilan TikTok Studio",
      state: "failed", note: `TikTok mengubah tampilan ${stepName(error?.step)} dan Asiko belum bisa menemukannya, jadi posting berhenti di langkah ini. Video ditahan (tidak diposting tanpa keranjang kuning/label AI) dan dicoba lagi terbatas; retry yang sama tidak memperbaiki tampilan baru, jadi bila tetap gagal connector perlu diperbarui (laporkan ke pengembang Asiko).${uiDetail}` });
    // A learned selector that stops working is counted server-side; the
    // second failure rolls it back so the next post re-learns.
    if (code === "ui_changed_product_search" && learnedSteps.product_search?.length)
      await noteLearnedFailure("product_search").catch(() => {});
    adaptTried.clear();
    if (error?.message === "tiktok_login_required") { profile.tiktok = { ...profile.tiktok, loggedIn: false, lastUsername: profile.tiktok?.username, outSince: new Date().toISOString() }; save(); }
    throw error;
  } finally {
    await rm(videoPath, { force: true }).catch(() => {});
    if (coverPath) await rm(coverPath, { force: true }).catch(() => {});
    await activateFlow(profile.cdpPort);
  }
}
// Anti-double-post: check TikTok Studio for an uncertain post before the
// server requeues it. Read-only; nothing is uploaded here.
async function verifyPost(job) {
  updateExcludedAccounts(job);
  const profile = tiktokWindows().find(p => p.tiktok.username.toLowerCase() === String(job.username).toLowerCase());
  if (!profile) return { outcome: "unknown" };
  console.log(`Memeriksa TikTok Studio @${profile.tiktok.username}: video uncertain sudah tayang/terjadwal atau belum`);
  try {
    return await checkTikTokPresence({ port: profile.cdpPort, caption: job.caption, username: profile.tiktok.username, product: job.product, proofOnly: !!job.proofOnly, log: line => console.log(line) });
  } finally {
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
// Refreshes the guard snapshot. Open windows are counted by actually asking
// each Chrome debugging port (a remembered status can claim a dead window is
// open, or miss one the owner started by hand); active windows are the ones
// producing right now (render/post). A refresh that hangs or fails
// invalidates the snapshot: the fail-safe stale hold applies and is reported
// to the server in the status payload, instead of the old healthy snapshot
// living on. While held for RAM/swap with nothing producing, idle Chrome
// windows beyond the active-window ceiling are closed to shed load — the
// kept window(s) and any running work are untouched, and a closed window
// is marked guardClosed and reopened automatically once the hold clears.
let lastIdleCloseAt = 0;
let lastHeldLog = "";
let lastGuardReopenAt = 0;
let guardReopening = false;
async function closeIdleWindowsWhenHeld(snapshot) {
  if (!snapshot.held || isRendering() || isPosting() || isControlling() || maintenanceBusy) return;
  if (!snapshot.reasons?.some(item => /^(ram_|swap_)/.test(item.code))) return;
  if (Date.now() - lastIdleCloseAt < 5 * 60_000) return;
  const answering = [];
  for (const profile of profiles) {
    if (typeof profile.cdpPort === "number" && await chromeAnswers(profile.cdpPort)) answering.push(profile);
  }
  // Keep the window(s) holding a TikTok sign-in / most accounts; close
  // the rest and remember the debt on the profile (persisted), so the
  // window is reopened by itself once the hold clears — also after a
  // connector restart during the hold.
  const idle = planIdleWindowClose(answering, snapshot.maxActiveWindows);
  if (!idle.length) return;
  lastIdleCloseAt = Date.now();
  for (const profile of idle) {
    console.log(`Mesin ditahan (${snapshot.reasons.map(item => item.label).join("; ")}): jendela Chrome idle ${profile.id} ditutup agar mesin pulih; dibuka lagi otomatis setelah mesin pulih.`);
    await stopChrome(profileDir(profile)).catch(() => false);
    profile.status = "DISCONNECTED";
    profile.guardClosed = true;
    profile.chromeDeadReason = "resource_held";
    profile.chromeDeadSince = profile.chromeDeadSince ?? new Date().toISOString();
  }
  save();
}
// Reopens guard-closed windows one at a time once the hold has cleared
// (checked on every resource refresh): the accounts in those windows
// return to the pool/status without a manual open or a restart.
async function reopenGuardClosedWindows(snapshot) {
  if (guardReopening) return;
  const profile = nextGuardReopen(profiles, {
    held: snapshot.held,
    busy: isRendering() || isPosting() || isControlling() || maintenanceBusy,
    lastReopenAt: lastGuardReopenAt,
  });
  if (!profile) return;
  guardReopening = true;
  lastGuardReopenAt = Date.now();
  try {
    console.log(`Mesin pulih: jendela Chrome ${profile.id} yang ditutup penjaga sumber daya dibuka lagi.`);
    await open(profile);
    save();
    // Its accounts are read again so the pool/status see them at once.
    rescan(true).catch(() => {});
    checkTikTok().catch(() => {});
  } catch (error) {
    profile.guardClosed = true;
    profile.guardReopenFailedAt = Date.now();
    save();
    console.log(`Jendela Chrome ${profile.id} belum bisa dibuka lagi (${error.message}); dicoba lagi nanti.`);
  } finally { guardReopening = false; }
}
async function refreshResources() {
  const withPort = profiles.filter(p => typeof p.cdpPort === "number");
  const openWindows = (await Promise.all(withPort.map(p => chromeAnswers(p.cdpPort))))
    .filter(Boolean).length;
  const activeWindows = (isRendering() ? 1 : 0) + (isPosting() ? 1 : 0);
  try {
    const next = await Promise.race([
      readResources({ root, openWindows, activeWindows,
        wasHeld: resourceGuard.wasHeldForHysteresis() }),
      new Promise((_, reject) => setTimeout(() => reject(Error("resource_read_timeout")), 10_000)),
    ]);
    const applied = resourceGuard.update(next);
    const logKey = applied.held ? applied.reason ?? "held" : "";
    if (logKey !== lastHeldLog) {
      lastHeldLog = logKey;
      if (applied.held) console.log("Resource guard menahan pekerjaan baru: " + applied.reason);
      else console.log("Resource guard: mesin pulih, pekerjaan baru jalan lagi.");
    }
    if (applied.held) void closeIdleWindowsWhenHeld(applied).catch(() => {});
    else void reopenGuardClosedWindows(applied).catch(() => {});
    return applied;
  } catch {
    return resourceGuard.fail();
  }
}

// Transient problems clear themselves when their rest ends, in every
// report/claim view, so affinity can claim the account again and prove
// recovery instead of waiting for a manual rescan.
function recoverProblems() {
  let changed = false;
  for (const p of profiles) {
    if (Array.isArray(p.accounts) &&
      recoverProblemAccounts(p.accounts, a => restingUntilOf(p, a), Date.now(),
        { refreshedAt: Date.parse(p.lastSeen ?? "") || 0 })) changed = true;
  }
  if (changed) save();
}

function statusPayload() {
  recoverProblems();
  return { ok: true, online: true, machine: machineName(), version: connectorVersionInfo().version, release: connectorVersionInfo().release, briefVersion: CONNECTOR_BRIEF_VERSION,
    resources: resourceGuard.current(),
    // Revoked accounts this connector is honouring (server-sent, persisted).
    excludedAccounts: [...excludedAccounts],
    profiles: profiles.map(p => ({ id: p.id, status: p.status, credits: p.credits, creditsReadAt: (Array.isArray(p.accounts) ? p.accounts.find(a => a.account === p.account)?.creditsReadAt : undefined) ?? null, account: p.account, lastSeen: p.lastSeen, scanState: p.scanState ?? null, scanReason: p.scanReason ?? null, scannedAt: p.scannedAt ?? null, scanProgress: p.scanProgress ?? null, chromeDeadSince: p.chromeDeadSince ?? null, chromeDeadReason: p.chromeDeadReason ?? null, chromeReopenNextAt: p.chromeReopenNextAt ?? null,
      accounts: Array.isArray(p.accounts) ? p.accounts.map(a => {
        const restingUntil = restingUntilOf(p, a);
        return { ...a, refreshAt: refreshAtOf(a.refresh, a.refreshKind),
          resting: restingUntil > Date.now(),
          ...(restingUntil > Date.now() ? { restingUntil } : {}) };
      }) : p.accounts })),
    // TikTok accounts signed in to this machine's windows: Asiko posts to them here (only the public username).
    tiktok: tiktokWindows().map(p => ({ profileId: p.id, username: p.tiktok.username, displayName: p.tiktok.displayName })),
    // Accounts that were signed in to a window and are no longer (Flow: missed by two scans; TikTok: signed out).
    signedOut: signedOutList(),
    // This connector can show its window in the dashboard ("Layar connector").
    screen: true,
    // The maintenance agent's last run and its recent repairs and failures (maintenance.mjs), shown on the Beranda.
    maintenance: maintenance.report(),
    // Self-update lane state (update-lane.mjs): checking/downloading/
    // restarting/waiting_idle/failed/current, so a stuck update is visible.
    update: updateStatus,
    // Auto-scan cadence state (every 5 min per connector): last/next run
    // and the deferral reason, so stale balances always say why.
    uiWatch: { everyMs: UI_WATCH_EVERY_MS, heartbeat: uiWatchState, windows: profiles.filter(p => p.uiWatch).map(p => ({ profileId: p.id,
      flow: p.uiWatch.flow ? { hash: p.uiWatch.flow.hash, at: p.uiWatch.flow.at, changedAt: p.uiWatch.flow.changedAt ?? null } : null,
      tiktok: p.uiWatch.tiktok ? { hash: p.uiWatch.tiktok.hash, at: p.uiWatch.tiktok.at, changedAt: p.uiWatch.tiktok.changedAt ?? null } : null })) },
    autoScan: { ...autoScanState, batchSize: scanBatchSize(totalmem()), paceMs: scanPaceMs(totalmem()), totalMemGb: Math.round(totalmem() / 1024 ** 3 * 10) / 10, oldestBalanceReadAt: (() => { const at = oldestBalanceReadAt(profiles.flatMap(p => p.accounts ?? [])); return at ? new Date(at).toISOString() : null; })() },
    worker: { running: worker.state.running, configured: !!startupWorkerSettings.server, renderer: !!renderer.settings.pilot,
      busy: isRendering() || isPosting(), posting: isPosting(), controlling: isControlling(), maintenance: maintenanceBusy, storyboardBlocked: storyboardBlockReason(), lastError: worker.state.lastError, handled: worker.state.handled, failed: worker.state.failed, posted: worker.state.posted } };
}
// Renders on the chosen account; when that account's Flow page is not ready (checked before any credit is spent),
// the account rests for 30 minutes and the next account that can pay is tried.
// A Flow window whose Chrome no longer answers on its debugging port (seen 2026-12-05: "connectOverCDP: Timeout
// 30000ms … retrieving websocket") is started again, at most once every 10 minutes per window. Nothing was generated
// yet, so nothing was paid; the server queues the video again by itself (flow_unreachable).
const restarted = new Map();
const answers = chromeAnswers;
async function reviveWindow(profile, force = false) {
  // Restarting Chrome is load: while held, a dead window stays dead until
  // the machine recovers (maintenance retries then).
  if (loadHeld()) return false;
  const owner = profiles.find(p => p.id === profile.id);
  if (!owner || !force && (restarted.get(owner.id) ?? 0) > Date.now() - 10 * 60_000) return false;
  restarted.set(owner.id, Date.now());
  console.log(`Chrome jendela Flow ${owner.id} tidak menjawab; dinyalakan ulang.`);
  await stopChrome(profileDir(owner)).catch(() => false);
  await new Promise(resolve => setTimeout(resolve, 2000));
  await open(owner).catch(error => console.log("Chrome gagal dinyalakan ulang: " + error.message));
  rescan(true).catch(() => {});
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
        if (known) { known.credits = after; known.creditsReadAt = new Date().toISOString(); }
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
      // Proven-insufficient / unreadable balance on this account: try the
      // next account; when none can pay the job parks waiting for a
      // refill/readable balance (charged:0), never a permanent failure.
      const balanceWait = error?.message === "insufficient_credits" || error?.message === "flow_balance_wait";
      if (error?.message !== "flow_not_ready" && !limited && !balanceWait) throw error;
      // flow_not_ready signed-in with NO project open is a window fault,
      // not this account's fault (same classification PR #116 gave the
      // storyboard draw path; the render path still rested the healthy
      // account 5 minutes and rotated — review 2026-12-24). Open a
      // project and retry the SAME account once; if it still will not
      // open, throw as infra without resting anyone.
      const rotation = drawRotationFor(error?.message, error);
      if (rotation.windowFault) {
        if (tries < 2 && await openFirstProject(current.cdpPort, current.authUser).catch(() => false)) continue;
        throw error;
      }
      const owner = profiles.find(p => p.id === current.id);
      const known = (owner?.accounts ?? []).find(a => a.authUser === current.authUser);
      const refill = limited ? Date.parse(refreshAtOf(known?.refresh, known?.refreshKind) ?? "") : NaN;
      const restUntil = limited ? (Number.isFinite(refill) && refill > Date.now() ? refill : Date.now() + 6 * 3600_000) : Date.now() + 5 * 60_000; // UI/balance hiccup: short rest, retry soon
      if (known) recordAccountProblem(known, limited ? "flow_usage_limit" : "flow_not_ready", Date.now(), restUntil - Date.now());
      setRest(owner ?? current, current, restUntil);
      if (slotConstraintOf(job)) {
        // Slot job: flow_not_ready / usage limit is NOT the approved fallback case (only a proven
        // insufficient active balance is), so the job never moves to another account here. Both errors
        // are raised before any credit is spent; if billing says otherwise, the error travels as a
        // terminal failure with its billing instead of parking a charged job to render again.
        // Scene-aware, like the worker: a charged:0 attestation never
        // masks a billing total or per-scene charges.
        const sceneCharged = Array.isArray(error?.billing?.scenes)
          ? error.billing.scenes.reduce((sum, scene) => sum +
              (Number.isFinite(scene?.charged) && scene.charged > 0 ? scene.charged : 0), 0)
          : 0;
        const attested = [error?.charged, error?.billing?.charged,
          sceneCharged > 0 ? sceneCharged : undefined]
          .filter(value => Number.isFinite(value));
        const charged = attested.length ? Math.max(...attested) : undefined;
        if (charged !== undefined && charged !== 0) throw error;
        if (error?.billing && charged === undefined) throw error;
        console.log(limited ? `Akun Flow ${current.account ?? current.id} mencapai batas pemakaian Google; video slot menunggu, tidak pindah akun.` : `Akun Flow ${current.account ?? current.id} belum siap (login/proyek); video slot menunggu, tidak pindah akun.`);
        throw Object.assign(new Error("active_flow_slot_not_ready"),
          { fail: true, wait: true, charged: 0, ...(error?.billing ? { billing: error.billing } : {}) });
      }
      if (tries >= 3) throw balanceWait
        ? Object.assign(new Error("flow_balance_wait"), { fail: true, wait: true, charged: 0 })
        : error;
      console.log(limited ? `Akun Flow ${current.account ?? current.id} mencapai batas pemakaian Google; mencoba akun lain.` : `Akun Flow ${current.account ?? current.id} belum siap (login/proyek); mencoba akun lain.`);
      const next = await takeAccount(Number(job.credits ?? 0), job).catch(error2 => {
        if (error2?.wait) throw error2;
        return undefined;
      });
      if (!next) throw balanceWait
        ? Object.assign(new Error("flow_balance_wait"), { fail: true, wait: true, charged: 0 })
        : error;
      current = next;
    }
  }
}
// One 0-credit still, rotating accounts on account-shaped failures
// (audit 2026-12-21): usage limit, policy refusal, timeout, UI change,
// a price quote above 0, unreachable host/queue all rest that account
// briefly and try the next, at most DRAW_MAX_ACCOUNTS accounts. The
// mapped known code of the LAST failure is what the server hears —
// never a generic storyboard_failed that hides the diagnosis. A
// non-account failure (prompt/reference/finish) does not rotate.
async function drawStillWithRotation(draw) {
  let lastCode = "no_profile";
  for (let tries = 0; tries < DRAW_MAX_ACCOUNTS; tries++) {
    const profile = await takeAccount(0).catch(() => undefined);
    if (!profile) break;
    try { return await draw(profile); }
    catch (error) {
      lastCode = mapFlowFailCode(error?.message, "storyboard_failed");
      const rotation = drawRotationFor(lastCode, error);
      if (!rotation.rotate) throw Object.assign(new Error(lastCode), { fail: true });
      setRest(profile, profile, Date.now() + rotation.restMs);
    }
  }
  throw Object.assign(new Error(lastCode), { fail: true });
}
// A character picture for the Karakter page: any ready account will do, since Flow charges 0 credits for images.
async function drawCharacter(prompt) {
  return drawStillWithRotation(profile => renderer.renderImage(prompt, profile));
}
// A storyboard scene still / thumbnail: drawn in Flow (0 credits) from the
// real product photo as reference, vertical 9:16.
async function drawStoryboard(prompt, reference) {
  return drawStillWithRotation(profile => renderer.renderImage(prompt, profile,
    { aspectRatio: "9:16", project: "AsKO-storyboard",
      ...(reference ? { referenceImages: [reference] } : {}) }));
}
// ---------- THE MAINTENANCE AGENT (maintenance.mjs) ----------
// Checks and repairs while nothing renders or posts: every 30 minutes, and soon after a step failed because TikTok or
// Flow changed, or a window stopped answering. Renders and posts wait while it works (canClaim, postAccounts).
const appDir = dirname(fileURLToPath(import.meta.url));
// Cached briefly only: if the app folder is swapped without a restart,
// /health and reports must not keep vouching for the old bundle forever.
let versionInfoCache = null;
const connectorVersionInfo = () => {
  if (!versionInfoCache || Date.now() - versionInfoCache.at > 30_000) {
    versionInfoCache = { at: Date.now(),
      version: bundleVersion(appDir), release: bundleRelease(appDir) };
  }
  return versionInfoCache;
};
let maintenanceBusy = false;
let restartAfterUpdate = false;
// Self-update lane state, reported to the dashboard (statusPayload.update).
let updateStatus = { state: "waiting", at: new Date().toISOString() };
let updateInFlight = null;
let nextUpdateAt = Date.now() + 5_000;
const setUpdateStatus = (state, extra = {}) => {
  updateStatus = { state, at: new Date().toISOString(), ...extra };
  console.log(`Pembaruan connector: ${state}${extra.toRelease ? " ke rilis " + extra.toRelease : ""}${extra.note ? " — " + extra.note : ""}`);
};
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitAnswer(port, ms = 45_000) { for (const until = Date.now() + ms; Date.now() < until; await settle(3000)) if (await answers(port)) return true; return false; }
const serverAuth = () => String(screenSettings.password ?? "").startsWith("asikoc_") ? "Bearer " + screenSettings.password : "Basic " + Buffer.from("owner:" + (screenSettings.password ?? "")).toString("base64");
// Linux systemd and the Windows supervisor (start-connector.ps1) restart
// the connector after it exits for an update. Windows without the
// supervisor marker never self-updates (nothing would restart it).
const windowsSupervised = process.platform === "win32" && process.env.ASKO_WINDOWS_SUPERVISED === "1";
const autoUpdate = ((process.platform === "linux" && !!process.env.INVOCATION_ID) || windowsSupervised)
  && process.env.ASKO_AUTO_UPDATE !== "0";
export const UPDATE_EXIT_CODE = 75;
let lastTikTokProbe = 0, lastFlowCheck = 0, flowFailed = false;
// Steps of a TikTok post as the owner knows them.
const STEP_NAMES = { open: "halaman TikTok Studio", upload: "kolom unggah video", processing: "tanda video selesai diproses", caption: "kolom caption",
  privacy: "pilihan siapa yang bisa menonton", privacy_option: "pilihan siapa yang bisa menonton", add_link: "tombol Add link (keranjang kuning)",
  product_search: "kolom cari produk", product_next: "tombol Next di daftar produk", product_add: "tombol Add produk", schedule_option: "pilihan Schedule",
  ai_label: "tombol AI-generated content", content_check: "pengecekan konten", schedule_date: "kolom tanggal Schedule", schedule_time: "kolom jam Schedule", schedule_calendar: "kalender Schedule", schedule_hour: "pilihan jam Schedule", schedule_minute: "pilihan menit Schedule", post: "tombol Post" };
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
// SELF-HEALING SELECTORS (server: lib/learned-selectors). Before a post
// the connector reads the learned ways from the server (they win over the
// local file); after a verified attach it stores the new way there with
// release + time + proof. Failure of a learned way is counted server-side
// and rolled back on the second failure. No cookies/session/passwords
// ever travel here — only a bounded selector spec and proof flags.
async function learnedApi(body) {
  if (!screenSettings.server) return null;
  const response = await fetch(screenSettings.server.replace(/\/$/, "") + "/api/connector/learned-selectors", {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { authorization: serverAuth(), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  return response?.ok ? response.json().catch(() => null) : null;
}
async function refreshLearnedSteps() {
  const answer = await learnedApi(null);
  for (const [step, item] of Object.entries(answer?.learned ?? {}))
    if (item?.spec) learnedSteps[step] = [item.spec];
}
async function saveLearnedSelector(learned) {
  learnedSteps[learned.step] = [learned.spec];
  await writeFile(learnedFile, JSON.stringify(learnedSteps)).catch(() => {});
  const saved = await learnedApi({ ...learned, release: bundleRelease(appDir) });
  const when = new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  maintenance.note({ id: "tiktok:" + learned.step, label: "Tampilan TikTok Studio", state: "adapted",
    note: `Connector belajar tampilan baru TikTok: ${stepName(learned.step)} ditemukan lewat “${String(learned.via ?? "pemindaian panel produk").slice(0, 60)}”, terverifikasi kolom terisi, hasil produk muncul, dan produk terpasang keranjang kuning (${when} WIB). Cara ini disimpan di server dan dipakai lebih dulu mulai posting berikutnya; bila gagal lagi connector belajar ulang dan cara lama dibatalkan otomatis. Tidak perlu tindakan.` });
  return saved;
}
async function noteLearnedFailure(step) {
  const answer = await learnedApi({ action: "failure", step });
  if (answer?.rolledBack) {
    delete learnedSteps[step];
    await writeFile(learnedFile, JSON.stringify(learnedSteps)).catch(() => {});
    maintenance.note({ id: "tiktok:" + step, label: "Tampilan TikTok Studio", state: "failed",
      note: `Cara lama connector menemukan ${stepName(step)} sudah tidak cocok dengan tampilan TikTok dan dibatalkan (rollback). Posting berikutnya connector memindai panel produk dan belajar lagi dari tampilan yang sekarang.` });
  }
  return answer;
}
async function adaptNote(result) {
  adaptTried.add(result.step);
  if (result.ok) {
    maintenance.note({ id: "tiktok:" + result.step, label: "Tampilan TikTok Studio", state: "adapted",
      note: `Connector belajar tampilan baru TikTok: ${stepName(result.step)} ditemukan lagi (tulisan “${String(result.text ?? "").slice(0, 40)}”). Cara ini baru disimpan sesudah produk terverifikasi terpasang keranjang kuning.` });
  } else maintenance.note({ id: "tiktok:" + result.step, label: "Tampilan TikTok Studio", state: "failed",
    note: `TikTok mengubah tampilan ${stepName(result.step)} dan Asiko belum bisa menemukannya, jadi posting berhenti di langkah ini. Video ditahan (tidak diposting tanpa keranjang kuning/label AI) dan dicoba lagi terbatas; retry yang sama tidak memperbaiki tampilan baru, jadi bila tetap gagal connector perlu diperbarui (laporkan ke pengembang Asiko).` +
      (result.reason === "gemini_browser_mode" ? " Gemini tersambung mode browser saja, jadi pencarian otomatis server tidak bisa dipakai."
        : /gemini/.test(String(result.reason)) ? " Gemini belum tersambung di Asiko, jadi pencarian otomatis tidak bisa dipakai." : "") });
}
// THE SELF-UPDATE LANE (update-lane.mjs): runs on its own timer, never
// behind maintenance, the account scan, or the resource guard. A held VPS
// must still receive the fix for the hold. Only a render/post in flight or
// the owner in the window makes it wait (restart would kill real work).
async function runUpdateCheck() {
  if (updateInFlight) return updateInFlight;
  updateInFlight = (async () => {
    if (!autoUpdate || !screenSettings.server) { setUpdateStatus("off"); return null; }
    if (isRendering() || isPosting() || isControlling()) {
      setUpdateStatus("waiting_idle", { fromRelease: bundleRelease(appDir) });
      nextUpdateAt = Date.now() + UPDATE_BUSY_RETRY_MS;
      return null;
    }
    setUpdateStatus("checking", { fromRelease: bundleRelease(appDir) });
    const server = screenSettings.server.replace(/\/$/, "");
    let versionFail = "server tidak menjawab cek versi";
    const answer = await fetch(server + "/api/connector/bundle?version=1", { headers: { authorization: serverAuth() }, redirect: "error", signal: AbortSignal.timeout(20_000) })
      .then(response => { if (!response.ok) { versionFail = `cek versi ditolak server (HTTP ${response.status})`; return null; } return response.json(); })
      .catch(error => { versionFail = `cek versi gagal (${String(error?.name ?? "jaringan")})`; return null; });
    if (!answer?.version) {
      setUpdateStatus("failed", { fromRelease: bundleRelease(appDir), note: versionFail });
      nextUpdateAt = Date.now() + UPDATE_RETRY_MS;
      return { state: "failed", note: "Cek pembaruan connector gagal: server tidak menjawab. Dicoba lagi otomatis." };
    }
    const mine = bundleVersion(appDir);
    const decision = bundleUpdateDecision({ mineVersion: mine,
      mineRelease: bundleRelease(appDir), serverVersion: answer.version,
      serverRelease: answer.release });
    if (decision === "same") { setUpdateStatus("current", { fromRelease: bundleRelease(appDir), toRelease: answer.release }); nextUpdateAt = Date.now() + UPDATE_CHECK_EVERY_MS; return { state: "ok", note: `Versi ${mine} (rilis ${bundleRelease(appDir)}), sama dengan server.` }; }
    // Never downgrade: a connector installed manually ahead of the web
    // deploy keeps its newer release; the old server's bundle is refused
    // here and again inside selfUpdate. ASKO_AUTO_UPDATE=0 during the
    // connector-first gap remains the runbook instruction.
    if (decision === "downgrade_refused") {
      setUpdateStatus("current", { fromRelease: bundleRelease(appDir), toRelease: answer.release, note: "connector lebih baru dari server; downgrade ditolak" });
      nextUpdateAt = Date.now() + UPDATE_CHECK_EVERY_MS;
      return { state: "ok", note: `Connector terpasang rilis ${bundleRelease(appDir)} lebih baru dari bundle server rilis ${answer.release}; tidak diturunkan (downgrade ditolak).` };
    }
    // Same release, different hash: report the divergence as a failure,
    // never "ok" — the fleet must not silently split. Bumping VERSION on
    // the changed bundle (or reinstalling the server archive) converges it.
    if (decision === "same_release_diverged") {
      setUpdateStatus("diverged", { fromRelease: bundleRelease(appDir), toRelease: answer.release });
      nextUpdateAt = Date.now() + UPDATE_CHECK_EVERY_MS;
      return { state: "failed", note: `Bundle server rilis ${answer.release} sama dengan connector terpasang tetapi isinya berbeda (hash server ${answer.version}, terpasang ${mine}). Naikkan VERSION pada perubahan connector atau pasang ulang arsip dari server; connector tidak diperbarui otomatis agar tidak menimpa perubahan manual.` };
    }
    try {
      if (await freeBytes(root).catch(() => Infinity) < 100_000_000) throw new Error("ruang disk hampir habis");
      setUpdateStatus("downloading", { fromRelease: bundleRelease(appDir), toRelease: answer.release });
      const version = await selfUpdate({ appDir, server, auth: serverAuth(), expect: answer.version, log: line => console.log(line) });
      await writeFile(join(root, "update.json"), JSON.stringify({ from: mine, to: version, at: new Date().toISOString() }));
      restartAfterUpdate = true;
      setUpdateStatus("restarting", { fromRelease: bundleRelease(appDir), toRelease: answer.release });
      return { state: "repaired", note: `Connector diperbarui otomatis (versi ${mine} → ${version}) dengan perbaikan terbaru dari server, lalu dimulai ulang.` };
    } catch (error) {
      if (error?.code === "bundle_not_newer") {
        setUpdateStatus("current", { fromRelease: bundleRelease(appDir), note: "downgrade ditolak" });
        nextUpdateAt = Date.now() + UPDATE_CHECK_EVERY_MS;
        return { state: "ok", note: `Bundle server tidak lebih baru dari connector terpasang (rilis ${bundleRelease(appDir)}); downgrade ditolak, connector baru tetap berjalan.` };
      }
      if (error?.code === "bundle_same_release_diverged") {
        setUpdateStatus("diverged", { fromRelease: bundleRelease(appDir) });
        nextUpdateAt = Date.now() + UPDATE_CHECK_EVERY_MS;
        return { state: "failed", note: `Bundle server rilis sama dengan connector terpasang (rilis ${bundleRelease(appDir)}) tetapi isinya berbeda. Naikkan VERSION pada perubahan connector atau pasang ulang arsip dari server.` };
      }
      setUpdateStatus("failed", { fromRelease: bundleRelease(appDir), toRelease: answer.release, note: String(error?.message ?? error).slice(0, 120) });
      nextUpdateAt = Date.now() + UPDATE_RETRY_MS;
      return { state: "failed", note: `Pembaruan otomatis connector gagal (${String(error?.message ?? error).slice(0, 120)}). Connector lama tetap berjalan; jalankan perintah update connector di VPS.` };
    }

  })().finally(() => { updateInFlight = null; });
  return updateInFlight;
}
const maintenanceChecks = [
  { id: "chrome", label: "Jendela Chrome connector", run: async () => {
    const list = profiles.filter(p => typeof p.cdpPort === "number" && (process.env.ASKO_OPEN_PROFILES_ON_START === "1" || p.status !== "DISCONNECTED" || profileWasUsed(p)));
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
  { id: "update", label: "Versi connector", run: () => runUpdateCheck() },
];
const maintenance = createMaintenance({ checks: maintenanceChecks, file: join(root, "maintenance.json"), log: line => console.log(line),
  // A post/render that starts mid-run wins: remaining probes wait for
  // the next maintenance slot instead of holding the window.
  shouldStop: () => isPosting() || isRendering() });
// After a self-update: was the new version really started?
try {
  const done = JSON.parse(readFileSync(join(root, "update.json"), "utf8"));
  await rm(join(root, "update.json"), { force: true });
  if (done?.to && bundleVersion(appDir) !== done.to) maintenance.note({ id: "update", label: "Versi connector", state: "failed",
    note: `Pembaruan connector ke versi ${done.to} tidak terpasang. Jalankan perintah update connector di VPS.` });
} catch { /* no update was waiting */ }
const triggers = new Set();
let seenError = null;
let lastHeldUpdateAt = 0;
async function runMaintenance() {
  // While the resource guard holds the machine, maintenance probes (Chrome
  // revive, TikTok/Flow pages) are load and wait; disk cleanup runs
  // because freeing space helps recovery, and the self-update check runs
  // on a long cooldown (never when the hold is about disk space) so a
  // machine held by a guard bug can still receive the guard's fix.
  // Pending triggers are kept for the first full run after the hold clears.
  const held = loadHeld();
  const trigger = held ? "resource-held" : triggers.size ? [...triggers].join("+") : "jadwal";
  if (!held) triggers.clear();
  const only = maintenanceOnlyWhileHeld({ held,
    reasons: resourceGuard.current().reasons, lastHeldUpdateAt });
  // A window check or account scan already under way finishes first, so it never moves the Flow tab mid-check.
  // The disk+update subset touches no Flow tab: it must not queue behind a
  // long account scan, or the fix for a held machine arrives late.
  // maintenanceBusy is set only once the checks really run: while merely
  // WAITING for a long account scan it used to block postAccounts, and
  // with a scan every 5 minutes on a slow VPS posting starved behind
  // maintenance that had not even started (2026-12-19 Sepatu retry
  // never claimed). Posting/rendering may claim during the wait; if one
  // started meanwhile, maintenance yields and retries next interval.
  const tabFreeSubset = only && only.every(id => id === "disk" || id === "update");
  if (cycle && !tabFreeSubset) await cycle.catch(() => {});
  if (!tabFreeSubset && (isRendering() || isPosting() || isControlling())) {
    if (!held) triggers.add(trigger);
    return;
  }
  maintenanceBusy = true;
  try {
    await maintenance.run(trigger, only ? { only } : {});
    // Cooldown starts only once the update check really ran.
    if (only?.includes("update")) lastHeldUpdateAt = Date.now();
  }
  catch (error) { console.error("Perawatan berhenti: " + error?.message); }
  finally { maintenanceBusy = false; }
  // The new version starts as soon as this one exits (systemd: Restart=always).
  if (restartAfterUpdate && !isRendering() && !isPosting() && !isControlling()) setTimeout(() => process.exit(windowsSupervised ? 75 : 0), 3000);
}
if (process.env.ASKO_MAINTENANCE !== "0") setInterval(() => {
  // A step that failed because a page changed or a window stopped answering: checked soon, not in 30 minutes.
  const error = String(worker.state.lastError ?? "");
  if (error && error !== seenError) {
    if (/ui_changed_|ai_label_not_set|chrome_unreachable|cdp_unreachable|tiktok_window_missing|browser_step_failed/.test(error)) triggers.add("tiktok");
    if (/flow_ui_changed|flow_unreachable/.test(error)) triggers.add("flow");
  }
  seenError = error;
  if (maintenanceBusy || restartAfterUpdate || isRendering() || isPosting() || isControlling()) {
    // A busy machine must not lag releases forever (audit 2026-12-18: VPS and
    // Desktop both behind): remember the update check is due and run it the
    // moment the job ends, instead of waiting for the next 30-minute slot.
    if (Date.now() - maintenance.lastRunAt() >= 15 * 60_000) triggers.add("update-due");
    return;
  }
  // Held: periodic disk cleanup / cooled-down update (runMaintenance limits itself);
  // error triggers wait for the full run after recovery.
  if (loadHeld()) {
    const only = maintenanceOnlyWhileHeld({ held: true,
      reasons: resourceGuard.current().reasons, lastHeldUpdateAt });
    if (Date.now() - maintenance.lastRunAt() >= MAINTENANCE_EVERY_MS ||
        only?.includes("update")) void runMaintenance();
    return;
  }
  if (triggers.size || Date.now() - maintenance.lastRunAt() >= MAINTENANCE_EVERY_MS) void runMaintenance();
}, 60_000).unref();
// A machine that cannot render yet (no Flow pilot configured, or no Flow window) only reports its state: it does not
// take jobs, so a second machine being set up never takes work away from the one that can do it.
// Nor while the owner works in the window from the dashboard.
void refreshResources();
setInterval(() => { void refreshResources(); }, 15_000).unref();
// Chrome watchdog: a used window whose Chrome died is reopened by itself
// (backoff 1/2/5/10/15 min), one at a time, never while held or while a
// render/post/maintenance run is in flight. A window that answers again
// (Chrome survived a connector restart, or the owner reopened it) heals
// its status and is rescanned. This is the permanent fix for a profile
// sitting DISCONNECTED until someone presses "Buka Chrome/Flow".
let watchdogRunning = false;
async function chromeWatchdog() {
  if (watchdogRunning) return;
  watchdogRunning = true;
  try {
    const answering = new Set();
    for (const profile of profiles) {
      if (typeof profile.cdpPort !== "number") continue;
      if (await chromeAnswers(profile.cdpPort)) {
        answering.add(profile.id);
        if (profile.status === "DISCONNECTED" && profileWasUsed(profile)) {
          profile.status = "OPEN"; profile.lastSeen = new Date().toISOString();
          markChromeAlive(profile); save();
          console.log(`Chrome profil ${profile.id} menjawab lagi; status dipulihkan dan akun dipindai ulang.`);
          rescan(true).catch(() => {}); checkTikTok().catch(() => {});
          void worker.report().catch(() => {});
        }
      } else if (profileWasUsed(profile) && profile.status !== "DISCONNECTED" && !profile.guardClosed) {
        markChromeDead(profile, "chrome_unreachable");
        console.log(`Chrome profil ${profile.id} tidak menjawab; watchdog membuka lagi otomatis.`);
        void worker.report().catch(() => {});
      }
    }
    const busy = isRendering() || isPosting() || maintenanceBusy
      || (isControlling() && answering.size > 0);
    // One used window must come back even while resource-held: with zero
    // answering windows Flow can never become ready and storyboard/render
    // starve behind DISCONNECTED (2026-12-21). Extra windows still wait.
    const profile = nextWatchdogReopen(profiles,
      { held: loadHeld() && answering.size > 0, busy, answering });
    if (!profile) return;
    console.log(`Watchdog membuka lagi Chrome profil ${profile.id} (${chromeDeathNote(profile.chromeDeadReason)}); profil/sesi utuh.`);
    try {
      await open(profile, { forceOne: answering.size === 0 });
      save();
      rescan(true).catch(() => {}); checkTikTok().catch(() => {});
      void worker.report().catch(() => {});
    } catch (error) {
      profile.chromeReopenAttempts = (profile.chromeReopenAttempts ?? 0) + 1;
      profile.chromeReopenNextAt = Date.now() + watchdogBackoffMs(profile.chromeReopenAttempts);
      save();
      console.log(`Watchdog belum bisa membuka Chrome profil ${profile.id} (${error.message}); dicoba lagi ${new Date(profile.chromeReopenNextAt).toLocaleTimeString("id-ID")}.`);
      void worker.report().catch(() => {});
    }
  } finally { watchdogRunning = false; }
}
setTimeout(() => { void chromeWatchdog(); }, 20_000).unref();
setInterval(() => { void chromeWatchdog(); },
  Number(process.env.ASKO_CHROME_WATCHDOG_MS || 60_000)).unref();
const canClaim = () => !!renderer.settings.pilot && profiles.length > 0 && !isPosting() && !isControlling() && !maintenanceBusy && !restartAfterUpdate && !updateInFlight && !resourceHeld();
// 0-credit storyboard stills: render balance/resource hold must not strand
// Mukena storyboard/QC; only window conflicts stop drawing. The self-update
// check/download touches no Flow tab, so it must not block drawing either
// (it runs every 5 minutes); a pending restart still blocks, and the update
// lane restart itself waits while a draw is rendering. The blocker is named
// and reported, so "siap, menunggu pekerjaan" never hides a closed gate.
function storyboardBlockReason() {
  if (!renderer.settings.pilot) return "no_pilot";
  if (!profiles.some(windowReady)) return "no_window";
  if (cycle) return "scanning";
  if (isPosting()) return "posting";
  if (isControlling()) return "controlling";
  if (maintenanceBusy) return "maintenance";
  if (restartAfterUpdate) return "restart_pending";
  return null;
}
const canStoryboard = () => storyboardBlockReason() === null;
const worker = createWorker({ machine: machineName,
  connectorInfo: () => ({ release: connectorVersionInfo().release, hash: connectorVersionInfo().version, briefVersion: CONNECTOR_BRIEF_VERSION }),
  // Only accounts that could actually render right now are claimed for: a
  // resting, age-gated, or signed-out account must not pull a slot job onto
  // this machine only to park it (review PR #59, Tinggi 4). Recorded balance
  // is not filtered here — it can be stale after a refill, and the live
  // balance is read before any fallback decision.
  flowAccounts: () => allCandidates().filter(accountReady).map(a => a.account),
  // (account, window) pairs so a slot bound to a profileRef is only claimed
  // by the Chrome window that actually holds that account.
  // Every detected (account, window) pair with its readiness, not only
  // the ready ones: the server's affinity/fallback decision needs the
  // active account's credits/gate/problem/resting to tell "balance too
  // low, fallback may serve" from "not ready, wait".
  flowProfiles: () => { recoverProblems(); return allCandidates().map(a => {
    const restingUntil = restingUntilOf(a.profile, a);
    return { accountRef: a.account, profileRef: a.profile.id,
      credits: typeof a.credits === "number" ? a.credits : null,
      ...(a.gate ? { gate: a.gate } : {}),
      ...(a.problem ? { problem: String(a.problem).slice(0, 120) } : {}),
      resting: restingUntil > Date.now(),
      ...(restingUntil > Date.now() ? { restingUntil } : {}),
      status: a.profile.status };
  }); },
  pendingDir: join(root, "pending-deliveries"), drawCharacter, drawStoryboard, canClaim, canStoryboard, pickProfile: (credits, job) => takeAccount(credits, job), retake: (job, profile, shots) => renderer.retake(job, profile, shots), limit: Number(process.env.ASKO_WORKER_LIMIT || 0), report: () => statusPayload(),
  // Posting is NEVER held by the resource guard or a maintenance run:
  // a due video is light work in an already-open window, while render/
  // storyboard/scan (the load) stay held. Holding postAccounts on a
  // loaded VPS is what left Sepatu/Mukena/Jas Hujan unclaimed for an
  // hour with no post going out (2026-12-19); maintenance yields
  // between its checks once a post starts (shouldStop below), and the
  // Flow scan already yields at the next account boundary. Only the
  // owner in the window (Layar, max 3 min after last input) and a
  // pending self-update restart still defer a claim.
  postAccounts: () => isControlling() || restartAfterUpdate || updateInFlight ? [] : tiktokWindows().map(p => p.tiktok.username), ensurePostAccounts, postVideo, verifyPost,
  // The server's authoritative revoked-account list may ride on any claim or
  // report answer, not only on a job: the worker forwards those payloads here.
  onServerPayload: payload => updateExcludedAccounts(payload),
  excludedAccounts: () => [...excludedAccounts] });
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
// Self-update lane timer: every 30s it asks updateLaneDecision. Held,
// scanning and maintenance-busy never block it; a render/post in flight
// only delays the restart, never the check for long.
const updateLaneTick = () => {
  const decision = updateLaneDecision({
    autoUpdate, hasServer: !!screenSettings.server,
    busy: isRendering() || isPosting() || isControlling(),
    held: loadHeld(), scanning: !!cycle, maintenanceBusy,
    restartPending: restartAfterUpdate, nextAt: nextUpdateAt,
  });
  if (decision.action === "restart") {
    setUpdateStatus("restarting", { fromRelease: bundleRelease(appDir) });
    void worker.report().catch(() => {}).finally(() => setTimeout(() => process.exit(windowsSupervised ? 75 : 0), 1000));
  } else if (decision.action === "run") {
    void runUpdateCheck().then(() => worker.report().catch(() => {}));
  } else if (decision.action === "wait_idle" && updateStatus.state !== "waiting_idle") {
    setUpdateStatus("waiting_idle", { fromRelease: bundleRelease(appDir), note: decision.note });
    nextUpdateAt = Date.now() + UPDATE_BUSY_RETRY_MS;
  } else if (decision.action === "off" && updateStatus.state !== "off") {
    setUpdateStatus("off", { fromRelease: bundleRelease(appDir) });
  }
};
setInterval(updateLaneTick, 30_000).unref();
// Bootstrap: first check seconds after start, not after the first timer
// slot — a connector that only just restarted must rise promptly.
setTimeout(updateLaneTick, 5_000).unref();
const screen = createScreen({
  server: () => screenSettings.server,
  auth: () => screenSettings.password.startsWith("asikoc_") ? "Bearer " + screenSettings.password : "Basic " + Buffer.from("owner:" + screenSettings.password).toString("base64"),
  machine: machineName,
  windows: () => profiles.filter(p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED").map(p => ({ id: p.id, port: p.cdpPort })),
  busy: () => isPosting() ? "post" : isRendering() ? "render" : null,
  commands: { scan: () => scanNow(), scan_cancel: () => scanCancel(),
    // Dashboard "Buka Chrome/Flow": opens the first disconnected profile
    // (vps-1 on the VPS) without terminal; session/profile untouched.
    open_chrome: async () => {
      const profile = profiles.find(item => item.id === "vps-1" && item.status === "DISCONNECTED")
        ?? profiles.find(item => item.status === "DISCONNECTED")
        ?? profiles[0];
      if (!profile) throw Error("belum ada profil connector di mesin ini");
      await open(profile, { manual: true });
      rescan(true).catch(() => {}); checkTikTok().catch(() => {});
      return profile.id;
    },
    tiktok: async () => { if (loadHeld()) throw Error("Baca akun TikTok ditahan: " + heldReason()); return checkTikTok(true); } },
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
  window: () => loadHeld() ? undefined
    : (tiktokWindows()[0] ?? profiles.find(p => typeof p.cdpPort === "number" && p.status !== "DISCONNECTED"))?.cdpPort,
  log: line => console.log(line) });
if (process.env.ASKO_PRODUCT_GRAB !== "0") productGrab.start();

const server=http.createServer(async(req,res)=>{const url=new URL(req.url,"http://127.0.0.1:"+port); try {
  // Local API hardening: only loopback Host headers (anti DNS-rebinding) and
  // no cross-site browser calls. Local curl/scripts send no Origin and pass.
  const host=String(req.headers.host||"").toLowerCase();
  if(![`127.0.0.1:${port}`,`localhost:${port}`,"127.0.0.1","localhost"].includes(host)) return send(res,403,{code:"forbidden_host"});
  const origin=req.headers.origin;
  if(origin){ let ok=false; try{const o=new URL(origin); ok=(o.hostname==="127.0.0.1"||o.hostname==="localhost")&&(!o.port||Number(o.port)===port);}catch{} if(!ok) return send(res,403,{code:"forbidden_origin"}); }
  if(req.headers["sec-fetch-site"]==="cross-site") return send(res,403,{code:"forbidden_origin"});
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
    return send(res,200,{running:worker.state.running,configured:!!settings.server,renderer:!!renderer.settings.pilot,...worker.state,busy:isRendering() || isPosting(),update:updateStatus}); }
  if(req.method==="GET"&&url.pathname==="/"){ res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'self'; script-src 'unsafe-inline'"}); return res.end(pageHtml()); }
  if(req.method==="POST"&&url.pathname==="/refresh"){ if(loadHeld()) return send(res,409,{code:"resource_held",reason:heldReason()}); lastCycle = 0; const run = refresh(); if (run) await run; return send(res,200,profiles); }
  // Explicitly rescan every running window: useful after the user logs another Google account into it.
  if(req.method==="POST"&&url.pathname==="/scan"){ if(loadHeld()) return send(res,409,{code:"resource_held",reason:heldReason()}); lastCycle = 0; scanGeneration++; const run = refresh(true, { manual: true }); if (run) await run; return send(res,200,profiles); }
  // Reads the TikTok account of every window now (e.g. right after signing in to TikTok in the VNC window).
  if(req.method==="POST"&&url.pathname==="/tiktok"){ if(loadHeld()) return send(res,409,{code:"resource_held",reason:heldReason()}); if(isRendering()||isPosting()) return send(res,409,{code:"busy"}); await checkTikTok(); return send(res,200,profiles.map(p=>({id:p.id,tiktok:p.tiktok??null}))); }
  if(req.method==="GET"&&url.pathname==="/health"){ kick(); return send(res,200,{ok:true,machine:machineName(),version:connectorVersionInfo().version,release:connectorVersionInfo().release,briefVersion:CONNECTOR_BRIEF_VERSION,profiles:profiles.map(p=>({id:p.id,status:p.status,credits:p.credits,account:p.account,accounts:p.accounts,tiktok:p.tiktok??null,lastSeen:p.lastSeen}))}); }
  if(req.method==="GET"&&url.pathname==="/status"){ kick(); return send(res,200,statusPayload()); }
  if(req.method==="GET"&&url.pathname==="/profiles"){ kick(); return send(res,200,profiles); }
  if(req.method==="POST"&&url.pathname==="/profiles"){const x=await read(req); const dir=x.profileDir?String(x.profileDir):undefined; const cdpPort=Number(x.cdpPort); if(!x.id||!/^[A-Za-z0-9_-]{1,40}$/.test(String(x.id))||!String(x.email).includes("@")||(dir!==undefined&&!isAbsolute(dir))||(x.cdpPort!==undefined&&!(Number.isInteger(cdpPort)&&cdpPort>=1024&&cdpPort<65536&&cdpPort!==port&&!profiles.some(p=>p.cdpPort===cdpPort)))) return send(res,400,{code:"invalid_profile"}); if(profiles.some(p=>p.id===x.id)) return send(res,409,{code:"duplicate_profile"}); const p={id:String(x.id),email:String(x.email).toLowerCase(),status:"DISCONNECTED",credits:null,plan:null,lastSeen:null,...(dir?{profileDir:dir}:{}),...(x.cdpPort!==undefined?{cdpPort}:{})}; profiles.push(p);save();return send(res,201,p);}
  const m=new RegExp("^/profiles/([^/]+)/open$").exec(url.pathname); if(req.method==="POST"&&m){const p=profiles.find(x=>x.id===decodeURIComponent(m[1]));if(!p)return send(res,404,{code:"not_found"});const requested=url.searchParams.get("authUser");if(requested!==null){const authUser=Number(requested);const account=accountsOf(p).find(a=>a.authUser===authUser);if(!Number.isInteger(authUser)||!account)return send(res,400,{code:"invalid_account"});if(accountExcluded(account.account))return send(res,409,{code:"account_revoked"});try{await open(p,{manual:true});await switchAccount(p.cdpPort,authUser,account.account);p.status="READY";p.account=account.account;p.lastUrl=`https://flow.google.com/u/${authUser}/`;save();return send(res,200,{id:p.id,authUser,account:account.account,status:p.status});}catch(e){return send(res,500,{code:e.message||"account_switch_failed"});}}await open(p,{manual:true});return send(res,202,p);}
  if(req.method==="GET"&&url.pathname==="/pick"){ kick(); const p=pick(Number(url.searchParams.get("credits")));return send(res,p?200:404,p||{code:"no_profile"});}
  send(res,404,{code:"not_found"});
} catch(e){send(res,e.message==="invalid_json"?400:500,{code:e.message||"connector_error"});}});
// UI WATCH, every minute: TikTok Studio and Flow change their frontend
// without notice (new buttons, moved controls, announcement popups).
// Production must not be the thing that discovers it by failing: while the
// machine is idle, the structure of both pages is fingerprinted each
// minute; a real change is noted on the dashboard at once, Flow balances
// are re-scanned, and TikTok's learned selectors are re-validated by the
// adapt step on the next post (a stale learned element is dropped there,
// never clicked blind). Read-only: no click, no navigation, and never
// while rendering/posting/controlling — the job in flight owns the window
// and its own popup sweep + adapt handle changes mid-flight.
let uiWatchRunning = false;
let uiWatchState = { at: null, state: "scheduled", reason: null };
async function uiWatchTick() {
  const busyReason = uiWatchRunning ? "scanning" : isRendering() ? "rendering" : isPosting() ? "posting"
    : isControlling() ? "controlling" : maintenanceBusy ? "maintenance" : cycle ? "scanning" : loadHeld() ? "resource_held" : null;
  if (busyReason) {
    // Heartbeat even while deferred: silence read as "pemantauan belum
    // melapor segar" all morning (audit 2026-12-20). No page is touched.
    uiWatchState = { at: new Date().toISOString(), state: "deferred", reason: busyReason };
    return;
  }
  uiWatchRunning = true;
  try {
    for (const profile of profiles) {
      if (typeof profile.cdpPort !== "number" || profile.status === "DISCONNECTED") continue;
      const swept = await sweepSafePopups(profile.cdpPort).catch(() => []);
      if (swept.length) console.log(`[ui-watch] popup aman ditutup di jendela ${profile.id}: ${swept.join(", ")}`);
      const prints = await uiFingerprints(profile.cdpPort).catch(() => null);
      if (!prints) continue;
      profile.uiWatch = profile.uiWatch ?? {};
      for (const kind of ["flow", "tiktok"]) {
        const parts = prints[kind];
        if (!parts?.length) continue;
        const prev = profile.uiWatch[kind];
        const change = prev ? uiChange(prev.parts, parts) : null;
        profile.uiWatch[kind] = { hash: uiFingerprintHash(parts), parts, at: new Date().toISOString(),
          changedAt: change ? new Date().toISOString() : prev?.changedAt ?? null };
        if (!change) continue;
        const label = kind === "flow" ? "Google Flow" : "TikTok Studio";
        console.log(`[ui-watch] tampilan ${label} berubah di jendela ${profile.id}: +${change.added.length}/-${change.removed.length} elemen`);
        maintenance.note({ id: kind + ":ui", label: "Tampilan " + label, state: "adapted",
          note: `Tampilan ${label} berubah (terdeteksi pemantauan tiap menit). Asiko menyesuaikan otomatis: ${kind === "flow" ? "saldo dan kesiapan Flow dipindai ulang sekarang" : "elemen posting dicari ulang dan diverifikasi pada posting berikutnya, popup aman ditutup otomatis"}. Produksi tidak menunggu tindakan pemilik.` });
        if (kind === "flow") void rescan(false).catch(() => {}); // batch refresh, never a full scan on a UI change
      }
    }
    save();
    uiWatchState = { at: new Date().toISOString(), state: "done", reason: null };
  } finally { uiWatchRunning = false; }
}
setInterval(() => { void uiWatchTick(); }, UI_WATCH_EVERY_MS).unref();
setTimeout(() => { void uiWatchTick(); }, 20_000).unref();
server.listen(port,"127.0.0.1",()=>{ console.log("AsKO Local Connector: http://127.0.0.1:"+port); setInterval(refresh, REFRESH_MS); refresh();
  // On a server (the Linux service sets this) nobody clicks "Buka Flow": every profile's Chrome is started here,
  // one after another, so renders can begin as soon as the machine is up.
  if (process.env.ASKO_OPEN_PROFILES_ON_START === "1" || process.env.INVOCATION_ID) void (async () => {
    for (const p of profiles.filter(item => process.env.ASKO_OPEN_PROFILES_ON_START === "1" || profileWasUsed(item))) {
      // Opening every Chrome at once into a held machine is exactly the load
      // the guard exists to stop: wait for recovery, then open one by one.
      let waited = false;
      while (loadHeld()) {
        if (!waited) { waited = true; console.log("Pembukaan Chrome profil ditunda: " + heldReason()); }
        await new Promise(resolve => setTimeout(resolve, 15_000));
      }
      try { await open(p); console.log("Chrome profil " + p.id + " dibuka."); rescan(true).catch(() => {}); checkTikTok().catch(() => {}); }
      catch (error) { console.error("Profil " + p.id + " gagal dibuka: " + error.message); }
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  })();
});