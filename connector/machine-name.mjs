// Machine-name sanitisation, identical to the server's sanitizeMachineName
// (src/lib/connector-resources.ts, keep the two in step — including the
// homoglyph fold and the lossy-name hash suffix). A real hostname outside
// the strict shape (the apostrophe in a Windows name like PC O'Brien,
// accents, homoglyphs, other punctuation) becomes a hostname-shaped name
// here, before any claim/report leaves the machine, so the server never
// rejects it into a legacy claim, a silent stall, or a shared "default"
// report. When sanitising changes the name, a short hash suffix of the raw
// name keeps two different raw names that sanitise to the same base
// (PC O'Brien vs PC O-Brien, Café-PC vs Cafe-PC) distinct machines. A
// token-shaped name is refused (undefined): the caller then uses an
// explicit distinct fallback and says so, never a secret and never a
// colliding default.

const opaqueChunk = chunk => {
  if (chunk.length < 5) return false;
  const digit = /\d/.test(chunk), letter = /[A-Za-z]/.test(chunk);
  if (digit && letter) return true;
  return chunk.length >= 18 && /[a-z]/.test(chunk) && /[A-Z]/.test(chunk);
};

// Homoglyphs folded to Latin before matching, exactly as the server does
// ("Mаchine-1" with a Cyrillic а sanitises the same on both sides).
const HOMOGLYPHS = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c',
  '\u0445': 'x', '\u0443': 'y', '\u0456': 'i', '\u0458': 'j', '\u0455': 's',
  '\u04bb': 'h', '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041a': 'K',
  '\u041c': 'M', '\u041d': 'H', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C',
  '\u0422': 'T', '\u0425': 'X', '\u03b1': 'a', '\u03bf': 'o', '\u03c1': 'p',
  '\u03c4': 't', '\u03bd': 'v', '\u03ba': 'k', '\u0454': 'e',
};
const foldHomoglyphs = value =>
  value.normalize('NFKC').replace(/[\u0430-\u04bb\u03b1-\u03c4]/g,
    char => HOMOGLYPHS[char] ?? char);

const machineNameHash = raw => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").slice(0, 6);
};

export function sanitizeMachineName(value) {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().replace(/\s+/g, " ");
  const folded = foldHomoglyphs(value).normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  const name = folded.trim().replace(/\s+/g, " ")
    .split(" ")
    .map(word => word.replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/-{2,}/g, "-").replace(/^[-._]+|[-._]+$/g, ""))
    .filter(Boolean).join(" ");
  if (!name || name.length > 63) return undefined;
  const words = name.split(" ");
  if (words.length > 4) return undefined;
  const bareWords = words.map((word, index) => index === words.length - 1
    ? word.replace(/-[0-9a-f]{6}$/, "") : word);
  for (const word of bareWords) {
    if (word.length > 24) return undefined;
    for (const label of word.split(/[._-]+/).filter(Boolean)) {
      if (label.length > 16) return undefined;
      if (/^(?:sid|session|cookie|token|secret|password|passwd|auth|bearer|credential|credentials)$/i
        .test(label)) return undefined;
      if (/\d/.test(label) && /[A-Za-z]/.test(label) && label.length > 8)
        return undefined;
      if (label.length > 12 && /[a-z]/.test(label) && /[A-Z]/.test(label))
        return undefined;
    }
  }
  if (bareWords.filter(word => opaqueChunk(word.replace(/[._-]/g, ""))).length >= 2)
    return undefined;
  if (name === raw) return name;
  const suffix = `-${machineNameHash(raw)}`;
  return name.slice(0, 63 - suffix.length).replace(/[-._ ]+$/, "") + suffix;
}

// The name this machine claims/reports under: the sanitised configured or
// host name, or — when that is token-shaped/empty — an explicit distinct
// fallback derived from a hash of the raw name (never the raw name, never
// a shared "default" another invalid machine would collide with).
export function machineNameOf(raw) {
  const clean = sanitizeMachineName(raw);
  if (clean) return { name: clean, sanitized: clean !== String(raw ?? "").trim() };
  return { name: `connector-${machineNameHash(String(raw ?? ""))}`,
    sanitized: true, refused: true };
}
