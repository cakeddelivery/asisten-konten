import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseJsonLoose } from './gemini-core';
import type { FoodShot } from './food-plan';

const run = promisify(execFile);

// QUALITY CHECK of a culinary review's shots (Review kuliner), before it is edited and posted.
// The brief this format comes from is strict about one thing: the creator always looks the same (face, jacket
// colours, helmet, glasses), and a shot that drifts is made again, alone, never edited in. A video model cannot
// promise that, so it is checked: two stills of every shot go to Gemini with the character's reference photo and
// written look; a shot it rejects is rendered once more by the connector; a video that still fails is held for the
// owner instead of being posted. Only pictures are checked: voice, accent and lip sync cannot be judged here.

export type QcVerdict = { index: number; ok: boolean; problems: string[] };
export type QcResult = { checked: true; shots: QcVerdict[] } | { checked: false; reason: string };
export type QcImage = { mimeType: string; data: Buffer };
export type QcAsk = (request: { system: string; prompt: string; images: QcImage[] }) => Promise<string>;

// What each shot should show, so a shot is judged against its own purpose (the hook is a close-up while eating).
const SHOT_NAMES: Record<string, string> = {
  hook: 'hook: close-up, the presenter about to eat / eating the dish', s1a: 'greeting in front of the food stall', s1b: 'pointing at the stall',
  s1c: 'sitting at a table with the dish', s2a: 'lifting the dish toward the lens', s2b: 'close-up of the dish', s2c: 'holding the dish beside the face',
  s3a: 'first bite and honest reaction', s3b: 'thumbs up to the lens',
};

// Two stills of a clip (at a third and at two thirds), small JPEGs: enough to judge clothes and face.
export async function clipFrames(bytes: Buffer, count = 2) {
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'asko-qc-'));
    const options = { cwd: dir, timeout: 30_000, windowsHide: true };
    await writeFile(join(dir, 'clip.mp4'), bytes);
    const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', 'clip.mp4'], options)).stdout);
    const duration = Number(probe.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Invalid clip');
    const frames: Buffer[] = [];
    for (let i = 0; i < count; i++) {
      const name = `f${i}.jpg`;
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-ss', (duration * (i + 1) / (count + 1)).toFixed(2), '-i', 'clip.mp4', '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '5', name], options);
      frames.push(await readFile(join(dir, name)));
    }
    return frames;
  } finally { if (dir) await rm(dir, { recursive: true, force: true }); }
}

export function qcPrompt(look: string, shots: { index: number; id: string }[], hasReference: boolean) {
  return [
    hasReference ? 'IMAGE 1 is the reference photo of the presenter. The images after it are stills from the shots listed below, two per shot, in this order.'
      : 'The images are stills from the shots listed below, two per shot, in this order.',
    'The presenter must look exactly like this in every shot: ' + (look || 'the same person in every shot') + '.',
    'Shots: ' + shots.map(shot => `shot ${shot.index + 1} (${SHOT_NAMES[shot.id] ?? shot.id})`).join('; ') + '.',
    'Reject a shot ONLY for a problem that is clearly visible:',
    '- a different person (face clearly not the reference), or no presenter at all where the shot needs one;',
    '- a clothing colour that changed (e.g. purple became blue), a described accessory missing (helmet, glasses, hijab), or clothes that changed;',
    '- a cartoon, CGI or plastic look; deformed hands or faces;',
    '- invented readable text on screen or on signs (a logo that is part of the described clothes is fine).',
    'Ignore lighting, motion blur, camera angle, small background changes, and the dish itself.',
    'Answer only JSON: {"shots":[{"shot": number, "ok": boolean, "problems": [short Indonesian description, max 8 words]}]} with one entry per shot.',
  ].join('\n');
}

// A shot the model did not answer for is taken as passed: QC may hold a video back, never invent a failure.
export function parseVerdicts(text: string, indexes: number[], strict = false): QcVerdict[] {
  const parsed = parseJsonLoose<{ shots?: { shot?: unknown; ok?: unknown; problems?: unknown }[] }>(text);
  const byShot = new Map((parsed?.shots ?? []).map(item => [Number(item.shot), item]));
  return indexes.map(index => {
    const item = byShot.get(index + 1);
    const problems = Array.isArray(item?.problems) ? item.problems.map(p => String(p).replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean).slice(0, 3) : [];
    const ok = strict ? item?.ok === true : item?.ok !== false;
    return { index, ok, problems: ok ? [] : problems.length ? problems : [strict ? 'QC tidak memberi verdict jelas' : 'tidak sesuai karakter'] };
  });
}

// Checks the given clips. `skip`: shots whose picture the edit replaces with the owner's real photo (not judged).
export async function checkFoodClips(input: { look: string; reference?: QcImage; shots: Pick<FoodShot, 'id'>[]; clips: { index: number; bytes: Buffer }[]; skip?: number[] }, ask: QcAsk): Promise<QcResult> {
  const judged = input.clips.filter(clip => !input.skip?.includes(clip.index) && input.shots[clip.index]);
  const passed = input.clips.filter(clip => !judged.includes(clip)).map(clip => ({ index: clip.index, ok: true, problems: [] }));
  if (!judged.length) return { checked: true, shots: passed };
  const images: QcImage[] = input.reference ? [input.reference] : [];
  for (const clip of judged) for (const frame of await clipFrames(clip.bytes)) images.push({ mimeType: 'image/jpeg', data: frame });
  const shots = judged.map(clip => ({ index: clip.index, id: input.shots[clip.index].id }));
  const answer = await ask({ system: 'You check AI video shots for character continuity. Be fair: only clear problems fail a shot.',
    prompt: qcPrompt(input.look, shots, !!input.reference), images });
  return { checked: true, shots: [...passed, ...parseVerdicts(answer, shots.map(shot => shot.index))].sort((a, b) => a.index - b.index) };
}

// The summary the connector sends with a delivery, after its retakes.
export type QcSummary = { checked: boolean; failed: { index: number; problems: string[] }[]; retaken: number[] };
export function parseQcSummary(value: unknown): QcSummary | undefined {
  const v = value as Partial<QcSummary> | null;
  if (!v || typeof v !== 'object' || typeof v.checked !== 'boolean') return undefined;
  const failed = Array.isArray(v.failed) ? v.failed.flatMap(item => Number.isInteger(item?.index) && item.index >= 0 && item.index < 9
    ? [{ index: item.index, problems: Array.isArray(item.problems) ? item.problems.map(p => String(p).slice(0, 80)).slice(0, 3) : [] }] : []).slice(0, 9) : [];
  const retaken = Array.isArray(v.retaken) ? v.retaken.filter(i => Number.isInteger(i) && i >= 0 && i < 9).slice(0, 9) : [];
  return { checked: v.checked, failed, retaken };
}
// What the owner reads about a held video: "Shot 3: jaket jadi biru; Shot 7: kacamata hilang".
export const qcNote = (summary: QcSummary) => summary.failed.map(item => `Shot ${item.index + 1}: ${item.problems.join(', ') || 'tidak sesuai karakter'}`).join('; ').slice(0, 300);

// PRODUCT CHECK of an ordinary product video: the product in the video must be the product in its photo (Menu
// Produk). Four stills of every clip go to Gemini after the product photo for frame-by-frame glitch inspection; a clip where the product is visible and
// clearly different (colour, pattern, type, cut) is rejected, rendered once more, and a video that still fails is
// held for the owner instead of being posted.
export function productQcPrompt(name: string, look: string, clips: number, worn: boolean) {
  return [
    `IMAGE 1 is the real photo of the product being sold: ${name}.` + (look ? ` Written description of it: ${look}.` : ''),
    `The images after it are stills from ${clips} video clip(s), four per clip, in order (clip 1 first). Inspect every still frame by frame; one clear glitch in any still rejects the clip.`,
    worn ? 'In the video the presenter WEARS this product.' : 'In the video the presenter shows or uses this product.',
    'For each clip, compare the product visible in its stills with IMAGE 1 (ignore the person, pose, background and lighting in IMAGE 1).',
    'Reject a clip when ANY still clearly shows:',
    '- product shape, silhouette, dimensions or size relative to hand/body different from IMAGE 1, or size changing between stills;',
    '- another colour, pattern/print, type/cut, logo/text placement, fastening, lace/detail or packaging;',
    '- product morphing/melting, duplicated or missing parts, floating, spinning on its own, appearing/disappearing, switching hands without cause, clipping through hand/body/surface, impossible grip or contact;',
    '- deformed/extra/missing fingers or limbs, warped face, presenter/product changing identity, clothes or accessories between stills, or garbled invented text;',
    '- a black/blank still, identical frozen stills, or text/graphics covering the face or chest-to-head of the subject;',
    '- the product absent from every still of a clip that should show it.',
    'Lighting shade and normal perspective are fine. Do not pass a clip you cannot verify: ok=false with problem "produk tidak terverifikasi".',
    'Answer only JSON: {"shots":[{"shot": number, "ok": boolean, "problems": [short Indonesian description, max 8 words]}]} with one entry per clip (shot = clip number).',
  ].join('\n');
}
export async function checkProductClips(input: { name: string; look: string; worn: boolean; photo: QcImage; clips: { index: number; bytes: Buffer }[] }, ask: QcAsk): Promise<QcResult> {
  if (!input.clips.length) return { checked: true, shots: [] };
  const images: QcImage[] = [input.photo];
  const ordered = [...input.clips].sort((a, b) => a.index - b.index);
  for (const clip of ordered) for (const frame of await clipFrames(clip.bytes, 4)) images.push({ mimeType: 'image/jpeg', data: frame });
  const answer = await ask({ system: 'You are a strict product-fidelity and anti-glitch QC. Pass only clips clearly matching the reference photo with plausible physics.',
    prompt: productQcPrompt(input.name, input.look, ordered.length, input.worn), images });
  // Gemini numbers the clips 1..n in the order sent; the verdicts are mapped back to the clips' own indexes.
  const verdicts = parseVerdicts(answer, ordered.map((_, n) => n), true);
  return { checked: true, shots: verdicts.map((verdict, n) => ({ ...verdict, index: ordered[n].index, problems: verdict.ok ? [] : verdict.problems.length && verdict.problems[0] !== 'tidak sesuai karakter' ? verdict.problems : ['produk beda dengan foto'] })) };
}
// What the owner reads about a held product video: "Klip 2: warna maroon, bukan ungu".
export const productQcNote = (summary: QcSummary) => ('Produk di video beda dengan foto produk. ' + summary.failed.map(item => `Klip ${item.index + 1}: ${item.problems.join(', ') || 'produk beda dengan foto'}`).join('; ')).slice(0, 300);
