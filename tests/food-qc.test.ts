import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildScenes, colourLocks, criticalRules } from '../connector/flow-prompt.mjs';
import { createRenderer } from '../connector/flow-renderer.mjs';
import { createWorker } from '../connector/connector-worker.mjs';
import { checkFoodClips, parseQcSummary, parseVerdicts, qcNote, type QcImage } from '../src/lib/food-qc';
import { approveHeldPost, enqueueDirectJob, listDirectJobs } from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

const food = { price: 15000, outlet: 'Warung Mbah Mijan', location: 'Desa Balun', highlight: 'Kuliner unik', order: 'Pesen lewat Cak Ed Delivery' };
const brief = { persona: 'UMKM_OFFLINE', title: 'Manuk Koak', product: { name: 'Manuk Koak' }, food, dialect: 'jatim', voice: 'male',
  characterLook: 'Jaket ungu dengan strip oranye, helm kuning, kacamata hitam bulat' };
const SHOTS = ['hook', 's1a', 's1b', 's1c', 's2a', 's2b', 's2c', 's3a', 's3b'].map(id => ({ id }));

// A tiny real MP4 (ffmpeg test pattern), so frames can really be taken from it.
function clip(dir: string, name: string, seconds = 1) {
  const path = join(dir, name);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=160x284:rate=10:duration=${seconds}`, '-pix_fmt', 'yuv420p', '-y', path]);
  return readFileSync(path);
}

test('A: every colour in the written look is locked, and the critical rules travel with every scene', () => {
  const locks = colourLocks('Jaket ungu, strip oranye, helm kuning');
  assert.match(locks, /purple \(never blue/);
  assert.match(locks, /orange \(never red/);
  assert.match(locks, /yellow/);
  assert.equal(colourLocks('tanpa warna disebut'), '', 'no colour named: no lock');
  const rules = criticalRules('Jaket ungu', 'No overacting.');
  assert.match(rules, /^CRITICAL, NON-NEGOTIABLE/);
  assert.match(rules, /purple \(never blue/);
  assert.match(rules, /No overacting\.$/);
  const planned = buildScenes({ title: 'Kopi', goal: 'Jualan', audience: 'Umum', tone: 'Santai', persona: 'AFFILIATE', restrictions: '', cta: 'Klik' },
    { duration: 8, resolution: '720p', voice: 'female', character: 'Rani', look: 'Hijab ungu', setting: '' });
  for (const scene of planned.scenes) assert.match(scene.prompt, /CRITICAL, NON-NEGOTIABLE[\s\S]*purple \(never blue/, 'other personas get the rules too (A)');
});

test('verdicts: only a clear "ok: false" fails a shot; a missing answer passes', () => {
  const verdicts = parseVerdicts('```json\n{"shots":[{"shot":1,"ok":true},{"shot":3,"ok":false,"problems":["jaket jadi biru"]},{"shot":5,"ok":false}]}\n```', [0, 2, 4, 6]);
  assert.deepEqual(verdicts, [
    { index: 0, ok: true, problems: [] },
    { index: 2, ok: false, problems: ['jaket jadi biru'] },
    { index: 4, ok: false, problems: ['tidak sesuai karakter'] },
    { index: 6, ok: true, problems: [] },
  ]);
  assert.ok(parseVerdicts('bukan json', [0, 1]).every(v => v.ok), 'an unreadable answer never invents a failure');
});

test('checkFoodClips sends the reference photo and two stills per judged shot, and skips shots replaced by photos', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-qc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = clip(dir, 'a.mp4');
  const clips = [0, 1, 2, 5].map(index => ({ index, bytes }));
  let seen: { prompt: string; images: QcImage[] } | undefined;
  const result = await checkFoodClips({ look: brief.characterLook, reference: { mimeType: 'image/png', data: Buffer.from('ref') }, shots: SHOTS, clips, skip: [2, 5] },
    async request => { seen = request; return JSON.stringify({ shots: [{ shot: 1, ok: true }, { shot: 2, ok: false, problems: ['helm hilang'] }] }); });
  assert.ok(result.checked);
  assert.equal(seen!.images.length, 1 + 2 * 2, 'reference + 2 stills for each of the 2 judged shots');
  assert.equal(seen!.images[1].mimeType, 'image/jpeg');
  assert.match(seen!.prompt, /shot 1 \(hook/);
  assert.match(seen!.prompt, /Jaket ungu/);
  assert.ok(!/shot 3 \(/.test(seen!.prompt), 'a shot the outlet photo replaces is not judged');
  if (result.checked) assert.deepEqual(result.shots.map(s => [s.index, s.ok]), [[0, true], [1, false], [2, true], [5, true]]);
});

test('the summary a connector sends is cleaned, and the owner reads it as one line', () => {
  assert.equal(parseQcSummary(null), undefined);
  assert.equal(parseQcSummary({ failed: [] }), undefined, 'checked is required');
  const summary = parseQcSummary({ checked: true, failed: [{ index: 2, problems: ['jaket jadi biru', 'x'.repeat(200)] }, { index: 40 }, { index: 6 }], retaken: [2, 'a', 99] })!;
  assert.deepEqual(summary.failed.map(f => f.index), [2, 6]);
  assert.equal(summary.failed[0].problems[1].length, 80);
  assert.deepEqual(summary.retaken, [2]);
  assert.match(qcNote(summary), /^Shot 3: jaket jadi biru, x+; Shot 7: tidak sesuai karakter$/);
});

test('a held video is stored for review and only posted after the owner approves it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-held-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64) });
  const draft = '12121212-1212-4212-8212-121212121212';
  seedWorkspaceRow([draft, '34343434-3434-4434-8434-343434343434']);
  const video = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
  assert.ok(enqueueDirectJob('held-1', 'browser:cakedindonesia', 'Caption', 1_000, 30, video, draft, 'browser:cakedindonesia', 'Shot 3: jaket jadi biru'));
  const held = listDirectJobs().find(job => job.id === 'held-1') as Record<string, unknown>;
  assert.equal(held.state, 'review', 'not scheduled: it waits for the owner');
  assert.equal(held.error_code, 'qc_failed');
  assert.equal(held.log_id, 'Shot 3: jaket jadi biru');
  assert.equal(approveHeldPost('99999999-9999-4999-8999-999999999999'), false, 'another draft is not touched');
  assert.ok(approveHeldPost(draft, 5_000));
  const released = listDirectJobs().find(job => job.id === 'held-1') as Record<string, unknown>;
  assert.equal(released.state, 'scheduled');
  assert.equal(released.due, 5_000, 'its time had passed, so it goes now');
  assert.equal(released.error_code ?? null, null, 'the hold reason is cleared');
  assert.equal(approveHeldPost(draft), false, 'approving twice does nothing');
  assert.ok(enqueueDirectJob('plain-1', 'browser:cakedindonesia', 'Caption', 9_000, 30, video, '34343434-3434-4434-8434-343434343434'));
  assert.equal((listDirectJobs().find(job => job.id === 'plain-1') as Record<string, unknown>).state, 'scheduled', 'a video that passed is scheduled as before');
});

test('retake renders only the rejected shots, once, with the reason in the prompt, and reports what Flow charged', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-retake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'r.mp4'); writeFileSync(path, Buffer.from('retaken'));
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const connect = async () => ({
    callTool: async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
      calls.push({ name, args });
      const reply = name === 'flow_status' ? { flow: { signedIn: true, inProject: true, credits_remaining: 500 } }
        : name === 'flow_generate' ? { jobs: [{ id: 'r1' }, { id: 'r2' }] }
        : { finished: true, jobs: [{ id: 'r1', status: 'done', files: [path], credits: 15 }, { id: 'r2', status: 'failed', error: 'x', credits: 0 }] };
      return { isError: false, content: [{ type: 'text', text: JSON.stringify(reply) }] };
    },
    close: async () => {},
  });
  const renderer = createRenderer({ output: dir, connect });
  const job = { id: 'abcdef12-2222-4333-8444-222222222222', duration: 30, resolution: '720p', brief };
  const result = await renderer.retake(job, { id: 'sesi-a', cdpPort: 9333 }, [{ index: 2, problems: ['jaket jadi biru'] }, { index: 7, problems: [] }]);
  const generate = calls.find(call => call.name === 'flow_generate')!.args as { project: string; scenes: { prompt: string }[] };
  assert.equal(generate.project, 'AsKO-abcdef12', 'the same Flow project as the first take');
  assert.equal(generate.scenes.length, 2);
  assert.match(generate.scenes[0].prompt, /RETAKE: the previous take was rejected because: jaket jadi biru\./);
  assert.match(generate.scenes[1].prompt, /did not match the reference/);
  assert.deepEqual(result.clips.map((c: { index: number }) => c.index), [2], 'a shot that failed again is left out');
  assert.equal(result.billing.charged, 15);
});

test('the connector checks a culinary review, retakes the rejected shot, and delivers with the check result', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-qc-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://asko.example';
  const jobId = '56565656-5656-4565-8565-565656565656';
  const qcCalls: number[][] = [];
  let delivered: FormData | undefined;
  const answers = [
    { checked: true, shots: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(index => ({ index, ok: index !== 2 && index !== 7, problems: index === 2 ? ['jaket jadi biru'] : index === 7 ? ['kacamata hilang'] : [] })) },
    { checked: true, shots: [{ index: 2, ok: true, problems: [] }, { index: 7, ok: false, problems: ['kacamata masih hilang'] }] },
  ];
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const path = String(input).slice(origin.length);
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
    if (path === '/api/connector/jobs') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const job = { id: jobId, draftId: '56565656-5656-4565-8565-565656565657', credits: 100, duration: 30, resolution: '720p', brief, leaseToken: 'lease-token-0123456789abcdef' };
      return json(body.action === 'claim' || body.action === 'get_brief' ? job : { ok: true });
    }
    const form = init?.body as FormData;
    if (path === '/api/connector/qc') { qcCalls.push(form.getAll('index').map(Number)); return json(answers[qcCalls.length - 1]); }
    delivered = form;
    return json({ id: 'post-1', held: true });
  }) as unknown as typeof fetch);
  const retakes: unknown[] = [];
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 500 }),
    retake: async (_job: unknown, _profile: unknown, shots: unknown) => {
      retakes.push(shots);
      return { clips: [{ index: 2, bytes: new Uint8Array([42]), duration: 4 }, { index: 7, bytes: new Uint8Array([43]), duration: 6 }],
        billing: { scenes: [{ scene: 3, charged: 12 }, { scene: 8, charged: 18 }], charged: 30 } };
    } });
  worker.configure(origin, 'test-password-that-is-long-enough-1234', async () => ({ plan: 'Review kuliner',
    clips: Array.from({ length: 9 }, (_, index) => ({ bytes: new Uint8Array([index]), duration: 4 })), billing: { charged: 100, estimated: 100, scenes: [] } }));
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'delivered');
  assert.deepEqual(qcCalls, [[0, 1, 2, 3, 4, 5, 6, 7, 8], [2, 7]], 'all shots first, then only the retaken ones');
  assert.deepEqual(retakes, [[{ index: 2, problems: ['jaket jadi biru'] }, { index: 7, problems: ['kacamata hilang'] }]]);
  const sent = await Promise.all(delivered!.getAll('clip').map(async item => new Uint8Array(await (item as Blob).arrayBuffer())[0]));
  assert.deepEqual(sent, [0, 1, 42, 3, 4, 5, 6, 43, 8], 'retaken shots replace their first take, in place');
  assert.deepEqual(JSON.parse(String(delivered!.get('qc'))), { checked: true, failed: [{ index: 7, problems: ['kacamata masih hilang'] }], retaken: [2, 7] });
  const billing = JSON.parse(String(delivered!.get('billing')));
  assert.equal(billing.charged, 130, 'the retake credits are on the same bill');
  assert.equal(billing.retakes, 30);
});

test('an ordinary video is never sent to the visual check', async t => {
  const origin = 'https://asko.example';
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const path = String(input).slice(origin.length);
    paths.push(path);
    const body = path === '/api/connector/jobs' ? JSON.parse(String(init?.body ?? '{}')) : {};
    const job = { id: '78787878-7878-4787-8787-787878787878', draftId: '78787878-7878-4787-8787-787878787879', credits: 10, duration: 8, resolution: '720p', brief: {}, leaseToken: 'lease-token-0123456789abcdef' };
    return new Response(JSON.stringify(body.action === 'claim' || body.action === 'get_brief' ? job : body.action === 'heartbeat' ? { ok: true } : { id: 'post' }));
  }) as unknown as typeof fetch);
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }), retake: async () => { throw new Error('never'); } });
  worker.configure(origin, 'test-password-that-is-long-enough-1234', async () => ({ plan: 'Hook-masalah-solusi', clips: [{ bytes: new Uint8Array([1]), duration: 8 }] }));
  assert.equal((await worker.tick()).outcome, 'delivered');
  assert.ok(!paths.includes('/api/connector/qc'));
});

test('a product video is checked against the product photo: a clip with another colour is rejected, by its own index', async () => {
  const { checkProductClips, productQcPrompt, productQcNote } = await import('../src/lib/food-qc');
  const prompt = productQcPrompt('Gamis Busui', 'purple gamis with black floral print', 2, true);
  assert.match(prompt, /IMAGE 1 is the real photo of the product being sold: Gamis Busui/);
  assert.match(prompt, /WEARS this product/);
  assert.match(prompt, /Do not pass a clip you cannot verify/);
  const dir = mkdtempSync(join(tmpdir(), 'asko-pqc-'));
  const bytes = clip(dir, 'a.mp4');
  let images = 0;
  // Clips 2 and 3 of a video (indexes 2 and 3): Gemini numbers them 1 and 2, the verdicts go back to 2 and 3.
  const result = await checkProductClips({ name: 'Gamis Busui', look: '', worn: true, photo: { mimeType: 'image/jpeg', data: Buffer.from('x') },
    clips: [{ index: 3, bytes }, { index: 2, bytes }] },
    async request => { images = request.images.length; return JSON.stringify({ shots: [{ shot: 1, ok: true }, { shot: 2, ok: false, problems: ['warna maroon, bukan ungu'] }] }); });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(images, 9); // foto produk + 4 still per klip (QC affiliate)
  assert.deepEqual(result, { checked: true, shots: [{ index: 2, ok: true, problems: [] }, { index: 3, ok: false, problems: ['warna maroon, bukan ungu'] }] });
  assert.match(productQcNote({ checked: true, failed: [{ index: 1, problems: ['warna maroon, bukan ungu'] }], retaken: [1] }), /Klip 2: warna maroon/);
});
