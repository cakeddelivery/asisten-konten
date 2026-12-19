import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assFilter, assText } from './video-subtitles';

const run = promisify(execFile);
// TikTok profile grid crops a 9:16 cover toward the centre and the feed overlays the
// bottom/right. Keep every glyph inside this conservative box on a 1080x1920 cover.
export const COVER_SAFE_ZONE = { width: 1080, height: 1920, left: 110, right: 110, top: 170, bottom: 980 } as const;
export const COVER_MAX_WORDS = 7;
export const COVER_MAX_LINES = 3;
export const COVER_MAX_LINE_CHARS = 18;

const clean = (value: unknown) => String(value ?? '').replace(/#\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ')
  .replace(/[^\p{L}\p{N}\s!?.,'’-]/gu, ' ').replace(/\s+/g, ' ').trim();
export function coverHash(seed: string) {
  let hash = 2166136261;
  for (const ch of seed) { hash ^= ch.codePointAt(0) ?? 0; hash = Math.imul(hash, 16777619); }
  return hash >>> 0;
}
// Hookable cover text (Cak, 2026-12-18): a curiosity question in the
// creator's voice, e.g. "Jas Hujan Syar'i kok sekeren ini? Seriusan?" —
// never a price/nominal/diskon, never a greeting naming the account owner,
// never the caption's bland first sentence. Unique per draft seed.
const PRICE_WORDS = /\brp\.?\s?\d|\d+\s?(ribu|rb|k|juta|jt)\b|\bharga\b|\bdiskon\b|\bmurah\b|%/i;
const OWNER_GREETING = /^(hai|halo|hei)\s+[\p{L}'-]+\s*[,!:]/iu;
const FILLER = new Set(['wanita','pria','premium','casual','elegan','terbaru','original','berkualitas','menggunakan','dengan','untuk','yang','dan','di','ini','itu','baru','best','seller','terlaris','murah','promo','gratis','ongkir']);
const DISTINCTIVE = /syar|waterproof|anti|busui|wudhu|jumbo|portable|lipat|instan|electric|elektrik/i;
const titleCase = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
export function shortProductName(title?: string) {
  const words = clean(title).split(/\s+/).filter(Boolean).filter(word => !FILLER.has(word.toLowerCase()));
  if (!words.length) return 'Produk ini';
  const picked = words.slice(0, 3);
  // Keep the distinctive word (Syar'i in "Jas Hujan Gamis Syar'i ...") even
  // when it sits past the third word: first two + distinctive.
  const distinctive = words.slice(3).find(word => DISTINCTIVE.test(word));
  const chosen = distinctive ? [...words.slice(0, 2), distinctive] : picked;
  return chosen.map(titleCase).join(' ');
}
const HOOK_TEMPLATES = [
  '{p} kok sekeren ini? Seriusan?',
  '{p} kenapa beda? Seriusan?',
  'Stop scroll! {p} beda!',
  '{p} baru nemu sekarang?',
  'Ternyata {p} begini!',
  '{p} wajib lihat dulu!',
  '{p} kok bisa begini?',
  'Kenapa {p} ini beda?',
];
export function coverHook(input: { seed: string; title?: string; caption?: string; goal?: string }) {
  const product = shortProductName(input.title);
  // A caption opening is used only when it already is a hookable question
  // without price/greeting; otherwise the seeded template guarantees one.
  const caption = clean(input.caption).split(/[\n]/)[0].split(/(?<=[.!?])\s/)[0].trim();
  const captionWords = caption.split(/\s+/).filter(Boolean);
  if (caption.endsWith('?') && captionWords.length >= 3 && captionWords.length <= COVER_MAX_WORDS
    && !PRICE_WORDS.test(caption) && !OWNER_GREETING.test(caption)) return caption;
  const template = HOOK_TEMPLATES[coverHash(`${input.seed}|${input.caption ?? ''}`) % HOOK_TEMPLATES.length];
  return template.replace('{p}', product).split(/\s+/).slice(0, COVER_MAX_WORDS).join(' ');
}
/** A stored hook from before this rule (price/greeting/bland) is regenerated. */
export function sanitizeCoverHook(hook: string, seed: string, title?: string) {
  const text = clean(hook);
  if (text && !PRICE_WORDS.test(text) && !OWNER_GREETING.test(text) && /[?!]$/.test(text)) return text;
  return coverHook({ seed, title: title ?? text });
}
export function coverLines(hook: string) {
  const words = clean(hook).split(/\s+/).filter(Boolean).slice(0, COVER_MAX_WORDS);
  const lines: string[] = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last && `${last} ${word}`.length <= COVER_MAX_LINE_CHARS) lines[lines.length - 1] = `${last} ${word}`;
    else if (lines.length < COVER_MAX_LINES) lines.push(word.slice(0, COVER_MAX_LINE_CHARS));
  }
  return lines.length ? lines : ['Lihat detailnya!'];
}
export function coverDesign(seed: string) {
  const hash = coverHash(seed);
  const accents = ['FFD21F', 'FF7A1A', '7CFF6B', '55D6FF', 'FF6BCB', 'FFFFFF'];
  return { variant: hash % 6, accent: accents[hash % accents.length], cropX: [0.32, 0.5, 0.68][hash % 3],
    textTop: [170, 205, 240][Math.floor(hash / 6) % 3], foregroundY: [430, 500, 570][Math.floor(hash / 18) % 3] };
}
function assCover(lines: string[], accent: string, top: number) {
  const bgr = accent.slice(4, 6) + accent.slice(2, 4) + accent.slice(0, 2);
  const text = lines.map((line, i) => i === lines.length - 1 && lines.length > 1
    ? `{\\c&H${bgr}&}${assText(line)}` : assText(line)).join('\\N');
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Cover,Poppins SemiBold,88,&H00FFFFFF,&H00FFFFFF,&H00000000,&HC0000000,-1,0,0,0,100,100,0,0,3,14,0,8,${COVER_SAFE_ZONE.left},${COVER_SAFE_ZONE.right},${top},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:10.00,Cover,,0,0,0,,${text}\n`;
}
/** Deterministic authentic cover: the real product photo is never stretched or redrawn.
 * A blurred enlargement fills the frame; the untouched-aspect photo sits below a unique,
 * safe-zone hook. Seed variation prevents identical covers for repeat product posts. */
export async function renderCoverArt(photo: { bytes: Buffer; mime: string }, input: { seed: string; title?: string; caption?: string; goal?: string }) {
  const design = coverDesign(input.seed);
  const lines = coverLines(coverHook(input));
  const dir = await mkdtemp(join(tmpdir(), 'asiko-cover-'));
  try {
    const ext = /png/.test(photo.mime) ? 'png' : /webp/.test(photo.mime) ? 'webp' : 'jpg';
    await writeFile(join(dir, `in.${ext}`), photo.bytes);
    await writeFile(join(dir, 'cover.ass'), assCover(lines, design.accent, design.textTop));
    const filter = [
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:(in_w-1080)*${design.cropX}:0,boxblur=28:2,eq=brightness=-0.16:saturation=1.05[bg]`,
      '[0:v]scale=1080:1380:force_original_aspect_ratio=decrease[fg]',
      `[bg][fg]overlay=(W-w)/2:${design.foregroundY},${assFilter('cover.ass')},format=yuv420p[out]`,
    ].join(';');
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', `in.${ext}`, '-filter_complex', filter,
      '-map', '[out]', '-frames:v', '1', '-q:v', '3', 'cover.jpg'], { cwd: dir, timeout: 30_000, windowsHide: true });
    const bytes = await readFile(join(dir, 'cover.jpg'));
    if (!bytes.length) throw new Error('cover_empty');
    return { bytes, mime: 'image/jpeg', lines, design };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Hook text composited over a Flow-drawn thumbnail: the picture is Flow's
 * (drawn from the real product photo), the words are placed server-side so
 * they always sit inside the TikTok safe zone and never get cropped. */
export async function overlayCoverHook(image: { bytes: Buffer; mime: string }, input: { seed: string; hook: string }) {
  const design = coverDesign(input.seed);
  const lines = coverLines(sanitizeCoverHook(input.hook, input.seed));
  const dir = await mkdtemp(join(tmpdir(), 'asiko-thumb-'));
  try {
    const ext = /png/.test(image.mime) ? 'png' : /webp/.test(image.mime) ? 'webp' : 'jpg';
    await writeFile(join(dir, `in.${ext}`), image.bytes);
    await writeFile(join(dir, 'cover.ass'), assCover(lines, design.accent, design.textTop));
    const filter = `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,${assFilter('cover.ass')},format=yuv420p[out]`;
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', `in.${ext}`, '-filter_complex', filter,
      '-map', '[out]', '-frames:v', '1', '-q:v', '3', 'thumb.jpg'], { cwd: dir, timeout: 30_000, windowsHide: true });
    const bytes = await readFile(join(dir, 'thumb.jpg'));
    if (!bytes.length) throw new Error('thumbnail_empty');
    return { bytes, mime: 'image/jpeg', lines, design };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------------------
// THUMBNAIL TERKUNCI (pilihan Cak 2026-12-19: opsi 2 krem arch premium).
// Gambar model/produk diambil dari frame HASIL VIDEO (bukan foto katalog,
// bukan thumbnail Flow terpisah), teks nama produk responsif mengikuti
// jumlah kata, model/produk tidak tertutup teks karena frame menempati
// panel bawah sendiri, tanpa harga. Dimasukkan ke awal video 0,1 detik
// dan dipakai juga sebagai cover TikTok.
export const LOCKED_COVER = {
  width: 1080, height: 1920, cream: 'F7F0E1', teal: '0E4D57',
  maroon: 'A3163B', yellow: 'FFD21F', bandTop: 880, bandBottom: 1020,
} as const;
const COVER_KEEP = new Set(['premium', 'rayon', 'syar\'i', 'syari', 'running', 'waterproof']);
export function lockedCoverText(title?: string) {
  const words = clean(title).split(/\s+/).filter(Boolean)
    .filter(word => COVER_KEEP.has(word.toLowerCase()) || !FILLER.has(word.toLowerCase()));
  const usable = words.length ? words : ['Produk'];
  // Baris besar: dua kata pertama nama produk (satu baris per kata supaya
  // raksasa); pill: kata pembeda berikutnya (Rayon Premium / Syar'i).
  const big = usable.slice(0, 2).map(word => word.toUpperCase());
  const pill = usable.slice(2, 4).map(word => word.toUpperCase()).join(' ');
  const text = usable.join(' ').toLowerCase();
  const hook = /jas hujan|raincoat/.test(text) ? 'SEKEREN INI?!'
    : /mukena|gamis|hijab/.test(text) ? 'SELEMBUT INI?!'
    : /sepatu|sandal/.test(text) ? 'SENYAMAN INI?!' : 'SEKEREN INI?!';
  // Responsif: baris pendek raksasa, baris panjang mengecil secukupnya
  // agar tetap di dalam arch (lebar aman 860 px, huruf dikondensasi).
  const longest = Math.max(...big.map(line => line.length), hook.length);
  const fontSize = Math.max(96, Math.min(248, Math.floor(860 / (longest * 0.52))));
  return { big, pill, hook, fontSize };
}
const bgr = (hex: string) => hex.slice(4, 6) + hex.slice(2, 4) + hex.slice(0, 2);
function lockedCoverAss(title?: string, part: 'main' | 'hook' = 'main') {
  const { big, pill, hook, fontSize } = lockedCoverText(title);
  const events: string[] = [];
  // Arch outline + pill as ASS vector drawings (libass), text as events.
  const draw = (path: string, fill: string, fillAlpha: string, outline: string, bord: number) =>
    `Dialogue: 0,0:00:00.00,0:00:10.00,Draw,,0,0,0,,{\\an7\\pos(0,0)\\1c&H${bgr(fill)}&\\1a&H${fillAlpha}&\\3c&H${bgr(outline)}&\\bord${bord}\\shad0\\p1}${path}{\\p0}`;
  // Closed arch path; its bottom edge is covered by the yellow band,
  // which is drawn between the two ASS passes.
  if (part === 'main') events.push(draw('m 92 880 l 92 480 b 92 240 292 96 540 96 b 788 96 988 240 988 480 l 988 880',
    LOCKED_COVER.cream, 'FF', LOCKED_COVER.teal, 13));
  if (pill && part === 'main') events.push(draw('m 300 218 l 780 218 b 850 218 880 244 880 272 b 880 300 850 326 780 326 l 300 326 b 230 326 200 300 200 272 b 200 244 230 218 300 218',
    LOCKED_COVER.teal, '00', LOCKED_COVER.teal, 0));
  const text = (value: string, y: number, size: number, colour: string, outline = '000000', bord = 0) =>
    `Dialogue: 1,0:00:00.00,0:00:10.00,Text,,0,0,0,,{\\an8\\pos(540,${y})\\fs${size}\\fscx78\\b1\\1c&H${bgr(colour)}&\\3c&H${bgr(outline)}&\\bord${bord}\\shad0}${assText(value)}`;
  if (pill && part === 'main') events.push(text(pill, 238, Math.max(88, Math.min(128, Math.floor(1200 / (pill.length * 0.52)))), 'FFFFFF', '000000', 6));
  // Kalibrasi libass: fs ASS ter-render ~0,37x tinggi piksel dan lebar
  // huruf ~0,283x fs (Poppins SemiBold fscx78). Nama produk harus raksasa
  // memenuhi arch, responsif terhadap kata terpanjang.
  const longest = Math.max(...big.map(line => line.length));
  const assFont = Math.max(240, Math.min(500, Math.floor(760 / (longest * 0.283))));
  const startY = big.length > 1 ? 335 : 470;
  if (part === 'main') big.forEach((line, index) => events.push(text(line,
    startY + index * Math.round(assFont * 0.42), assFont,
    index === 0 ? LOCKED_COVER.teal : LOCKED_COVER.maroon)));
  if (part === 'hook') events.push(text(hook, LOCKED_COVER.bandTop - 28,
    Math.max(190, Math.min(260, Math.floor(900 / (hook.length * 0.283)))), '111111'));
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Draw,Poppins SemiBold,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\nStyle: Text,Poppins SemiBold,120,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,8,60,60,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events.join('\n')}\n`;
}
/** Locked cream-arch cover from a frame of the rendered video. */
export async function renderLockedCover(frame: { bytes: Buffer; mime: string }, input: { title?: string }) {
  const dir = await mkdtemp(join(tmpdir(), 'asiko-locked-cover-'));
  try {
    const ext = /png/.test(frame.mime) ? 'png' : /webp/.test(frame.mime) ? 'webp' : 'jpg';
    await writeFile(join(dir, `frame.${ext}`), frame.bytes);
    await writeFile(join(dir, 'cover.ass'), lockedCoverAss(input.title, 'main'));
    await writeFile(join(dir, 'hook.ass'), lockedCoverAss(input.title, 'hook'));
    const filter = [
      `color=c=0x${LOCKED_COVER.cream}:s=1080x1920[bg]`,
      // Frame hasil video: panel bawah utuh 1080x900, tidak tertutup teks.
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,crop=1080:900:0:170[fg]`,
      `[bg][fg]overlay=0:${LOCKED_COVER.bandBottom}[base]`,
      `[base]${assFilter('cover.ass')},drawbox=x=0:y=${LOCKED_COVER.bandTop}:w=1080:h=${LOCKED_COVER.bandBottom - LOCKED_COVER.bandTop}:color=0x${LOCKED_COVER.yellow}:t=fill,${assFilter('hook.ass')},format=yuv420p[out]`,
    ].join(';');
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', `frame.${ext}`, '-filter_complex', filter,
      '-map', '[out]', '-frames:v', '1', '-q:v', '3', 'cover.jpg'], { cwd: dir, timeout: 30_000, windowsHide: true });
    const bytes = await readFile(join(dir, 'cover.jpg'));
    if (!bytes.length) throw new Error('locked_cover_empty');
    return { bytes, mime: 'image/jpeg', text: lockedCoverText(input.title) };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
