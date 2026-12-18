// Where the connector keeps its data and which Chrome it starts, on Windows (the owner's PC) and on Linux (a VPS
// with a desktop reached over VNC). ASKO_CONNECTOR_HOME and ASKO_CHROME_PATH override both.
import { existsSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function connectorHome() {
  if (process.env.ASKO_CONNECTOR_HOME) return process.env.ASKO_CONNECTOR_HOME;
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "AsKO", "connector");
  return join(homedir(), ".asiko", "connector");
}

export function chromePath() {
  const candidates = [process.env.ASKO_CHROME_PATH,
    join(process.env.ProgramFiles || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return candidates.filter(Boolean).find(path => existsSync(path));
}

// Stops the connector's own Chrome of one profile (found by its user-data-dir, never any other Chrome), e.g. when it
// no longer answers on its debugging port. Resolves true when a process was stopped.
export async function stopChrome(dir) {
  const { execFile } = await import("node:child_process");
  const { readlinkSync } = await import("node:fs");
  if (process.platform === "win32") {
    const quoted = ("--user-data-dir=" + dir).replace(/'/g, "''");
    const script = `$n=0; Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${quoted}') -and -not $_.CommandLine.Contains('--type=') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $n++ }; $n`;
    const out = await new Promise(resolve => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 20_000 }, (error, stdout) => resolve(error ? "0" : String(stdout))));
    return Number(String(out).trim()) > 0;
  }
  // Linux / macOS: Chrome's lock in the profile folder names the browser process ("host-12345").
  let pid;
  try { pid = Number(/-(\d+)$/.exec(readlinkSync(join(dir, "SingletonLock")))?.[1]); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 1) return false;
  // PID reuse: the lock can name a pid that now belongs to an unrelated
  // process. Only stop it when its command line really is this profile.
  if (process.platform === "linux") {
    try {
      const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (!cmdline.includes(dir)) return false;
    } catch { return false; }
  }
  try { process.kill(pid, "SIGTERM"); } catch { return false; }
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    try { process.kill(pid, 0); } catch { return true; }
  }
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  return true;
}

/**
 * Removes stale Chrome Singleton locks (Cookie/Socket/Lock) only when the
 * browser process named by SingletonLock is dead. Profile/session files
 * are never touched; a live Chrome keeps its locks.
 */
export function clearStaleSingletonLocks(dir, pidAlive = (pid, profileDir) => {
  try { process.kill(pid, 0); } catch { return false; }
  // Alive is not enough: a reused pid (or a hung non-Chrome process)
  // would keep the locks forever and every relaunch would die with
  // "profile in use". On Linux the owner must really be this profile's
  // Chrome; elsewhere a live pid keeps its locks.
  if (process.platform !== "linux") return true;
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(profileDir); }
  catch { return false; }
}) {
  let pid;
  try { pid = Number(/-(\d+)$/.exec(readlinkSync(join(dir, "SingletonLock")))?.[1]); } catch { pid = undefined; }
  if (Number.isInteger(pid) && pid > 1 && pidAlive(pid, dir)) return [];
  const removed = [];
  for (const name of ["SingletonCookie", "SingletonSocket", "SingletonLock"]) {
    try { rmSync(join(dir, name), { force: true }); removed.push(name); } catch { /* best effort */ }
  }
  return removed;
}
