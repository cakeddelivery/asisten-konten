import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { buildScenes } from '../connector/flow-prompt.mjs';
import { alignSpeech, burnSubtitles, fontsDir, SUBTITLE_FONT, SUBTITLE_MARGIN_BOTTOM, SUBTITLE_MARGIN_RIGHT, videoSubtitles, voicedParts } from '../src/lib/video-subtitles';
import { productionProfile } from '../src/lib/workspace-data';

const run = promisify(execFile);
const brief = { title: 'Tumbler Stainless', persona: 'SELLER', cta: 'Keranjang kuning', goal: 'Jual', audience: 'Umum', tone: 'Santai', restrictions: '' };

test('the planner gives every clip its spoken lines with the moments the prompt asks for', () => {
  for (const duration of [8, 10, 15, 20, 25, 30]) {
    const plan = buildScenes(brief, { duration });
    assert.equal(plan.speech?.length, plan.scenes.length, duration + ' s: one list per clip');
    plan.speech!.forEach((lines, index) => {
      for (const line of lines) {
        assert.ok(plan.scenes[index].prompt.includes(`${line.start.toFixed(1)}-${line.end.toFixed(1)} s: she says in Indonesian, "${line.text}"`), line.text);
        assert.ok(line.end <= plan.scenes[index].duration - 0.5);
      }
    });
  }
});

test('subtitles sit above TikTok\'s caption area and clear of its buttons, in Poppins, three words at most', () => {
  const ass = videoSubtitles([{ duration: 8, speech: [{ start: 0, end: 1.8, text: 'Tunggu! Tumbler Stainless beda.' }, { start: 5.3, end: 7.1, text: 'Cek keranjang kuning ya.' }] },
    { duration: 5, speech: [{ start: 0.3, end: 2.1, text: 'Halus, nggak kasar.' }] }]);
  const style = ass.split('\n').find(line => line.startsWith('Style: Sub,'))!.split(',');
  assert.equal(style[1], SUBTITLE_FONT);
  assert.equal(style[18], '2', 'bottom centre');
  // TikTok covers about the lowest 300 px (caption, name, music, yellow cart) and the right 100 px of 720x1280.
  assert.ok(SUBTITLE_MARGIN_BOTTOM >= 360 && Number(style[21]) === SUBTITLE_MARGIN_BOTTOM);
  assert.ok(SUBTITLE_MARGIN_RIGHT >= 110 && Number(style[20]) === SUBTITLE_MARGIN_RIGHT);
  assert.ok(Number(style[2]) >= 40 && Number(style[2]) <= 52, 'firm but not oversized');
  assert.equal(style[15], '1', 'an outline, not a box over the picture');
  const events = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
  for (const event of events) assert.ok(event.split(',,0,0,0,,')[1].split(' ').length <= 3, event);
  assert.match(events[0], /0:00:00\.00,/);
  assert.ok(events.some(event => event.includes('0:00:08.30') && event.includes('Halus')), 'the second clip is shifted by the first one\'s length');
  assert.ok(fontsDir(), 'the Poppins font ships with the app');
});

test('the words follow the real speech in the clip, or the plan when the audio does not match it', () => {
  const log = 'silence_start: 1.95\nsilence_end: 3.05\nsilence_start: 4.7\nsilence_end: 5.4\nsilence_start: 7.2\n';
  const voiced = voicedParts(log, 8);
  assert.deepEqual(voiced.map(part => [part.start, part.end]), [[0, 1.95], [3.05, 4.7], [5.4, 7.2]]);
  const planned = [{ start: 0, end: 1.8, text: 'a' }, { start: 2.8, end: 4.6, text: 'b' }, { start: 5.3, end: 7.1, text: 'c' }];
  assert.deepEqual(alignSpeech(planned, voiced, 8).map(line => line.start), [0, 3.05, 5.4]);
  assert.deepEqual(alignSpeech(planned, voiced.slice(0, 2), 8).map(line => line.start), [0, 2.8, 5.3], 'a different count keeps the plan');
  assert.deepEqual(voicedParts('silence_start: 1.0\nsilence_end: 1.1\n', 3).map(part => [part.start, part.end]), [[0, 3]], 'a breath does not split a line');
});

test('a profile can switch subtitles on; the video gets them burned in', async () => {
  assert.equal(productionProfile.parse({ accountId: 'a', videosPerDay: 1, duration: '8', resolution: '720p', recommendedTimes: ['19:00'], enabled: true, subtitles: true }).subtitles, true);
  const dir = await mkdtemp(join(tmpdir(), 'asko-subs-test-'));
  try {
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x334455:s=720x1280:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=300:d=4',
      '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(dir, 'clip.mp4')]);
    const bytes = await readFile(join(dir, 'clip.mp4'));
    const out = await burnSubtitles(bytes, [{ bytes, duration: 4, speech: [{ start: 0.2, end: 3, text: 'Cek keranjang kuning' }] }]);
    await (await import('node:fs/promises')).writeFile(join(dir, 'out.mp4'), out);
    // The frame at 1 s has white text pixels in the subtitle band (above the caption area) and none in the caption area.
    const band = async (y: number) => (await run('ffmpeg', ['-hide_banner', '-ss', '1', '-i', join(dir, 'out.mp4'), '-frames:v', '1', '-vf',
      `crop=720:60:0:${y},format=gray,signalstats,metadata=print:key=lavfi.signalstats.YMAX`, '-f', 'null', '-'])).stderr;
    const ymax = (text: string) => Number(text.match(/YMAX=(\d+)/)?.[1]);
    assert.ok(ymax(await band(1280 - 400 - 60)) > 200, 'white subtitle text above the caption area');
    assert.ok(ymax(await band(1280 - 200)) < 120, 'nothing drawn where TikTok shows the caption');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
