import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorker } from '../connector/connector-worker.mjs';

// A server that always has another job and accepts every delivery, so only the limit can stop the worker.
function endlessServer(t: { mock: { method: (target: typeof globalThis, name: 'fetch', implementation: typeof fetch) => unknown } }) {
  let next = 0;
  const calls = { claims: 0, deliveries: 0 };
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/connector/deliver')) { calls.deliveries++; return Response.json({ id: 'post-' + calls.deliveries }); }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const job = () => ({ id: '00000000-0000-4000-8000-' + String(next).padStart(12, '0'),
      draftId: '11111111-1111-4111-8111-111111111111', credits: 10, brief: {}, duration: 10,
      resolution: '720p', leaseToken: 'lease-token-0123456789abcdef' });
    if (body.action === 'claim') { calls.claims++; next++; return Response.json(job()); }
    if (body.action === 'get_brief') return Response.json(job());
    return Response.json({ ok: true });
  }) as unknown as typeof fetch);
  return calls;
}
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 5)); };
const render = async () => [{ bytes: new Uint8Array([1, 2, 3]), duration: 10 }];

test('a worker started with a limit stops by itself after that many delivered videos', async t => {
  const calls = endlessServer(t);
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }), pollMs: 1, limit: 1 });
  worker.configure('https://asko.example', 'pw', render);
  assert.equal(worker.start(), true);
  await until(() => !worker.state.running);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(worker.state.running, false, 'the worker stopped');
  assert.equal(calls.deliveries, 1, 'exactly one video was delivered');
  assert.equal(calls.claims, 1, 'and no further job was claimed (no more credits spent)');

  // A later start with its own limit counts from there, not from the start of the process.
  assert.equal(worker.start(undefined, undefined, 2), true);
  await until(() => !worker.state.running);
  assert.equal(calls.deliveries, 3);
  assert.equal(worker.state.handled, 3);
});

test('without a limit the worker keeps going', async t => {
  const calls = endlessServer(t);
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }), pollMs: 1 });
  worker.configure('https://asko.example', 'pw', render);
  worker.start();
  await until(() => calls.deliveries >= 3);
  assert.equal(worker.state.running, true);
  worker.stop();
});
