import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRenderer } from '../connector/flow-renderer.mjs';
import { createWorker } from '../connector/connector-worker.mjs';
import { seedWorkspaceRow } from './seed-workspace';

// A real (1x1) PNG, so the server's image check accepts it.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('Flow draws a character picture for 0 credits, as one 3:4 image', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-char-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'image-01.png');
  writeFileSync(file, png);
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const replies: Record<string, unknown> = {
    flow_status: { flow: { signedIn: true, inProject: true, credits_remaining: 5 } },
    flow_generate: { jobs: [{ id: 'img-1' }] },
    flow_wait: { finished: true, jobs: [{ id: 'img-1', status: 'done', files: [file], credits: 0 }] },
  };
  const connect = async () => ({
    callTool: async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => { calls.push({ name, args }); return { isError: false, content: [{ type: 'text', text: JSON.stringify(replies[name]) }] }; },
    close: async () => {},
  });
  const renderer = createRenderer({ output: dir, connect });
  const made = await renderer.renderImage('Photorealistic portrait photograph of an Indonesian woman, beige hijab', { id: 'sesi-a', cdpPort: 9400 });
  assert.deepEqual(Buffer.from(made.bytes), png);
  const scene = (calls[1].args.scenes as Record<string, unknown>[])[0];
  assert.deepEqual([scene.type, scene.aspect_ratio, scene.max_credits, scene.variants], ['image', '3:4', 0, 1], 'an image, portrait ratio, never allowed to cost credits');

  replies.flow_status = { flow: { signedIn: true, inProject: false } };
  await assert.rejects(renderer.renderImage('Photorealistic portrait photograph of a man', { id: 'sesi-a', cdpPort: 9400 }), /flow_not_ready/);
});

test('a character asked for on the Karakter page is drawn by the connector and saved to the profile', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-charjob-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const origin = 'https://asiko.example';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '8'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'character-password-that-is-long-enough-1' });
  const auth = 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64');
  const headers = { authorization: auth, origin, 'content-type': 'application/json' };
  const { GET, POST } = await import('../src/app/api/characters/route');
  const { POST: jobs } = await import('../src/app/api/connector/jobs/route');

  const asked = await POST(new Request(origin + '/api/characters', { method: 'POST', headers, body: JSON.stringify({ mode: 'flow', name: 'Sari', gender: 'female', prompt: 'perempuan 28 tahun, jilbab krem, blus putih, senyum ramah' }) }));
  assert.equal(asked.status, 200);
  assert.equal((await asked.json()).flowJobs[0].state, 'queued');

  // The connector, idle on videos, draws it (with fetch going straight to the route handlers).
  t.mock.method(globalThis, 'fetch', (async (input: string, init?: RequestInit) => jobs(new Request(String(input), { method: init?.method, headers: new Headers(init?.headers), body: init?.body }))) as unknown as typeof fetch);
  let drawn = '';
  const worker = createWorker({ pickProfile: () => undefined, drawCharacter: async (prompt: string) => { drawn = prompt; return { bytes: png }; } });
  worker.configure(origin, process.env.ASKO_PRIVATE_PASSWORD);
  assert.equal((await worker.tick()).outcome, 'character');
  assert.match(drawn, /Indonesian woman/, 'the server writes the portrait prompt');
  assert.equal((await worker.tick()).outcome, 'idle', 'one picture per request');

  const listing = await (await GET(new Request(origin + '/api/characters', { headers: { authorization: auth } }))).json();
  assert.equal(listing.characters.length, 1);
  assert.deepEqual([listing.characters[0].name, listing.characters[0].source, listing.characters[0].active], ['Sari', 'flow', true]);
  assert.equal(listing.flowJobs[0].state, 'done');
});

test('a character waiting behind a video that cannot be paid for yet is still drawn', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-charwait-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const origin = 'https://asiko.example';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '9'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'character-password-that-is-long-enough-2' });
  const headers = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'), origin, 'content-type': 'application/json' };
  const { POST } = await import('../src/app/api/characters/route');
  const { POST: jobs } = await import('../src/app/api/connector/jobs/route');
  const { createConnectorJob, getConnectorJob } = await import('../src/lib/connector-jobs');
  seedWorkspaceRow(['45454545-4545-4454-8454-454545454545']);
  assert.equal((await POST(new Request(origin + '/api/characters', { method: 'POST', headers, body: JSON.stringify({ mode: 'flow', name: 'Asika', gender: 'female', prompt: 'perempuan 28 tahun tanpa jilbab, kemeja denim' }) }))).status, 200);
  const video = createConnectorJob('45454545-4545-4454-8454-454545454545', 20, '720p', []).id;
  t.mock.method(globalThis, 'fetch', (async (input: string, init?: RequestInit) => jobs(new Request(String(input), { method: init?.method, headers: new Headers(init?.headers), body: init?.body }))) as unknown as typeof fetch);
  // No Flow account can pay for the video (60 credits), but the picture costs nothing.
  const worker = createWorker({ pickProfile: () => undefined, drawCharacter: async () => ({ bytes: png }) });
  worker.configure(origin, process.env.ASKO_PRIVATE_PASSWORD);
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'character');
  assert.equal(getConnectorJob(video)?.error, 'no_profile', 'the video waits, nothing spent');
});
