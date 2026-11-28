import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { assembleVideo } from '../src/lib/assemble-video';

async function main() {
  const dir = await mkdtemp(join(tmpdir(), 'asko-production-check-'));
  try {
    const clips: Blob[] = [];
    for (const color of ['red', 'blue']) {
      const path = join(dir, color + '.mp4');
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':s=360x640:d=1',
        '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', path], { timeout: 30_000 });
      clips.push(new Blob([new Uint8Array(await readFile(path))], { type: 'video/mp4' }));
    }
    const final = join(dir, 'final.mp4');
    await writeFile(final, await assembleVideo(clips, 0.22));
    const media = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
      'stream=codec_name,width,height:format=duration', '-of', 'json', final], { encoding: 'utf8', timeout: 30_000 }));
    const [video, audio] = media.streams;
    assert.equal(video.codec_name, 'h264');
    assert.equal(video.width, 720);
    assert.equal(video.height, 1280);
    assert.equal(audio.codec_name, 'aac');
    assert.ok(Math.abs(Number(media.format.duration) - 2) < 0.1);
    console.log('MP4 terverifikasi: 720×1280, H.264/AAC, dua klip, sekitar 2 detik.');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
