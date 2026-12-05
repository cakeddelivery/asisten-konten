import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function assembleVideo(clips: Blob[], fadeSeconds = 0) {
  if (clips.length < 1 || clips.length > 9) throw new Error('Expected 1 to 9 clips');
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'asko-assemble-'));
    const options = { cwd: directory, timeout: 45_000, windowsHide: true };
    const outputs: string[] = [];
    for (const [index, clip] of clips.entries()) {
      const input = 'input-' + index + '.mp4';
      const output = 'scene-' + index + '.mp4';
      await writeFile(join(directory, input), Buffer.from(await clip.arrayBuffer()));
      const inputArgs = ['-protocol_whitelist', 'file', '-f', 'mov', '-i', input];
      const probe = await run('ffprobe', ['-v', 'error', ...inputArgs, '-show_entries',
        'stream=codec_type:format=duration', '-of', 'json'], options);
      const media = JSON.parse(probe.stdout);
      const duration = Number(media.format?.duration);
      if (!Number.isFinite(duration) || duration <= 0 || duration > 15.1 ||
          !media.streams?.some((stream: { codec_type: string }) => stream.codec_type === 'video')) {
        throw new Error('Invalid scene video');
      }
      const hasAudio = media.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio');
      const fade = Math.min(fadeSeconds, duration / 4);
      const transitions = fade > 0 ? [
        ...(index > 0 ? [`fade=t=in:st=0:d=${fade}`] : []),
        ...(index < clips.length - 1 ? [`fade=t=out:st=${duration - fade}:d=${fade}`] : []),
      ] : [];
      const filters = [
        'scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2',
        'pad=720:1280:(ow-iw)/2:(oh-ih)/2', 'setsar=1', 'fps=30', ...transitions,
      ];
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-filter_threads', '1', '-threads', '2', ...inputArgs,
        ...(!hasAudio ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'] : []),
        '-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0', '-af', 'apad', '-t', String(duration),
        '-vf', filters.join(','),
        '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p', '-maxrate', '4M', '-bufsize', '8M',
        '-c:a', 'aac', '-ac', '2', '-ar', '48000', output], options);
      outputs.push(output);
    }

    await writeFile(join(directory, 'scenes.txt'), outputs.map(file => "file '" + file + "'").join('\n'));
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-safe', '1', '-protocol_whitelist', 'file',
      '-i', 'scenes.txt', '-c', 'copy', '-movflags', '+faststart', 'final.mp4'], options);
    const video = await readFile(join(directory, 'final.mp4'));
    return video;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
