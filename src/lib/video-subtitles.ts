import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// SUBTITLES burned into the video (the "Subtitle di video" switch of Produksi akun, and every culinary review).
//
// Where: TikTok covers the bottom of a video with the caption, the account name, the music line and (when the
// yellow cart is on) the product box, and the right edge with its buttons. On a 720x1280 frame that is about the
// lowest 300 px and the rightmost 100 px. The subtitle sits above that: its bottom edge 400 px from the bottom
// (two thirds of the way down), kept clear of the right-hand buttons, so neither covers the other and it stays
// below the face.
// How (brief terkunci Cak, 2026-12-19): font keren relevan — Poppins
// SemiBold italic kuning outline hitam tebal di pill sempit kiri-atas,
// jauh di atas zona keranjang kuning/caption TikTok dan tidak menutup
// wajah/model/produk utama (model di tengah frame, pill maks 3 kata).
// Font dibundel di public/fonts (SIL OFL) supaya sama di server produksi.
export const SUBTITLE_FONT = 'Poppins SemiBold';
export const SUBTITLE_SIZE = 46;
export const SUBTITLE_MARGIN_TOP = 170;
export const SUBTITLE_MARGIN_LEFT = 36;
export const SUBTITLE_MARGIN_RIGHT = 190;
// Alignment 7 = kiri-atas; BorderStyle 3 = pill/box semitransparan.
export const SUBTITLE_STYLE = `Style: Sub,${SUBTITLE_FONT},${SUBTITLE_SIZE},&H001FD2FF,&H001FD2FF,&H00000000,&H80000000,-1,-1,0,0,100,100,0,0,3,5,0,7,${SUBTITLE_MARGIN_LEFT},${SUBTITLE_MARGIN_RIGHT},${SUBTITLE_MARGIN_TOP},1`;
const W = 720, H = 1280;

// The bundled fonts, for libass. Without the folder libass falls back to a system font: the video is still made.
export function fontsDir() {
  const dir = join(/*turbopackIgnore: true*/ process.cwd(), 'public', 'fonts');
  return existsSync(dir) ? dir : undefined;
}
// The `ass` filter with the bundled fonts (the path is escaped for ffmpeg's filter syntax).
export function assFilter(file: string) {
  const dir = fontsDir();
  return dir ? `ass=${file}:fontsdir='${dir.replace(/\\/g, '/').replace(/'/g, "\\'").replace(/:/g, '\\:')}'` : `ass=${file}`;
}

export type SpeechWindow = { start: number; end: number; text: string };

// Subtitles come in short pieces that follow the speech, never one block for the whole sentence. The words of a
// line share its time in proportion to their number.
export function subtitlePieces(line: string, from: number, to: number, maxWords = 5) {
  const words = line.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length || to <= from) return [];
  const count = Math.ceil(words.length / maxWords);
  const size = Math.ceil(words.length / count);
  const pieces: { text: string; start: number; end: number }[] = [];
  for (let i = 0; i < words.length; i += size) {
    const part = words.slice(i, i + size);
    pieces.push({ text: part.join(' '), start: from + (to - from) * i / words.length, end: from + (to - from) * (i + part.length) / words.length });
  }
  return pieces;
}

export const assTime = (seconds: number) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
export const assText = (text: string) => text.replace(/[\\{}]/g, '').replace(/[\r\n]+/g, ' ').trim();

// The parts of a clip where something is heard, from ffmpeg's silencedetect log: short gaps (a breath between two
// words) are joined and blips shorter than 0.3 s are dropped.
export function voicedParts(log: string, duration: number) {
  const silences: { start: number; end: number }[] = [];
  for (const match of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const value = Math.max(0, Number(match[2]));
    if (match[1] === 'start') silences.push({ start: value, end: duration });
    else if (silences.length) silences[silences.length - 1].end = Math.min(duration, value);
  }
  const voiced: { start: number; end: number }[] = [];
  let at = 0;
  for (const silence of silences) {
    if (silence.start > at) voiced.push({ start: at, end: silence.start });
    at = Math.max(at, silence.end);
  }
  if (at < duration) voiced.push({ start: at, end: duration });
  const joined: { start: number; end: number }[] = [];
  for (const part of voiced) {
    const last = joined[joined.length - 1];
    if (last && part.start - last.end < 0.25) last.end = part.end;
    else joined.push({ ...part });
  }
  return joined.filter(part => part.end - part.start >= 0.3);
}

// When each line is really said. The clip's audio is used when it has exactly one voiced part per line, each near
// the moment the prompt asked for it (within 1.5 s); otherwise the planned moments are kept. A line is never shown
// past the end of its clip.
export function alignSpeech(planned: SpeechWindow[], voiced: { start: number; end: number }[], duration: number) {
  const fits = voiced.length === planned.length && planned.every((line, i) => Math.abs(voiced[i].start - line.start) <= 1.5);
  return planned.map((line, i) => {
    const start = fits ? voiced[i].start : line.start;
    const end = Math.min(duration - 0.05, fits ? voiced[i].end : line.end);
    return { ...line, start, end: Math.max(end, Math.min(duration - 0.05, start + 0.8)) };
  }).filter(line => line.end > line.start);
}

// The subtitle file for a video made of `clips` played back to back.
export function videoSubtitles(clips: { duration: number; speech: SpeechWindow[] }[], initialOffset = 0) {
  const events: string[] = [];
  let offset = initialOffset;
  for (const clip of clips) {
    for (const line of clip.speech) {
      for (const piece of subtitlePieces(line.text, offset + line.start, offset + line.end, 3)) {
        events.push(`Dialogue: 0,${assTime(piece.start)},${assTime(piece.end)},Sub,,0,0,0,,${assText(piece.text)}`);
      }
    }
    offset += clip.duration;
  }
  return assFile([SUBTITLE_STYLE], events);
}

export function assFile(styles: string[], events: string[]) {
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...events, '',
  ].join('\n');
}

// Burns subtitles into an assembled video (720x1280). Each clip's real speech is found in its own audio, so the
// words appear when they are said. Throws on failure: the caller then posts the video without subtitles.
export async function burnSubtitles(video: Buffer | Uint8Array, clips: { bytes: Buffer; duration: number; speech: SpeechWindow[] }[], options: { initialOffset?: number; loudnorm?: boolean } = {}) {
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'asko-subs-'));
    const execOptions = (timeout: number) => ({ cwd: dir!, timeout, windowsHide: true, maxBuffer: 16 << 20 });
    const timed: { duration: number; speech: SpeechWindow[] }[] = [];
    for (const [index, clip] of clips.entries()) {
      const file = `clip-${index}.mp4`;
      await writeFile(join(dir, file), clip.bytes);
      const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file], execOptions(30_000))).stdout);
      // Klip brief terkunci digenerate 4 detik tetapi finalnya dipotong:
      // timing subtitle mengikuti durasi final, bukan durasi generate.
      const probed = Number(probe.format?.duration) || clip.duration;
      const duration = clip.duration > 0 ? Math.min(probed, clip.duration) : probed;
      const audio = probe.streams?.some((stream: { codec_type: string }) => stream.codec_type === 'audio');
      const log = audio ? (await run('ffmpeg', ['-nostdin', '-hide_banner', '-i', file, '-vn', '-af', 'silencedetect=noise=-32dB:d=0.25', '-f', 'null', '-'], execOptions(30_000))).stderr : '';
      timed.push({ duration, speech: alignSpeech(clip.speech, audio ? voicedParts(log, duration) : [], duration) });
    }
    await writeFile(join(dir, 'subs.ass'), videoSubtitles(timed, options.initialOffset ?? 0));
    await writeFile(join(dir, 'in.mp4'), video);
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-filter_threads', '1', '-i', 'in.mp4', '-vf', assFilter('subs.ass'),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', '2', '-pix_fmt', 'yuv420p', '-maxrate', '4M', '-bufsize', '8M',
      // Lane azka: loudness dinormalkan -14 LUFS di edit yang sama.
      ...(options.loudnorm
        ? ['-af', 'loudnorm=I=-14:TP=-1:LRA=11', '-c:a', 'aac', '-ac', '2', '-ar', '48000']
        : ['-c:a', 'copy']),
      '-movflags', '+faststart', 'out.mp4'], execOptions(180_000));
    return await readFile(join(dir, 'out.mp4'));
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
