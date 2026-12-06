import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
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
export function createMaintenance({ checks, file, now = Date.now, log = () => {} }) {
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
    const event = { at: new Date(now()).toISOString(), id: clean(item.id, 80), label: clean(item.label, 80), state: STATES.has(item.state) ? item.state : "failed", note: clean(item.note) };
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

  async function run(trigger = "jadwal") {
    if (running) return running;
    running = (async () => {
      const items = [];
      for (const check of checks) {
        let results;
        try { results = await check.run(trigger); }
        catch (error) { results = { state: "failed", note: "Pemeriksaan berhenti: " + clean(error?.message, 120) }; }
        for (const result of [results].flat().filter(Boolean)) {
          const item = { id: clean(result.id ?? check.id, 80), label: clean(result.label ?? check.label, 80), state: STATES.has(result.state) ? result.state : "failed", note: clean(result.note) };
          items.push(item);
          note(item);
        }
      }
      last = { at: new Date(now()).toISOString(), trigger: clean(trigger, 40), items };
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
    return { at: last?.at ?? null, trigger: last?.trigger ?? null, items: last?.items ?? [], events: events.slice(-20) };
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

// SELF-UPDATE (Linux service only): downloads the server's connector, checks that every module of it loads, puts it
// in place of the running one (the old one is kept next to it as app.prev) and returns; the caller then exits and
// systemd starts the new version. Nothing is replaced when a check fails. Returns the new version.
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
    const version = bundleVersion(next);
    if (expect && version !== expect) throw new Error("versi paket tidak cocok");
    // Every module must at least parse; the modules that start nothing by themselves must also load.
    const modules = (await readdir(next, { recursive: true })).filter(name => /\.mjs$/.test(name) && !name.includes("node_modules"));
    for (const name of modules) await run(node, ["--check", join(next, name)]);
    const loadable = modules.filter(name => !/(^|\/)connector\.mjs$/.test(name) && !name.startsWith("tools"));
    await run(node, ["--input-type=module", "-e", loadable.map(name => `await import(${JSON.stringify("file://" + join(next, name))});`).join("\n")], { cwd: next });
    const prev = appDir + ".prev";
    await rm(prev, { recursive: true, force: true });
    await rename(appDir, prev);
    try { await rename(next, appDir); }
    catch (error) { await rename(prev, appDir).catch(() => {}); throw error; }
    log("Connector diperbarui ke versi " + version + "; mulai ulang.");
    return version;
  } catch (error) {
    await rm(next, { recursive: true, force: true }).catch(() => {});
    throw new Error(clean(error?.stderr || error?.message, 160));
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
