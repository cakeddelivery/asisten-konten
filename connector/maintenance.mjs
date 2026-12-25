import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

// THE MAINTENANCE AGENT of the connector. Every 30 minutes while nothing renders or posts, and soon after a step
// fails (TikTok or Flow changed its page, a window stopped answering), it checks what production needs and repairs
// what it can by itself:
//   - every Chrome window answers (a dead one is started again),
//   - TikTok Studio's upload page still has its video field (checked in a tab of its own, nothing is uploaded),
//   - Google Flow can be driven (Flow's state is read; nothing is generated, no credit is spent),
//   - there is disk space (old temporary files are removed),
//   - the connector is the same version as the Asiko server (on a Linux server it updates itself and restarts).
// Each run is a report: every check with its state ("ok", "repaired", "adapted" or "failed") and what was done, in
// words an owner understands. The report goes to the Asiko server with every status report; the Beranda shows the
// repairs and, as urgent, whatever could not be repaired. Elements of TikTok Studio found again during a post (see
// tiktok-poster.mjs ADAPT) are added as "adapted" events.

export const MAINTENANCE_EVERY_MS = 30 * 60_000;
export const EVENT_KEEP_MS = 24 * 3600_000;
const STATES = new Set(["ok", "repaired", "adapted", "failed"]);
const clean = (text, max = 300) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * @param {{ checks: { id: string, label: string, run: (trigger: string) => Promise<any> }[], file?: string, now?: () => number, log?: (line: string) => void }} options
 */
export function createMaintenance({ checks, file, now = Date.now, log = () => {}, shouldStop = () => false }) {
  let last = null;
  let events = [];
  let running = null;
  try {
    const saved = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    if (saved && typeof saved === "object") { last = saved.last ?? null; events = Array.isArray(saved.events) ? saved.events : []; }
  } catch { /* a damaged file starts a new history */ }
  const fresh = () => { events = events.filter(event => now() - Date.parse(event.at) <= EVENT_KEEP_MS).slice(-30); };
  const persist = async () => { if (file) await writeFile(file, JSON.stringify({ last, events })).catch(() => {}); };

  // An event worth telling the owner about. A check that is fine again closes its earlier failure.
  function note(item) {
    const event = { at: new Date(now()).toISOString(), id: clean(item.id, 80), label: clean(item.label, 80), state: STATES.has(item.state) ? item.state : "failed", note: clean(item.note, 900) };
    if (event.state === "ok") { events = events.filter(old => !(old.id === event.id && old.state === "failed")); fresh(); void persist(); return; }
    events = [...events.filter(old => !(old.id === event.id && (old.state === event.state || event.state !== "failed" && old.state === "failed"))), event];
    fresh();
    log(`Perawatan: ${event.label} — ${event.state === "failed" ? "GAGAL" : event.state === "adapted" ? "menyesuaikan" : "diperbaiki"}: ${event.note}`);
    void persist();
  }
  // Failures of one kind are over (e.g. a post went through after TikTok changed its page).
  // `note`: what showed it works again; the last run's failed item of that kind then reads as fine too.
  function resolve(prefix, note) {
    const before = events.length;
    events = events.filter(event => !(event.state === "failed" && event.id.startsWith(prefix)));
    let changed = events.length !== before;
    if (note && last?.items?.some(item => item.state === "failed" && item.id.startsWith(prefix))) {
      last = { ...last, items: last.items.map(item => item.state === "failed" && item.id.startsWith(prefix) ? { ...item, state: "ok", note: clean(note) } : item) };
      changed = true;
    }
    if (changed) void persist();
  }

  // `only` / `skip` (check ids) run a subset: while the resource guard holds
  // the machine, only the disk cleanup (which frees space, i.e. helps the
  // machine recover) may run; Chrome/TikTok/Flow probes and self-update are
  // load and wait until the hold clears (review PR #59, Tinggi 7).
  let queuedSubset = null;
  async function run(trigger = "jadwal", { only, skip } = {}) {
    // A subset run (disk/update while held) must never be dropped because
    // a full run is in flight: dropping it consumed the held-update
    // cooldown in the caller and the old connector stayed old for hours.
    // Queue it and run it right after the current run finishes.
    if (running) {
      if (only?.length) queuedSubset = { trigger, only, skip };
      return running.then(() => { const queued = queuedSubset; queuedSubset = null; return queued ? run(queued.trigger, queued) : last; });
    }
    // Update/disk first: they are cheap and the update may be the fix for
    // whatever the slow Chrome/Flow probes are about to report. Waiting
    // behind those probes (and the account scan) is why a held VPS stayed
    // on an old release through restarts.
    const order = { update: 0, disk: 1 };
    const selected = checks.filter(check =>
      (!only || only.includes(check.id)) && !(skip ?? []).includes(check.id))
      .sort((a, b) => (order[a.id] ?? 2) - (order[b.id] ?? 2));
    const partial = selected.length !== checks.length;
    running = (async () => {
      const items = [];
      for (const check of selected) {
        // Production wins between checks: a post/render that claimed
        // while maintenance ran must not wait for every remaining probe.
        if (items.length && shouldStop()) break;
        let results;
        try { results = await check.run(trigger); }
        catch (error) { results = { state: "failed", note: "Pemeriksaan berhenti: " + clean(error?.message, 120) }; }
        for (const result of [results].flat().filter(Boolean)) {
          const item = { id: clean(result.id ?? check.id, 80), label: clean(result.label ?? check.label, 80), state: STATES.has(result.state) ? result.state : "failed", note: clean(result.note, 900) };
          items.push(item);
          note(item);
        }
      }
      // A partial run keeps the previous items of the checks it did not run
      // (their state is unchanged, just not re-read) and says so.
      const kept = partial && last?.items
        ? last.items.filter(item => !selected.some(check => item.id === check.id || item.id.startsWith(check.id + ":")))
        : [];
      last = { at: new Date(now()).toISOString(), trigger: clean(trigger, 40),
        ...(partial ? { partial: true } : {}), items: [...kept, ...items] };
      fresh();
      await persist();
      return last;
    })().finally(() => { running = null; });
    return running;
  }

  // What the Asiko server is told (statusPayload `maintenance`).
  function report() {
    fresh();
    if (!last && !events.length) return undefined;
    return { at: last?.at ?? null, trigger: last?.trigger ?? null,
      ...(last?.partial ? { partial: true } : {}),
      items: last?.items ?? [], events: events.slice(-20) };
  }
  const lastRunAt = () => (last?.at ? Date.parse(last.at) : 0);
  return { run, note, resolve, report, lastRunAt, get running() { return !!running; } };
}

// ---------- the connector's version ----------

// The same files the Asiko server puts in the connector's bundle (src/lib/connector-bundle.ts connectorFiles), hashed
// the same way (connectorVersion there): line endings do not count, so a Windows checkout has the same version.
const SKIP = /(\.log|\.tgz|\.bak)$/i;
const MAX_FILE = 5_000_000;
export function bundleVersion(root) {
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(dir, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile() && !SKIP.test(name) && info.size <= MAX_FILE) files.push({ path: relative(root, full).split(sep).join("/"), bytes: readFileSync(full) });
    }
  };
  walk(root);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.path + "\0");
    hash.update(Buffer.from(file.bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1"));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

const run = (command, args, options = {}) => new Promise((ok, fail) => execFile(command, args, { timeout: 60_000, ...options },
  (error, stdout, stderr) => error ? fail(Object.assign(error, { stderr: String(stderr) })) : ok(String(stdout))));

// The connector release: a monotonic integer in the VERSION file, bumped
// on every connector change. The bundle hash (bundleVersion) only says
// "different"; the release says which side is newer. A bundle without a
// VERSION file is release 0 (every pre-VERSION bundle, including the old
// server's during a connector-first deploy).
export function bundleRelease(root) {
  try {
    const value = Number(readFileSync(join(root, "VERSION"), "utf8").trim());
    return Number.isInteger(value) && value > 0 ? value : 0;
  } catch { return 0; }
}

/**
 * What a version check may conclude, from hash + release on both sides:
 * - "same": identical bundle, nothing to do;
 * - "update": server bundle is a newer release;
 * - "downgrade_refused": server bundle is an older release (anti-downgrade);
 * - "same_release_diverged": SAME release, different hash — a hotfix that
 *   forgot to bump VERSION, or a manual archive differing from the server.
 *   This must be reported as a failure, never "ok": the fleet would
 *   otherwise diverge silently forever. The fix is bumping VERSION (then
 *   it is a normal update) or reinstalling the server's archive;
 * - "unknown_release": the server did not say its release (old server);
 *   selfUpdate re-checks the downloaded bundle itself.
 */
export function bundleUpdateDecision({ mineVersion, mineRelease, serverVersion, serverRelease }) {
  if (mineVersion && serverVersion && mineVersion === serverVersion) return "same";
  if (typeof serverRelease !== "number" || !Number.isInteger(serverRelease)) return "unknown_release";
  if (serverRelease > mineRelease) return "update";
  if (serverRelease < mineRelease) return "downgrade_refused";
  return "same_release_diverged";
}

// SELF-UPDATE (Linux service only): downloads the server's connector, checks that every module of it loads, puts it
// in place of the running one (the old one is kept next to it as app.prev) and returns; the caller then exits and
// systemd starts the new version. Nothing is replaced when a check fails. Returns the new version.
// It NEVER downgrades: a bundle whose release is not newer than the
// running connector's is refused (error code bundle_not_newer), so a
// connector installed manually ahead of the web deploy cannot be
// replaced by the old server's bundle during the gap. ASKO_AUTO_UPDATE=0
// during that gap remains the runbook's belt to this brace.
/**
 * @param {{ appDir: string, server: string, auth: string, expect?: string, node?: string, fetchImpl?: typeof fetch, log?: (line: string) => void }} options
 */
export async function selfUpdate({ appDir, server, auth, expect, node = process.execPath, fetchImpl = fetch, log = () => {} }) {
  const work = join(tmpdir(), "asiko-update-" + Date.now());
  const next = appDir + ".next";
  await rm(next, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    const response = await fetchImpl(server.replace(/\/$/, "") + "/api/connector/bundle", { headers: { authorization: auth }, redirect: "error", signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error("unduh gagal (HTTP " + response.status + ")");
    await writeFile(join(work, "connector.tgz"), Buffer.from(await response.arrayBuffer()));
    await mkdir(next, { recursive: true });
    await run("tar", ["-xzf", join(work, "connector.tgz"), "-C", next]);
    if (!existsSync(join(next, "connector.mjs"))) throw new Error("paket tidak lengkap");
    const currentRelease = bundleRelease(appDir);
    const nextRelease = bundleRelease(next);
    const version = bundleVersion(next);
    // Already converged: the identical bundle is installed, nothing to do.
    if (version === bundleVersion(appDir)) {
      await rm(next, { recursive: true, force: true }).catch(() => {});
      return version;
    }
    if (nextRelease === currentRelease) {
      // Same release, different hash: never silently keep diverging and
      // never report ok. VERSION must be bumped for the changed bundle.
      throw Object.assign(new Error(
        `bundle server rilis ${nextRelease} sama dengan connector terpasang tetapi isinya berbeda (hash tidak sama); naikkan VERSION pada perubahan connector atau pasang ulang arsip server`),
        { code: "bundle_same_release_diverged", currentRelease, nextRelease });
    }
    if (nextRelease < currentRelease) {
      throw Object.assign(new Error(
        `bundle server rilis ${nextRelease} tidak lebih baru dari connector terpasang rilis ${currentRelease}; pembaruan ditolak agar tidak downgrade`),
        { code: "bundle_not_newer", currentRelease, nextRelease });
    }
    if (expect && version !== expect) throw new Error("versi paket tidak cocok");
    // Every module must at least parse; the modules that start nothing by themselves must also load.
    const modules = (await readdir(next, { recursive: true })).filter(name => /\.mjs$/.test(name) && !name.includes("node_modules"));
    for (const name of modules) await run(node, ["--check", join(next, name)]);
    const loadable = modules.filter(name => !/(^|[\\/])connector\.mjs$/.test(name) && !name.replaceAll("\\", "/").startsWith("tools/"));
    await run(node, ["--input-type=module", "-e", loadable.map(name => `await import(${JSON.stringify(pathToFileURL(join(next, name)).href)});`).join("\n")], { cwd: next });
    const prev = appDir + ".prev";
    await rm(prev, { recursive: true, force: true });
    await rename(appDir, prev);
    try { await rename(next, appDir); }
    catch (error) { await rename(prev, appDir).catch(() => {}); throw error; }
    log("Connector diperbarui ke versi " + version + "; mulai ulang.");
    return version;
  } catch (error) {
    await rm(next, { recursive: true, force: true }).catch(() => {});
    throw Object.assign(new Error(clean(error?.stderr || error?.message, 200)),
      error?.code ? { code: error.code,
        currentRelease: error.currentRelease, nextRelease: error.nextRelease } : {});
  } finally { await rm(work, { recursive: true, force: true }).catch(() => {}); }
}

// ---------- disk ----------

export async function freeBytes(path) {
  const info = await statfs(path);
  return Number(info.bavail) * Number(info.bsize);
}
// Removes files older than `olderMs` in each folder (not the folders themselves). Returns how many bytes were freed.
export async function removeOld(dirs, olderMs, now = Date.now()) {
  let freed = 0;
  for (const dir of dirs) {
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      const full = join(dir, name);
      const info = await stat(full).catch(() => null);
      if (!info?.isFile() || now - info.mtimeMs < olderMs) continue;
      await rm(full, { force: true }).then(() => { freed += info.size; }, () => {});
    }
  }
  return freed;
}
export const gb = bytes => (bytes / 1e9).toFixed(1).replace(".", ",") + " GB";
export const appDirOf = moduleUrl => dirname(new URL(moduleUrl).pathname);
