import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FoodEdit } from './food-plan';

const run = promisify(execFile);

// The final edit of a culinary review (Review kuliner), from its nine shots:
//  - silence after the last word of a shot is trimmed (no dead air), a sentence is never cut;
//  - hard cuts between the shots of a scene, a 0.4 s dissolve (and audio crossfade) between scenes;
//  - only three overlays: the big hook text on the hook shot, subtitles of every sentence in short pieces, and the
//    CTA banner on the last shot; nothing on top of the frame otherwise;
//  - the owner's real photos replace two shots when they exist: the outlet (banner) and the product close-up, each
//    slowly zoomed, keeping the creator's voice of that shot;
//  - a soft original backsound (a warm pad made here, so nothing is copyrighted) under the voice, loudness -14 LUFS.

export const DISSOLVE = 0.4;
const W = 720, H = 1280;
export type FoodInserts = { outlet?: Buffer; product?: Buffer };

// Where a shot may be trimmed: the start of the silence that runs to its end, plus a breath. Shots whose action
// continues after the words (the bite) are kept whole, and so is any shot without a clear trailing silence.
export function trimPoint(duration: number, silences: { start: number; end?: number }[], keepWhole = false) {
  if (keepWhole) return duration;
  const last = silences[silences.length - 1];
  if (!last || last.end !== undefined && last.end < duration - 0.05) return duration;
  if (duration - last.start < 0.3) return duration;
  return Math.min(duration, Math.max(1.5, last.start + 0.35));
}
export function parseSilences(log: string) {
  const out: { start: number; end?: number }[] = [];
  for (const match of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const value = Number(match[2]);
    if (match[1] === 'start') out.push({ start: Math.max(0, value) });
    else if (out.length) out[out.length - 1].end = value;
  }
  return out;
}

// Subtitles come in short pieces that follow the speech, never one block for the whole sentence.
export function subtitlePieces(line: string, from: number, to: number) {
  const words = line.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length || to <= from) return [];
  const count = Math.ceil(words.length / 5);
  const size = Math.ceil(words.length / count);
  const pieces: { text: string; start: number; end: number }[] = [];
  for (let i = 0; i < words.length; i += size) {
    const part = words.slice(i, i + size);
    pieces.push({ text: part.join(' '), start: from + (to - from) * i / words.length, end: from + (to - from) * (i + part.length) / words.length });
  }
  return pieces;
}

const assTime = (seconds: number) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assText = (text: string) => text.replace(/[\\{}]/g, '').replace(/[\r\n]+/g, ' ').trim();

// The overlay file: Sub (bottom, above TikTok's caption area), Hook (big, upper part), Banner (a box, last shot).
export function foodSubtitles(edit: FoodEdit, starts: number[], lengths: number[], total: number) {
  const events: string[] = [];
  const event = (style: string, start: number, end: number, text: string) => events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
  edit.shots.forEach((shot, index) => {
    const start = starts[index], length = lengths[index];
    const from = start + Math.min(shot.speechStart, length - 0.2);
    const to = start + Math.min(Math.max(shot.speechEnd, shot.speechStart + 0.8), length - 0.05);
    for (const piece of subtitlePieces(shot.line, from, to)) event('Sub', piece.start, piece.end, assText(piece.text));
  });
  if (edit.hookText.length) {
    const [head, ...rest] = edit.hookText.map(assText);
    event('Hook', 0, starts[0] + lengths[0], `{\\fad(120,200)}${head}${rest.length ? `\\N{\\fs40\\c&HFFFFFF&}${rest.join(' ')}` : ''}`);
  }
  if (edit.banner) event('Banner', starts[starts.length - 1], total, `{\\fad(250,0)}${assText(edit.banner)}`);
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Sub,DejaVu Sans,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,3,1,2,60,60,300,1',
    'Style: Hook,DejaVu Sans,60,&H0000E5FF,&H0000E5FF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,5,2,8,40,40,220,1',
    'Style: Banner,DejaVu Sans,42,&H00FFFFFF,&H00FFFFFF,&H00A02E6C,&H00A02E6C,1,0,0,0,100,100,0,0,3,14,0,2,50,50,420,1',
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...events, '',
  ].join('\n');
}

// A warm, slow pad: two soft major-seventh chords that drift into each other every 16 s.
const PAD = "aevalsrc='(0.5+0.5*sin(2*PI*t/16))*(sin(2*PI*220*t)+0.8*sin(2*PI*277.18*t)+0.7*sin(2*PI*329.63*t)+0.5*sin(2*PI*415.3*t))"
  + "+(0.5-0.5*sin(2*PI*t/16))*(sin(2*PI*146.83*t)+0.8*sin(2*PI*185*t)+0.7*sin(2*PI*220*t)+0.5*sin(2*PI*277.18*t))':s=48000";

export async function assembleFoodReview(clips: Buffer[], edit: FoodEdit, inserts: FoodInserts = {}) {
  if (!clips.length || clips.length !== edit.shots.length) throw new Error('food_clips_mismatch');
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'asko-food-'));
    const options = (timeout: number) => ({ cwd: dir!, timeout, windowsHide: true, maxBuffer: 16 << 20 });
    const probe = async (file: string) => {
      const media = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file], options(30_000))).stdout);
      return { duration: Number(media.format?.duration), audio: media.streams?.some((s: { codec_type: string }) => s.codec_type === 'audio') as boolean,
        video: media.streams?.some((s: { codec_type: string }) => s.codec_type === 'video') as boolean };
    };
    const pictures: Partial<Record<'outlet' | 'product', string>> = {};
    for (const kind of ['outlet', 'product'] as const) {
      if (inserts[kind]?.length) { pictures[kind] = `insert-${kind}`; await writeFile(join(/*turbopackIgnore: true*/ dir, pictures[kind]!), inserts[kind]!); }
    }
    const encode = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-ar', '48000'];
    const frame = `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30`;

    // 1. Each shot: trimmed after its last word, same size and frame rate, a real photo where one belongs.
    const lengths: number[] = [];
    for (const [index, shot] of edit.shots.entries()) {
      const input = `in-${index}.mp4`, output = `shot-${index}.mp4`;
      await writeFile(join(dir, input), clips[index]);
      const media = await probe(input);
      if (!Number.isFinite(media.duration) || media.duration <= 0 || media.duration > 15.1 || !media.video) throw new Error('Invalid scene video');
      const silence = media.audio ? (await run('ffmpeg', ['-nostdin', '-hide_banner', '-i', input, '-vn', '-af', 'silencedetect=noise=-32dB:d=0.3', '-f', 'null', '-'], options(30_000))).stderr : '';
      const keep = trimPoint(media.duration, parseSilences(silence), shot.id === 'hook' || shot.id === 's3a');
      const picture = shot.insert ? pictures[shot.insert] : undefined;
      const audioIn = media.audio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
      const args = picture
        ? ['-loop', '1', '-i', picture, '-i', input, ...audioIn, '-filter_complex',
          `[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(zoom+0.0009,1.15)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,setsar=1[v]`,
          '-map', '[v]', '-map', media.audio ? '1:a:0' : '2:a:0']
        : ['-i', input, ...audioIn, '-vf', frame, '-map', '0:v:0', '-map', media.audio ? '0:a:0' : '1:a:0'];
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-filter_threads', '1', ...args, '-af', 'apad', '-t', keep.toFixed(2), ...encode, output], options(90_000));
      lengths.push((await probe(output)).duration);
    }

    // 2. Scenes: the shots of one scene back to back (hard cuts).
    const scenes = [...new Set(edit.shots.map(shot => shot.scene))];
    const sceneFiles: string[] = [], sceneLengths: number[] = [];
    for (const scene of scenes) {
      const members = edit.shots.flatMap((shot, index) => shot.scene === scene ? [index] : []);
      const list = `scene-${scene}.txt`, file = `scene-${scene}.mp4`;
      await writeFile(join(dir, list), members.map(index => `file 'shot-${index}.mp4'`).join('\n'));
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-safe', '1', '-protocol_whitelist', 'file', '-i', list, '-c', 'copy', file], options(60_000));
      sceneFiles.push(file);
      sceneLengths.push((await probe(file)).duration);
    }

    // 3. Where every shot starts in the final video (each dissolve overlaps two scenes by DISSOLVE seconds).
    const sceneStarts = sceneLengths.map((_, g) => sceneLengths.slice(0, g).reduce((a, b) => a + b, 0) - DISSOLVE * g);
    const starts = edit.shots.map((shot, index) => {
      const g = scenes.indexOf(shot.scene);
      const before = edit.shots.slice(0, index).reduce((sum, other, j) => sum + (other.scene === shot.scene ? lengths[j] : 0), 0);
      return sceneStarts[g] + before;
    });
    const total = sceneLengths.reduce((a, b) => a + b, 0) - DISSOLVE * (sceneLengths.length - 1);
    await writeFile(join(dir, 'subs.ass'), foodSubtitles(edit, starts, lengths, total));

    // 4. One pass: dissolves, overlays, backsound, loudness, fade in and out.
    const n = sceneFiles.length;
    const graph: string[] = sceneFiles.map((_, i) => `[${i}:v]settb=AVTB,fps=30,format=yuv420p[v${i}];[${i}:a]aresample=48000[a${i}]`);
    let video = 'v0', audio = 'a0', offset = 0;
    for (let i = 1; i < n; i++) {
      offset += sceneLengths[i - 1] - DISSOLVE;
      graph.push(`[${video}][v${i}]xfade=transition=fade:duration=${DISSOLVE}:offset=${offset.toFixed(3)}[vx${i}]`, `[${audio}][a${i}]acrossfade=d=${DISSOLVE}[ax${i}]`);
      video = `vx${i}`; audio = `ax${i}`;
    }
    const end = Math.max(0, total - 0.8).toFixed(3);
    graph.push(`[${video}]ass=subs.ass,fade=t=in:st=0:d=0.4,fade=t=out:st=${end}:d=0.8[vout]`);
    graph.push(`[${n}:a]lowpass=f=1500,tremolo=f=0.2:d=0.25,volume=0.05,afade=t=in:d=1.5,afade=t=out:st=${Math.max(0, total - 1.5).toFixed(3)}:d=1.5[pad]`);
    graph.push(`[${audio}][pad]amix=inputs=2:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,afade=t=in:d=0.3,afade=t=out:st=${end}:d=0.8[aout]`);
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-filter_threads', '1', ...sceneFiles.flatMap(file => ['-i', file]),
      '-f', 'lavfi', '-t', total.toFixed(3), '-i', PAD, '-filter_complex', graph.join(';'), '-map', '[vout]', '-map', '[aout]',
      '-t', total.toFixed(3), ...encode, '-b:a', '160k', '-movflags', '+faststart', 'final.mp4'], options(240_000));
    return { video: await readFile(join(dir, 'final.mp4')), duration: total };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
