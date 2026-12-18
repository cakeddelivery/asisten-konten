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
