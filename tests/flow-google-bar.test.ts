import assert from 'node:assert/strict';
import test from 'node:test';
import { READ_PANEL } from '../connector/flow-accounts.mjs';

// Runs the page script against a tiny stand-in for the Flow page: only what the script touches.
async function readPage(labels: string[], text: string) {
  const elements = labels.map(label => ({ getAttribute: (n: string) => (n === 'aria-label' ? label : null), innerText: '', click() { throw new Error('must not click'); } }));
  const document = { querySelectorAll: () => elements, body: { innerText: text } };
  const location = { href: 'https://flow.google.com/u/0/?hl=en' };
  const run = new Function('document', 'location', 'return ' + READ_PANEL) as (d: unknown, l: unknown) => Promise<string>;
  return JSON.parse(await run(document, location));
}

test('the newer Flow page is read from Google\'s avatar, without clicking it', async () => {
  // Labels as seen on the VPS on 2026-12-04, alert badge included.
  const state = await readPage(['More options', 'Google apps', 'Google Account: Asko  \n(asko.nolempat@gmail.com), Important account alert'], 'Google Flow help more_vert add New project');
  assert.equal(state.state, 'READY');
  assert.equal(state.account, 'asko.nolempat@gmail.com');
  assert.equal(state.credits, null, 'no balance on the home page: left unknown, the pilot checks it before rendering');
});

test('a balance shown on the page (inside a project) is picked up', async () => {
  const state = await readPage(['Akun Google: Asko (asko@example.com)'], 'Project 1 · 1,250 credits · Credits refresh daily at 11:21 AM');
  assert.equal(state.credits, 1250);
  assert.equal(state.refresh, '11:21 AM');
  assert.equal(state.refreshKind, 'daily');
});

test('a page with neither the old panel button nor Google\'s avatar is still NO_ACCOUNT_BUTTON', async () => {
  const state = await readPage(['More options'], 'Google Flow');
  assert.equal(state.state, 'NO_ACCOUNT_BUTTON');
});
