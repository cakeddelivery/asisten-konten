import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

// profiles.json holds the connector's Flow windows (id, Chrome profile directory, CDP port). Losing it means
// setting every window up again, so it is written atomically and read defensively.

function parse(path) {
  const value = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  if (!Array.isArray(value)) throw new Error("not_a_list");
  return value;
}

// Reads the profiles. A damaged file (cut short by a full disk, edited by hand) falls back to the last good copy
// (.bak); if that is damaged too the connector starts with no profiles instead of refusing to start, and the bad
// file is kept aside so nothing is lost.
export function loadProfiles(file, log = console.error) {
  if (!existsSync(file)) {
    if (existsSync(file + ".bak")) { try { return parse(file + ".bak"); } catch { /* fall through */ } }
    return [];
  }
  try { return parse(file); } catch (error) {
    try {
      const restored = parse(file + ".bak");
      log(`profiles.json rusak (${error.message}); memakai cadangan profiles.json.bak`);
      return restored;
    } catch {
      const aside = `${file}.rusak-${Date.now()}`;
      try { renameSync(file, aside); } catch { /* keep going */ }
      log(`profiles.json rusak (${error.message}) dan tidak ada cadangan yang bisa dibaca; disimpan sebagai ${aside}. Tambahkan profil lagi.`);
      return [];
    }
  }
}

// Writes the profiles to a temporary file first and only then replaces the real one, so a failed write (e.g. a
// full disk) leaves the previous file intact. The previous good file is kept as .bak. A failed save is reported,
// not thrown: the connector keeps running with the profiles it has in memory.
export function saveProfiles(file, profiles, log = console.error) {
  const tmp = file + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(profiles, null, 2), { mode: 0o600 });
    if (existsSync(file)) { try { copyFileSync(file, file + ".bak"); } catch { /* a missing backup is not fatal */ } }
    renameSync(tmp, file);
    return true;
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    log(`profiles.json gagal disimpan (${error.code ?? error.message}); file lama dipertahankan.`);
    return false;
  }
}
