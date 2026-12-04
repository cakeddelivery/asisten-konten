import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GET as take, POST as answer } from '../src/app/api/connector/gemini/route';
import { generateText, GeminiError } from '../src/lib/gemini-core';
import { relayAvailable, relayFetch, resetRelay } from '../src/lib/gemini-relay';
import { createGeminiRelay, sendToGoogle } from '../connector/gemini-relay.mjs';

const ORIGIN = 'https://asko.example';
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-relay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; resetRelay(); });
  const password = 'test-password-that-is-long-enough-1234';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: ORIGIN, ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: password });
  resetRelay();
  return 'Basic ' + Buffer.from('owner:' + password).toString('base64');
}

test('a Gemini call from the server is carried by the connector to Google and answered', async t => {
  const auth = env(t);
  const google: { url: string; key: string | null; body: string }[] = [];
  // The connector's network: the Asiko server (the routes) and Google.
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    if (input.startsWith(ORIGIN)) {
      const request = new Request(input, { method: init.method ?? 'GET', headers: init.headers, body: init.body, signal: init.signal ?? undefined });
      return request.method === 'POST' ? answer(request) : take(request);
    }
    google.push({ url: input, key: new Headers(init.headers).get('x-goog-api-key'), body: String(init.body) });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'halo dari Indonesia' }] } }] }), { headers: { 'content-type': 'application/json' } });
  };
  assert.equal(relayAvailable(), false, 'no connector yet: Google is called directly');
  const relay = createGeminiRelay({ server: () => ORIGIN, auth: () => auth, fetchImpl: fetchImpl as typeof fetch });
  relay.start();
  t.after(() => relay.stop());
  for (let i = 0; i < 50 && !relayAvailable(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(relayAvailable(), true);
  const result = await generateText('AIza-test-key-1234567890', 'gemini-flash-latest', { prompt: 'Jawab satu kata: halo' }, { fetch: relayFetch as typeof fetch });
  assert.equal(result.text, 'halo dari Indonesia');
  assert.equal(google.length, 1);
  assert.equal(google[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent');
  assert.equal(google[0].key, 'AIza-test-key-1234567890');
  assert.match(google[0].body, /Jawab satu kata/);
});

test("Google's refusal reaches the server as Google's refusal", async t => {
  env(t);
  const relayed = relayFetch('https://generativelanguage.googleapis.com/v1beta/models', { method: 'GET', headers: { 'x-goog-api-key': 'k' } });
  const auth = 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64');
  const taken = await (await take(new Request(ORIGIN + '/api/connector/gemini', { headers: { authorization: auth } }))).json();
  assert.equal(taken.request.path, '/models');
  const google = await sendToGoogle(taken.request, async () => new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota' } }), { status: 429 }));
  await answer(new Request(ORIGIN + '/api/connector/gemini', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify({ id: taken.request.id, ...google }) }));
  const response = await relayed;
  assert.equal(response.status, 429);
});

test('the connector only ever calls Google’s Gemini API, and the routes need the connector key', async t => {
  env(t);
  let called = '';
  const refused = await sendToGoogle({ method: 'GET', path: '/../../evil', headers: {} }, (async (url: string) => { called = url; return new Response('{}'); }) as typeof fetch);
  assert.equal(refused.status, 400);
  assert.equal(called, '');
  await assert.rejects(relayFetch('https://evil.example/v1beta/models'));
  assert.equal((await take(new Request(ORIGIN + '/api/connector/gemini'))).status, 401);
});

test('a call no connector picks up fails as "unavailable" instead of hanging', async t => {
  env(t);
  const started = Date.now();
  await assert.rejects(generateText('k'.repeat(30), 'm-1', { prompt: 'x', }, { fetch: ((input: string, init: RequestInit) => relayFetch(input, { ...init, signal: AbortSignal.timeout(50) })) as typeof fetch }),
    (error: unknown) => error instanceof GeminiError && error.code === 'unavailable');
  assert.ok(Date.now() - started < 5000);
});
