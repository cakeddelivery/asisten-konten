// Where the connector keeps its data and which Chrome it starts, on Windows (the owner's PC) and on Linux (a VPS
// with a desktop reached over VNC). ASKO_CONNECTOR_HOME and ASKO_CHROME_PATH override both.
import { existsSync } from "node:fs";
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
