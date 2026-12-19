import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options2 = (cwd: string) => ({ cwd, timeout: 45_000, windowsHide: true });

export type AssembleOptions = {
  // Per clip: keep only the first N seconds (locked brief scenes are
  // generated 4 s and trimmed to their final 2 s / 1.5 s).
  trimSeconds?: number[];
  // Locked thumbnail (cream arch from a result frame) shown for exactly
  // thumbnailSeconds at the very start, for TikTok thumbnail selection.
  cover?: { bytes: Buffer; mime: string };
  thumbnailSeconds?: number;
};

/** One frame of a result clip, for the locked cream-arch thumbnail. The
 * cover picture always comes from the rendered video itself, never from a
 * catalogue photo or a separately drawn thumbnail. */
export async function extractVideoFrame(clip: Blob, atSeconds = 0.5) {
  const directory = await mkdtemp(join(tmpdir(), 'asko-frame-'));
  try {
    await writeFile(join(directory, 'in.mp4'), Buffer.from(await clip.arrayBuffer()));
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-ss', String(atSeconds), '-i', 'in.mp4',
      '-frames:v', '1', '-q:v', '2', 'frame.jpg'],
      { cwd: directory, timeout: 30_000, windowsHide: true });
    const bytes = await readFile(join(directory, 'frame.jpg'));
    if (!bytes.length) throw new Error('frame_empty');
    return { bytes, mime: 'image/jpeg' };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function assembleVideo(clips: Blob[], fadeSeconds = 0, options: AssembleOptions = {}) {
  if (clips.length < 1 || clips.length > 9) throw new Error('Expected 1 to 9 clips');
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'asko-assemble-'));
    const ffmpegOptions = { cwd: directory, timeout: 45_000, windowsHide: true };
    const outputs: string[] = [];
    for (const [index, clip] of clips.entries()) {
      const input = 'input-' + index + '.mp4';
      const output = 'scene-' + index + '.mp4';
      await writeFile(join(directory, input), Buffer.from(await clip.arrayBuffer()));
      const inputArgs = ['-protocol_whitelist', 'file', '-f', 'mov', '-i', input];
      const probe = await run('ffprobe', ['-v', 'error', ...inputArgs, '-show_entries',
        'stream=codec_type:format=duration', '-of', 'json'], ffmpegOptions);
      const media = JSON.parse(probe.stdout);
      const duration = Number(media.format?.duration);
      if (!Number.isFinite(duration) || duration <= 0 || duration > 15.1 ||
          !media.streams?.some((stream: { codec_type: string }) => stream.codec_type === 'video')) {
        throw new Error('Invalid scene video');
      }
      const hasAudio = media.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio');
      const trim = options.trimSeconds?.[index];
      const outDuration = trim && trim > 0 ? Math.min(duration, trim) : duration;
      const fade = Math.min(fadeSeconds, outDuration / 4);
      const transitions = fade > 0 ? [
        ...(index > 0 ? [`fade=t=in:st=0:d=${fade}`] : []),
        ...(index < clips.length - 1 ? [`fade=t=out:st=${outDuration - fade}:d=${fade}`] : []),
      ] : [];
      const filters = [
        'scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2',
        'pad=720:1280:(ow-iw)/2:(oh-ih)/2', 'setsar=1', 'fps=30', ...transitions,
      ];
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-filter_threads', '1', '-threads', '2', ...inputArgs,
        ...(!hasAudio ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'] : []),
        '-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0', '-af', 'apad', '-t', String(outDuration),
        '-vf', filters.join(','),
        '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p', '-maxrate', '4M', '-bufsize', '8M',
        '-c:a', 'aac', '-ac', '2', '-ar', '48000', output], ffmpegOptions);
      outputs.push(output);
    }

    if (options.cover) {
      // Thumbnail mentok 0,1 detik (keputusan Cak): 3 frame di 30 fps,
      // silent, sebelum scene hook. Lebih lama dinilai kelamaan.
      const thumbSeconds = options.thumbnailSeconds ?? 0.1;
      const ext = /png/.test(options.cover.mime) ? 'png' : 'jpg';
      await writeFile(join(directory, `cover.${ext}`), options.cover.bytes);
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-i', `cover.${ext}`,
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        '-map', '0:v:0', '-map', '1:a:0', '-t', String(thumbSeconds),
        '-vf', 'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30',
        '-frames:v', String(Math.max(1, Math.round(thumbSeconds * 30))),
        '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-ac', '2', '-ar', '48000', 'scene-cover.mp4'], options2(directory));
      outputs.unshift('scene-cover.mp4');
    }
    await writeFile(join(directory, 'scenes.txt'), outputs.map(file => "file '" + file + "'").join('\n'));
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-safe', '1', '-protocol_whitelist', 'file',
      '-i', 'scenes.txt', '-c', 'copy', '-movflags', '+faststart', 'final.mp4'], ffmpegOptions);
    const video = await readFile(join(directory, 'final.mp4'));
    return video;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
