import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildScenes } from '../connector/flow-prompt.mjs';
import { COVER_MAX_LINES, COVER_MAX_LINE_CHARS, COVER_SAFE_ZONE, coverDesign, coverHook, coverLines, renderCoverArt } from '../src/lib/cover-art';
import { checkProductClips, parseVerdicts, productQcPrompt } from '../src/lib/food-qc';

const brief = { title: 'Gamis Malaysia Layer Elegan', goal: 'Jualan gamis', audience: 'Muslimah', tone: 'Semangat',
  persona: 'AFFILIATOR', restrictions: '', cta: 'Keranjang kuning', duration: '8',
  product: { name: 'Gamis Malaysia Layer Elegan', knowledge: 'Layer elegan, bahan adem', photo: true } };

test('cover hook is short, safe-zone wrapped and unique per draft seed', () => {
  const a = coverHook({ seed: 'draft-a', title: brief.title, caption: 'Gamis layer ini adem banget dipakai harian #fashion' });
  const b = coverHook({ seed: 'draft-b', title: brief.title, caption: 'Kenalan dulu sama gamis layer elegan ini ya #fashion' });
  assert.notEqual(a, b);
  for (const hook of [a, b, coverHook({ seed: 'x', title: brief.title })]) {
    assert.ok(hook.split(/\s+/).length <= 7, hook);
    const lines = coverLines(hook);
    assert.ok(lines.length <= COVER_MAX_LINES);
    assert.ok(lines.every(line => line.length <= COVER_MAX_LINE_CHARS), lines.join('|'));
  }
  assert.ok(COVER_SAFE_ZONE.left >= 100 && COVER_SAFE_ZONE.right >= 100 && COVER_SAFE_ZONE.top >= 150);
  assert.notDeepEqual(coverDesign('draft-a'), coverDesign('draft-b'));
});

test('cover composite renders 1080x1920 JPEG from real photo without stretching source', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-cover-test-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const photoPath = join(dir, 'photo.jpg');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=purple:size=600x900', '-frames:v', '1', '-y', photoPath]);
  const cover = await renderCoverArt({ bytes: readFileSync(photoPath), mime: 'image/jpeg' },
    { seed: 'draft-cover-1', title: brief.title, caption: 'Gamis layer adem banget!' });
  assert.equal(cover.mime, 'image/jpeg'); assert.ok(cover.bytes.length > 1000);
  const out = join(dir, 'cover.jpg'); await import('node:fs').then(fs => fs.writeFileSync(out, cover.bytes));
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', out]).toString());
  assert.deepEqual([probe.streams[0].width, probe.streams[0].height], [1080, 1920]);
});

test('8/10s brief terkunci 5 scene, longer keeps five-shot grammar', () => {
  for (const duration of [8, 10, 15, 20, 25, 30]) {
    const plan = buildScenes(brief, { duration, voice: 'female' });
    const text = plan.scenes.map((s: any) => s.prompt).join(' ');
    assert.match(text, /FINAL CTA/);
    if (duration <= 10) {
      assert.match(text, /SCENE 1 HOOK/); assert.match(text, /SCENE TRY-ON/);
      assert.match(text, /SCENE CLOSE-UP BUKTI RELEVAN/); assert.match(text, /SCENE PRODUCT DETAIL/);
      assert.match(text, /LOCKED BRIEF/); assert.match(text, /NATURAL HUMAN STYLE/);
      assert.equal(plan.scenes.length, 5);
    } else {
      assert.match(text, /HOOK CLOSE-UP/);
      assert.match(text, /MODEL TALKING/);
      assert.match(text, /TRY-ON \/ USE/); assert.match(text, /PRODUCT DETAIL/);
    }
    assert.match(text, /never one long static talking shot/);
    assert.match(text, /PRODUCT LOCK \/ ANTI-GLITCH/);
    assert.equal(plan.scenes.reduce((n: number, s: any) => n + (s.finalDuration ?? s.duration), 0), duration);
    assert.equal(plan.storyboard![0].part, duration <= 10 ? 'Hook — nama produk' : 'Hook close-up produk');
    assert.equal(plan.storyboard![plan.storyboard!.length - 1].part, 'CTA');
  }
});

test('strict product QC rejects dimensions, glitches, hands and missing verdicts', async t => {
  const prompt = productQcPrompt('Gamis', 'ungu layer', 1, true);
  assert.match(prompt, /dimensions or size relative/); assert.match(prompt, /morphing\/melting/);
  assert.match(prompt, /extra\/missing fingers/); assert.match(prompt, /Do not pass a clip you cannot verify/);
  assert.match(prompt, /four per clip/); assert.match(prompt, /frame by frame/); assert.match(prompt, /spinning on its own/);
  assert.match(prompt, /switching hands/); assert.match(prompt, /black\/blank still/); assert.match(prompt, /identical frozen stills/);
  assert.deepEqual(parseVerdicts('{"shots":[]}', [0], true), [{ index: 0, ok: false, problems: ['QC tidak memberi verdict jelas'] }]);
  const dir = mkdtempSync(join(tmpdir(), 'asko-qc-test-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'clip.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=10:duration=1', '-pix_fmt', 'yuv420p', '-y', path]);
  let images = 0;
  const result = await checkProductClips({ name: 'Gamis', look: 'ungu', worn: true,
    photo: { mimeType: 'image/jpeg', data: Buffer.from('photo') }, clips: [{ index: 0, bytes: readFileSync(path) }] },
    async req => { images = req.images.length; return '{"shots":[{"shot":1,"ok":false,"problems":["ukuran produk berubah"]}]}'; });
  assert.equal(images, 5, 'reference + 4 stills');
  assert.ok(result.checked && !result.shots[0].ok);
});
