import assert from 'node:assert/strict';
import test from 'node:test';
import { closeGateTabs, signInPending } from '../connector/flow-accounts.mjs';

function chrome(t: { mock: { method: (target: typeof globalThis, name: 'fetch', implementation: typeof fetch) => unknown } }, urls: string[]) {
  const closed: string[] = [];
  t.mock.method(globalThis, 'fetch', (async (input: string) => {
    const url = String(input);
    if (url.endsWith('/json')) return Response.json(urls.map((u, i) => ({ id: 'tab' + i, type: 'page', url: u })));
    const id = /\/json\/close\/(\w+)/.exec(url)?.[1];
    if (id) { closed.push(id); return new Response('Target is closing'); }
    throw new TypeError('unexpected ' + url);
  }) as unknown as typeof fetch);
  return closed;
}

test('a signed-out window keeps its only tab, so Chrome does not quit', async t => {
  const closed = chrome(t, ['https://flow.google.com/about?hl=en']);
  assert.equal(await closeGateTabs(9400), 0);
  assert.deepEqual(closed, []);
  assert.equal(await signInPending(9400), true, 'and it is reported as waiting for a sign-in');
});

test('a stray gate tab next to a working Flow tab is still closed', async t => {
  const closed = chrome(t, ['https://flow.google.com/about', 'https://flow.google.com/project/abc']);
  assert.equal(await closeGateTabs(9400), 1);
  assert.deepEqual(closed, ['tab0']);
});

test('someone signing in on Google\'s pages is left alone', async t => {
  chrome(t, ['https://accounts.google.com/v3/signin/identifier?continue=flow']);
  assert.equal(await signInPending(9400), true);
});
