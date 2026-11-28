import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Stills are small (a 360 px wide JPEG), so the newest few stay in memory instead of decoding the video again.
const cache = new Map<string, Buffer>();
const misses = new Map<string, number>();
const limit = 80;

// One frame of a finished video as a JPEG, or undefined when there is no video yet.
// `load` runs only on a cache miss, because it decrypts the whole stored video.
export async function videoThumbnail(key: string, load: () => Buffer | undefined) {
  const cached = cache.get(key);
  if (cached) return cached;
  // A draft without a video is asked about on every page view; remember that for a minute.
  if ((misses.get(key) ?? 0) > Date.now()) return undefined;
  const video = load();
  if (!video?.length) { misses.set(key, Date.now() + 60_000); return undefined; }
  const dir = await mkdtemp(join(tmpdir(), 'asiko-thumb-'));
  try {
    const input = join(dir, 'in.mp4'), output = join(dir, 'out.jpg');
    await writeFile(input, video);
    const frame = (at: string) => run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-ss', at, '-i', input,
      '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', output], { timeout: 20_000 });
    // 0.8 s in skips a black first frame; a clip shorter than that falls back to its first frame.
    await frame('0.8').catch(() => frame('0'));
    const jpeg = await readFile(output);
    if (!jpeg.length) return undefined;
    cache.set(key, jpeg);
    misses.delete(key);
    if (cache.size > limit) cache.delete(cache.keys().next().value!);
    return jpeg;
  } catch { return undefined; }
  finally { await rm(dir, { recursive: true, force: true }); }
}
