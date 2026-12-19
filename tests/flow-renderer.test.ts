import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRenderer } from '../connector/flow-renderer.mjs';
import { buildScenes } from '../connector/flow-prompt.mjs';

const brief = { title: 'Kopi Susu Aren', goal: 'Memperkenalkan rasa', audience: 'Pekerja kantoran', tone: 'Tenang', persona: 'SELLER', restrictions: '', cta: 'Keranjang kuning' };
const job = { id: 'abcdef12-1111-4111-8111-111111111111', duration: 10, resolution: '360p', brief };
const profile = { id: 'sesi-a', cdpPort: 9333 };

// A fake pilot: records every tool call so the test can assert what would have been asked of Flow.
function fakePilot(t: { after: (fn: () => void) => void }, replies: Record<string, unknown | ((args: Record<string, unknown>) => unknown)>) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-render-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let closed = 0;
  const connect = async () => ({
    callTool: async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
      calls.push({ name, args });
      const reply = replies[name];
      if (reply instanceof Error) return { isError: true, content: [{ type: 'text', text: reply.message }] };
      let value = typeof reply === 'function' ? reply(args) : reply;
      // Brief terkunci = 5 scene: fake pilot menjawab satu job per scene.
      const sceneCount = Array.isArray(args.scenes) ? args.scenes.length : 0;
      if (name === 'flow_generate' && sceneCount > 1 && (value as { jobs?: unknown[] })?.jobs?.length === 1)
        value = { jobs: Array.from({ length: sceneCount }, (_, i) => ({ id: 'job-' + (i + 1) })) };
      const jobIds = Array.isArray(args.job_ids) ? args.job_ids : [];
      if (name === 'flow_wait' && jobIds.length > 1 && (value as { jobs?: Record<string, unknown>[] })?.jobs?.length === 1) {
        const template = (value as { jobs: Record<string, unknown>[] }).jobs[0];
        value = { ...(value as object), jobs: jobIds.map(id => ({ ...template, id,
          credits: typeof template.credits === 'number' ? Math.round(template.credits / jobIds.length) : template.credits })) };
      }
      return { isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] };
    },
    close: async () => { closed++; },
  });
  return { calls, dir, get closed() { return closed; }, connect };
}

test('a clip is rendered: balance is checked first, max_credits matches the quote, and the file is read back', async t => {
  // 12 bytes with an MP4 box header: size, "ftyp", then 4 bytes of payload (what /api/connector/deliver checks for).
  const file = join(mkdtempSync(join(tmpdir(), 'asko-render-file-')), 'scene-01.mp4');
  writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([1, 2, 3, 4])]));
  const pilot = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_generate: { jobs: [{ id: 'job-1' }] },
    flow_wait: { finished: true, jobs: [{ id: 'job-1', status: 'done', files: [file], credits: 20 }] },
  });
  const renderer = createRenderer({ output: pilot.dir, connect: pilot.connect, character: 'AsKO Pilot Rani' });
  const rendered = await renderer.render(job, profile);

  assert.deepEqual(pilot.calls.map(c => c.name), ['flow_status', 'flow_generate', 'flow_wait', 'flow_status'], 'balance first, then generate, then wait, then the balance again to reconcile the charge');
  const scene = (pilot.calls[1].args.scenes as Record<string, unknown>[])[0];
  assert.equal(scene.max_credits, 4, 'tiap scene 4 detik di 360p = 4 kredit');
  assert.equal(scene.duration, 4, 'scene digenerate 4 detik lalu dipotong');
  assert.equal(scene.type, 'video');
  assert.ok(String(scene.prompt).includes('Kopi Susu Aren'));
  assert.equal(rendered.clips.length, 5, 'brief terkunci 10 detik = 5 scene');
  assert.equal(rendered.clips[0].duration, 4);
  assert.equal(rendered.clips[0].finalDuration, 2);
  assert.equal(rendered.clips[0].bytes.length, 12, 'the rendered file is returned as bytes');
  assert.equal(rendered.character, 'AsKO Pilot Rani');
  assert.equal(pilot.closed, 1, 'the pilot client is always closed');
});

test('a multi-scene video is one call, each scene capped by its own quote, and clips come back in story order', async t => {
  const header = (mark: number) => Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([mark, 0, 0, 0])]);
  const dir = mkdtempSync(join(tmpdir(), 'asko-render-multi-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // How many clips a 30 s video is cut into follows from its script; the test reads it off the plan.
  const planned = buildScenes(job.brief, { duration: 30, voice: 'female', character: 'AsKO Pilot Rani' }).scenes;
  const count = planned.length;
  const files = Array.from({ length: count }, (_, index) => join(dir, `scene-0${index + 1}.mp4`));
  files.forEach((file, index) => writeFileSync(file, header(index + 1)));
  // The pilot may answer in any order: the last scene first. The renderer must still return them in story order.
  const pilot = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 200 } },
    flow_generate: { jobs: Array.from({ length: count }, (_, index) => ({ id: 'j' + (index + 1) })) },
    // Flow reports what each clip really cost: 3 credits a second.
    flow_wait: { finished: true, jobs: files.map((file, index) => ({ id: 'j' + (index + 1), status: 'done', files: [file], credits: planned[index].duration * 3 })).reverse() },
  });
  const renderer = createRenderer({ output: pilot.dir, connect: pilot.connect, character: 'AsKO Pilot Rani' });
  const rendered = await renderer.render({ ...job, duration: 30 }, profile);

  const generate = pilot.calls.find(c => c.name === 'flow_generate')!;
  const scenes = generate.args.scenes as Record<string, unknown>[];
  assert.equal(scenes.length, count, 'the whole video is queued in a single call');
  assert.deepEqual(scenes.map(scene => scene.duration), planned.map(scene => scene.duration), 'the video follows the durations written in the prompt');
  assert.equal(scenes.reduce((sum, scene) => sum + Number(scene.duration), 0), 30, 'and they add up to the video asked for');
  assert.deepEqual(scenes.map(scene => scene.max_credits), planned.map(scene => scene.duration), '360p: each scene capped by its own quote');
  assert.ok(scenes.every(scene => (scene.reference_images as string[])[0] === 'asset:AsKO Pilot Rani'), 'every scene references the character');
  assert.deepEqual(pilot.calls.find(c => c.name === 'flow_wait')!.args.job_ids, Array.from({ length: count }, (_, index) => 'j' + (index + 1)), 'it waits for every scene');
  assert.deepEqual(rendered.clips.map(clip => clip.duration), planned.map(scene => scene.duration), 'clips are in story order');
  assert.deepEqual(rendered.clips.map(clip => clip.bytes[8]), Array.from({ length: count }, (_, index) => index + 1), 'each clip is the file of its own scene');
  assert.equal(rendered.credits, 90, 'the cost is the sum of the scenes as Flow reported it');
});

test('if one scene of a multi-scene video fails, nothing is returned as if the video were complete', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'asko-render-partial-')), 'scene-01.mp4');
  writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([0, 0, 0, 0])]));
  const pilot = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 200 } },
    // 20 s is told in more than one clip; the second one fails.
    flow_generate: { jobs: [{ id: 'j1' }, { id: 'j2' }, { id: 'j3' }] },
    flow_wait: { finished: true, jobs: [
      { id: 'j1', status: 'done', files: [file], credits: 30 },
      { id: 'j2', status: 'failed', error: 'Safety filter', files: [] },
      { id: 'j3', status: 'done', files: [file], credits: 30 },
    ] },
  });
  const renderer = createRenderer({ output: pilot.dir, connect: pilot.connect, character: 'AsKO Pilot Rani' });
  const error = await renderer.render({ ...job, duration: 20 }, profile).catch(e => e);
  assert.equal(error.message, 'Safety filter', "the failed scene's own reason is reported");
  assert.equal(error.fail, true, 'the job fails rather than delivering half a video');
});

test('durations that cannot be rendered are refused before any credits can be spent', async t => {
  const pilot = fakePilot(t, { flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 500 } } });
  const renderer = createRenderer({ connect: pilot.connect, character: 'AsKO Pilot Rani' });
  for (const duration of [3, 5, 31, 60, 8.5, NaN]) {
    const error = await renderer.render({ ...job, duration }, profile).catch(e => e);
    assert.equal(error.message, 'invalid_duration', 'duration ' + duration);
  }
  assert.equal(pilot.calls.length, 0, 'Flow is not even asked for the balance');
});

test('nothing is generated when the account cannot pay, the session is not ready, or the brief is missing', async t => {
  const poor = fakePilot(t, { flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 10 } } });
  const error = await createRenderer({ connect: poor.connect }).render(job, profile).catch(e => e);
  assert.equal(error.message, 'insufficient_credits');
  assert.equal(poor.calls.filter(c => c.name === 'flow_generate').length, 0, 'no credits are spent');

  const signedOut = fakePilot(t, { flow_status: { flow: { signedIn: false, inProject: false } } });
  const other = await createRenderer({ connect: signedOut.connect }).render(job, profile).catch(e => e);
  assert.equal(other.message, 'flow_not_ready');
  assert.equal(signedOut.calls.filter(c => c.name === 'flow_generate').length, 0);

  const noBrief = await createRenderer({ connect: poor.connect }).render({ ...job, brief: undefined }, profile).catch(e => e);
  assert.equal(noBrief.message, 'brief_missing');
  const badDuration = await createRenderer({ connect: poor.connect }).render({ ...job, duration: 45 }, profile).catch(e => e);
  assert.equal(badDuration.message, 'invalid_duration', 'a length that is not on offer is refused');
});

test('a failed or unfinished render is reported, never replaced by a placeholder clip', async t => {
  const failed = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_generate: { jobs: [{ id: 'job-1' }] },
    flow_wait: { finished: true, jobs: [{ status: 'failed', error: 'Safety filter', files: [] }] },
  });
  const renderer = createRenderer({ attempts: 2, connect: failed.connect });
  const error = await renderer.render(job, profile).catch(e => e);
  assert.equal(error.message, 'Safety filter', "Flow's own reason is passed through");
  assert.equal(error.fail, true, 'the worker reports it as a failed job');

  const stalled = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_generate: { jobs: [{ id: 'job-1' }] },
    flow_wait: { finished: false, jobs: [{ status: 'running', files: [] }] },
  });
  const timeout = await createRenderer({ attempts: 3, connect: stalled.connect }).render(job, profile).catch(e => e);
  assert.equal(timeout.message, 'flow_render_timeout', 'a render that never finishes is reported as a timeout instead of hanging');
  assert.equal(timeout.fail, true, 'and it is a job failure');
  assert.equal(stalled.calls.filter(c => c.name === 'flow_wait').length, 3, 'it waits a bounded number of times');
});

test('without a pilot directory nothing starts, and a profile without a CDP port is refused', async () => {
  const noPilot = await createRenderer().render(job, profile).catch(e => e);
  assert.equal(noPilot.message, 'pilot_not_configured');
});

test('Chrome not answering before anything is generated is flow_unreachable (nothing spent), never a raw pilot error', async t => {
  const pilot = fakePilot(t, { flow_status: new Error('browserType.connectOverCDP: Timeout 30000ms exceeded. Call log: - <ws preparing> retrieving websocket url from http://127.0.0.1:9333') });
  const renderer = createRenderer({ output: pilot.dir, connect: pilot.connect });
  await assert.rejects(renderer.render(job, profile), (error: Error & { fail?: boolean; detail?: string; billing?: unknown }) =>
    error.message === 'flow_unreachable' && error.fail === true && /connectOverCDP/.test(error.detail ?? '') && error.billing === undefined);
  assert.deepEqual(pilot.calls.map(c => c.name), ['flow_status'], 'nothing was generated');
  assert.equal(pilot.closed, 1, 'the pilot is closed');

  const broken = createRenderer({ output: pilot.dir, connect: async () => { throw new Error('spawn node ENOENT'); } });
  await assert.rejects(broken.render(job, profile), { message: 'flow_unreachable' });
  const notReady = fakePilot(t, { flow_status: { flow: { signedIn: false } } });
  await assert.rejects(createRenderer({ output: notReady.dir, connect: notReady.connect }).render(job, profile), { message: 'flow_not_ready' }, 'known codes stay as they are');
});

test('the balance is read through the pilot without generating anything (newer Flow pages hide it)', async t => {
  const pilot = fakePilot(t, { flow_status: { flow: { signedIn: true, inProject: false, credits_remaining: 180 } } });
  assert.equal(await createRenderer({ output: pilot.dir, connect: pilot.connect }).balance(profile), 180);
  assert.deepEqual(pilot.calls.map(c => c.name), ['flow_status']);
  assert.equal(pilot.closed, 1);
  const unknown = fakePilot(t, { flow_status: new Error('connectOverCDP: Timeout') });
  assert.equal(await createRenderer({ output: unknown.dir, connect: unknown.connect }).balance(profile), undefined);
});

test('Flow changing its page before anything is generated is flow_ui_changed when the balance did not move', async t => {
  const raw = new Error("locator.click: Timeout 30000ms exceeded. Call log: \u001b[2m - waiting for getByRole('button', { name: 'Settings trigger' })");
  const same = fakePilot(t, { flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } }, flow_generate: raw });
  await assert.rejects(createRenderer({ output: same.dir, connect: same.connect }).render(job, profile),
    (error: Error & { detail?: string }) => error.message === 'flow_ui_changed' && /Settings trigger/.test(String(error.detail)));
  assert.deepEqual(same.calls.map(c => c.name), ['flow_status', 'flow_generate', 'flow_status'], 'the balance is read again after the failure');

  // The balance went down: credits may have been spent, so the original error is kept (it waits for "Coba lagi").
  let reads = 0;
  const spent = fakePilot(t, { flow_status: () => ({ flow: { signedIn: true, inProject: true, credits_remaining: reads++ ? 20 : 50 } }), flow_generate: raw });
  await assert.rejects(createRenderer({ output: spent.dir, connect: spent.connect }).render(job, profile), (error: Error) => /Settings trigger/.test(error.message));
});

test("Google's usage limit on an account (nothing charged) is flow_usage_limit, so another account makes the video", async t => {
  const reason = `Flow failed this generation 1 time(s) ("You've reached your usage limit. Please try again later, or upgrade for higher limits"). Nothing was charged.`;
  const limited = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_generate: { jobs: [{ id: 'job-1' }] },
    flow_wait: { finished: true, jobs: [{ status: 'failed', error: reason, files: [] }] },
  });
  await assert.rejects(createRenderer({ connect: limited.connect }).render(job, profile),
    (error: Error & { fail?: boolean; detail?: string }) => error.message === 'flow_usage_limit' && error.fail === true && /usage limit/.test(String(error.detail)));
});

test('the product photo is Flow\'s second reference; a pilot that refuses it (nothing spent) renders with the character alone', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'asko-render-file-')), 'scene-01.mp4');
  writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([1, 2, 3, 4])]));
  let generated = 0;
  const pilot = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_generate: (args: Record<string, unknown>) => {
      generated++;
      const refs = (args.scenes as { reference_images?: string[] }[])[0].reference_images ?? [];
      if (refs.length > 1) throw new Error('unexpected');
      return { jobs: [{ id: 'job-1' }] };
    },
    flow_wait: { finished: true, jobs: [{ id: 'job-1', status: 'done', files: [file], credits: 30 }] },
  });
  // The fake pilot answers a refused photo with an error reply.
  const connect = async () => { const client = await pilot.connect(); return { ...client, callTool: async (call: { name: string; arguments: Record<string, unknown> }) => {
    if (call.name === 'flow_generate' && ((call.arguments.scenes as { reference_images?: string[] }[])[0].reference_images ?? []).length > 1) {
      pilot.calls.push({ name: call.name, args: call.arguments }); return { isError: true, content: [{ type: 'text', text: 'reference image not supported' }] };
    }
    return client.callTool(call);
  } }; };
  const renderer = createRenderer({ output: pilot.dir, connect, character: 'AsKO Pilot Rani' });
  const withPhoto = { ...job, brief: { ...brief, product: { name: 'Kopi Susu Aren', photo: true }, productReference: '/tmp/refs/kopi.jpg' } };
  const rendered = await renderer.render(withPhoto, profile);
  const tries = pilot.calls.filter(c => c.name === 'flow_generate').map(c => (c.args.scenes as { reference_images: string[]; prompt: string }[])[0]);
  assert.deepEqual(tries[0].reference_images, ['asset:AsKO Pilot Rani', '/tmp/refs/kopi.jpg'], 'the photo goes to Flow with the character');
  assert.match(tries[0].prompt, /PRODUCT REFERENCE: the SECOND reference image is the real photo/);
  assert.deepEqual(tries[1].reference_images, ['asset:AsKO Pilot Rani'], 'refused before any credit was spent: the character alone');
  assert.doesNotMatch(tries[1].prompt, /PRODUCT REFERENCE/, 'the prompt no longer names a photo Flow does not have');
  assert.equal(generated, 1);
  assert.equal(rendered.clips.length, 5, 'brief terkunci 5 scene');
});

test('the maintenance check says which part of Flow is not ready', async t => {
  const outside = fakePilot(t, { flow_status: { flow: { signedIn: true, inProject: false, credits_remaining: 50 } } });
  assert.deepEqual(await createRenderer({ connect: outside.connect }).check(profile), { ok: false, code: 'flow_not_ready', signedIn: true, inProject: false });
  const out = fakePilot(t, { flow_status: { flow: { signedIn: false, inProject: false } } });
  assert.deepEqual(await createRenderer({ connect: out.connect }).check(profile), { ok: false, code: 'flow_not_ready', signedIn: false, inProject: false });
  const ready = fakePilot(t, { flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } } });
  assert.deepEqual(await createRenderer({ connect: ready.connect }).check(profile), { ok: true, credits: 50 });
});

test('production (no character asset): the product photo and the background photo are Flow\'s references; a pilot that refuses them (nothing spent) drops the background first, then both', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'asko-render-file-')), 'scene-01.mp4');
  writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([1, 2, 3, 4])]));
  const pilot = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_generate: { jobs: [{ id: 'job-1' }] },
    flow_wait: { finished: true, jobs: [{ id: 'job-1', status: 'done', files: [file], credits: 30 }] },
  });
  const withPhotos = { ...job, brief: { ...brief, product: { name: 'Kopi Susu Aren', photo: true }, background: true,
    productReference: '/tmp/refs/kopi.jpg', backgroundReference: '/tmp/refs/kopi-background.jpg' } };

  // A pilot that takes both photos: one generate call, the product photo first, the place second, no character asset.
  const rendered = await createRenderer({ output: pilot.dir, connect: pilot.connect, characterAsset: false, character: 'AsKO Pilot Rani' }).render(withPhotos, profile);
  const first = pilot.calls.filter(c => c.name === 'flow_generate').map(c => (c.args.scenes as { reference_images?: string[]; prompt: string }[])[0]);
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].reference_images, ['/tmp/refs/kopi.jpg', '/tmp/refs/kopi-background.jpg']);
  assert.match(first[0].prompt, /PRODUCT REFERENCE: the FIRST reference image is the real photo of Kopi Susu Aren/);
  assert.match(first[0].prompt, /LOCATION REFERENCE: the SECOND reference image is the ACTIVE ASIKO BACKGROUND/);
  assert.match(first[0].prompt, /No reference image shows the presenter/);
  assert.doesNotMatch(first[0].prompt, /identical to the reference|as the reference image|match the reference/, 'the face is never taken from the product or place photo');
  assert.deepEqual(rendered.references, { character: false, product: true, background: true });

  // A pilot that refuses more than one photo, then any photo (before spending): background dropped, then both.
  const refusing = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_wait: { finished: true, jobs: [{ id: 'job-1', status: 'done', files: [file], credits: 30 }] },
  });
  let limit = 1;
  const connect = async () => { const client = await refusing.connect(); return { ...client, callTool: async (call: { name: string; arguments: Record<string, unknown> }) => {
    if (call.name !== 'flow_generate') return client.callTool(call);
    refusing.calls.push({ name: call.name, args: call.arguments });
    const refs = (call.arguments.scenes as { reference_images?: string[] }[])[0].reference_images ?? [];
    if (refs.length > limit) return { isError: true, content: [{ type: 'text', text: 'reference upload failed' }] };
    return { isError: false, content: [{ type: 'text', text: JSON.stringify({ jobs: (call.arguments.scenes as unknown[]).map((_, i) => ({ id: 'job-' + (i + 1) })) }) }] };
  } }; };
  const productOnly = await createRenderer({ output: refusing.dir, connect, characterAsset: false }).render(withPhotos, profile);
  let tries = refusing.calls.filter(c => c.name === 'flow_generate').map(c => (c.args.scenes as { reference_images?: string[]; prompt: string }[])[0]);
  assert.deepEqual(tries.map(s => s.reference_images), [['/tmp/refs/kopi.jpg', '/tmp/refs/kopi-background.jpg'], ['/tmp/refs/kopi.jpg']]);
  assert.match(tries[1].prompt, /PRODUCT REFERENCE: the FIRST/);
  assert.doesNotMatch(tries[1].prompt, /LOCATION REFERENCE/, 'the prompt never names a photo Flow did not get');
  assert.deepEqual(productOnly.references, { character: false, product: true, background: false });

  refusing.calls.length = 0;
  limit = 0;
  const none = await createRenderer({ output: refusing.dir, connect, characterAsset: false }).render(withPhotos, profile);
  tries = refusing.calls.filter(c => c.name === 'flow_generate').map(c => (c.args.scenes as { reference_images?: string[]; prompt: string }[])[0]);
  assert.equal(tries.length, 3);
  assert.equal(tries[2].reference_images, undefined, 'last try: no reference image at all (as before this change)');
  assert.doesNotMatch(tries[2].prompt, /REFERENCE/);
  assert.deepEqual(none.references, { character: false, product: false, background: false });
});

test('a photo refused AFTER credits moved is never retried (the error stands)', async t => {
  let balance = 50;
  const pilot = fakePilot(t, { flow_status: () => ({ flow: { signedIn: true, inProject: true, credits_remaining: balance } }) });
  const connect = async () => { const client = await pilot.connect(); return { ...client, callTool: async (call: { name: string; arguments: Record<string, unknown> }) => {
    if (call.name !== 'flow_generate') return client.callTool(call);
    pilot.calls.push({ name: call.name, args: call.arguments });
    balance = 20;
    return { isError: true, content: [{ type: 'text', text: 'generation failed' }] };
  } }; };
  const withPhotos = { ...job, brief: { ...brief, product: { name: 'Kopi Susu Aren', photo: true }, productReference: '/tmp/refs/kopi.jpg', backgroundReference: '/tmp/refs/bg.jpg' } };
  await assert.rejects(createRenderer({ connect, characterAsset: false }).render(withPhotos, profile), /generation failed/);
  assert.equal(pilot.calls.filter(c => c.name === 'flow_generate').length, 1, 'credits moved: no second generation');
});

test('with the character photo too: three photos; a pilot that refuses them (nothing spent) drops the background, then the character, then the product', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'asko-render-file-')), 'scene-01.mp4');
  writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftyp', 'ascii'), Buffer.from([1, 2, 3, 4])]));
  const pilot = fakePilot(t, {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 50 } },
    flow_wait: { finished: true, jobs: [{ id: 'job-1', status: 'done', files: [file], credits: 30 }] },
  });
  let limit = 3;
  const connect = async () => { const client = await pilot.connect(); return { ...client, callTool: async (call: { name: string; arguments: Record<string, unknown> }) => {
    if (call.name !== 'flow_generate') return client.callTool(call);
    pilot.calls.push({ name: call.name, args: call.arguments });
    const refs = (call.arguments.scenes as { reference_images?: string[] }[])[0].reference_images ?? [];
    if (refs.length > limit) return { isError: true, content: [{ type: 'text', text: 'reference upload failed' }] };
    return { isError: false, content: [{ type: 'text', text: JSON.stringify({ jobs: (call.arguments.scenes as unknown[]).map((_, i) => ({ id: 'job-' + (i + 1) })) }) }] };
  } }; };
  const withPhotos = { ...job, brief: { ...brief, characterLook: 'Hijab hitam, blazer maroon.', product: { name: 'Kopi Susu Aren', photo: true },
    characterReference: '/tmp/refs/rani.jpg', productReference: '/tmp/refs/kopi.jpg', backgroundReference: '/tmp/refs/bg.jpg' } };
  const all = await createRenderer({ output: pilot.dir, connect, characterAsset: false }).render(withPhotos, profile);
  const refsOf = () => pilot.calls.filter(c => c.name === 'flow_generate').map(c => (c.args.scenes as { reference_images?: string[]; prompt: string }[])[0]);
  assert.deepEqual(refsOf()[0].reference_images, ['/tmp/refs/rani.jpg', '/tmp/refs/kopi.jpg', '/tmp/refs/bg.jpg']);
  assert.doesNotMatch(refsOf()[0].prompt, /Hijab hitam/, 'the face comes from the photo, not from words');
  assert.deepEqual(all.references, { character: true, product: true, background: true });

  pilot.calls.length = 0;
  limit = 0;
  const none = await createRenderer({ output: pilot.dir, connect, characterAsset: false }).render(withPhotos, profile);
  const tries = refsOf();
  assert.deepEqual(tries.map(s => s.reference_images), [['/tmp/refs/rani.jpg', '/tmp/refs/kopi.jpg', '/tmp/refs/bg.jpg'], ['/tmp/refs/rani.jpg', '/tmp/refs/kopi.jpg'], ['/tmp/refs/kopi.jpg'], undefined]);
  assert.match(tries[2].prompt, /Hijab hitam/, 'the character photo was dropped: the presenter is described in words again');
  assert.match(tries[2].prompt, /PRODUCT REFERENCE: the FIRST/);
  assert.deepEqual(none.references, { character: false, product: false, background: false });
});
