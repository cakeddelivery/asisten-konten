import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GET as connectorWait, POST as connectorFrame } from '../src/app/api/connector/screen/route';
import { GET as dashboardRead, POST as dashboardInput } from '../src/app/api/screen/route';
import { parseInput, pushFrame, queueInput, readFrame, requestView, resetScreens, VIEW_MS, waitForViewer } from '../src/lib/remote-screen';
import { shopIdFrom } from '../src/lib/catalog';
import { applyInput, isControlling, releaseControl } from '../connector/remote-screen.mjs';

const ORIGIN = 'https://asko.example';
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-screen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; resetScreens(); releaseControl(); });
  const password = 'test-password-that-is-long-enough-1234';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: ORIGIN, ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: password });
  resetScreens();
  return { auth: 'Basic ' + Buffer.from('owner:' + password).toString('base64') };
}
const frame = { image: 'AAAA', width: 1280, height: 800, tabs: [{ id: 'T1', title: 'Flow', url: 'https://flow.google.com/' }], tabId: 'T1', busy: null, controlling: false };

test('the connector waits until the screen page is opened, and only while it stays open', async () => {
  resetScreens();
  let now = 1_000;
  const clock = () => now;
  const waiting = waitForViewer('VM-18-187', 5_000, undefined, clock);
  requestView('VM-18-187', now);
  assert.deepEqual(await waiting, { want: true });
  now += VIEW_MS + 1;
  const started = Date.now();
  assert.deepEqual(await waitForViewer('VM-18-187', 50, undefined, clock), { want: false });
  assert.ok(Date.now() - started >= 40, 'nobody watches: it waits');
});

test('clicks and keys reach the connector with the next picture; leaving the page gives the window back', () => {
  resetScreens();
  const now = 10_000;
  requestView('vps', now);
  assert.ok(queueInput('vps', { type: 'click', x: 0.5, y: 0.25 }, now));
  assert.ok(queueInput('vps', { type: 'text', text: 'nama@gmail.com' }, now));
  const answer = pushFrame('vps', frame, now + 500);
  assert.equal(answer.want, true);
  assert.equal(answer.control, true);
  assert.deepEqual(answer.inputs.map(item => item.type), ['click', 'text']);
  assert.deepEqual(pushFrame('vps', frame, now + 1000).inputs, [], 'each input is delivered once');
  const later = pushFrame('vps', frame, now + VIEW_MS + 5_000);
  assert.equal(later.want, false);
  assert.equal(later.control, false, 'page closed without "Selesai": control ends by itself');
});

test('only known commands and safe values are passed on to the window', () => {
  assert.deepEqual(parseInput({ type: 'click', x: 0.1, y: 0.9 }), { type: 'click', x: 0.1, y: 0.9 });
  assert.equal(parseInput({ type: 'click', x: 2, y: 0 }), undefined);
  assert.equal(parseInput({ type: 'open', target: 'https://evil.example' }), undefined, 'no address from the dashboard');
  assert.deepEqual(parseInput({ type: 'open', target: 'add_google' }), { type: 'open', target: 'add_google' });
  assert.equal(parseInput({ type: 'key', key: 'F12' }), undefined);
  assert.equal(parseInput({ type: 'text', text: 'a'.repeat(201) }), undefined);
  assert.equal(parseInput({ type: 'text', text: 'ok\u0007' }), undefined);
  assert.equal(parseInput({ type: 'tab', tabId: '../x' }), undefined);
  assert.equal(parseInput({ type: 'eval', code: 'x' }), undefined);
});

test('the dashboard gets the newest picture through the routes, and its input reaches the connector', async t => {
  const { auth } = env(t);
  // The connector is waiting; the page opens and asks for a picture.
  const wait = connectorWait(new Request(ORIGIN + '/api/connector/screen?machine=vps', { headers: { authorization: auth } }));
  const read = dashboardRead(new Request(ORIGIN + '/api/screen?machine=vps&after=0', { headers: { authorization: auth } }));
  assert.deepEqual(await (await wait).json(), { want: true });
  const pushed = await connectorFrame(new Request(ORIGIN + '/api/connector/screen', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify({ machine: 'vps', ...frame, busy: 'render' }) }));
  assert.equal(pushed.status, 200);
  const seen = await (await read).json();
  assert.equal(seen.frame.seq, 1);
  assert.equal(seen.frame.busy, 'render');
  assert.equal(seen.frame.image, 'AAAA');
  assert.equal(seen.live, true);
  // Input needs the dashboard's own origin.
  const foreign = await dashboardInput(new Request(ORIGIN + '/api/screen', { method: 'POST', headers: { authorization: auth, origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ machine: 'vps', input: { type: 'scan' } }) }));
  assert.equal(foreign.status, 403);
  const sent = await dashboardInput(new Request(ORIGIN + '/api/screen', { method: 'POST', headers: { authorization: auth, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ machine: 'vps', input: { type: 'scan' } }) }));
  assert.equal(sent.status, 200);
  const next = await (await connectorFrame(new Request(ORIGIN + '/api/connector/screen', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify({ machine: 'vps', ...frame }) }))).json();
  assert.deepEqual(next.inputs, [{ type: 'scan' }]);
  // Without credentials nothing is shown.
  assert.equal((await dashboardRead(new Request(ORIGIN + '/api/screen?machine=vps'))).status, 401);
  assert.equal((await connectorWait(new Request(ORIGIN + '/api/connector/screen?machine=vps'))).status, 401);
});

test('a picture read while nothing new arrives waits, then answers without a picture', async () => {
  resetScreens();
  pushFrame('pc', frame);
  const result = await readFrame('pc', 1, 30);
  assert.equal(result.frame, undefined);
  assert.equal(result.live, true);
});

test('a click lands where it was clicked in the picture, text is inserted as typed', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const cdp = { call: async (method: string, params: Record<string, unknown> = {}) => { calls.push({ method, params }); return {}; } };
  await applyInput(cdp, { type: 'click', x: 0.5, y: 0.25 }, { width: 1280, height: 800 });
  assert.deepEqual(calls.filter(c => c.method === 'Input.dispatchMouseEvent').map(c => [c.params.type, c.params.x, c.params.y]),
    [['mouseMoved', 640, 200], ['mousePressed', 640, 200], ['mouseReleased', 640, 200]]);
  calls.length = 0;
  await applyInput(cdp, { type: 'text', text: 'Rahasia#1' }, { width: 1280, height: 800 });
  assert.deepEqual(calls, [{ method: 'Input.insertText', params: { text: 'Rahasia#1' } }]);
  calls.length = 0;
  await applyInput(cdp, { type: 'key', key: 'Enter' }, { width: 1280, height: 800 });
  assert.deepEqual(calls.map(c => (c.params as { type?: string }).type), ['keyDown', 'keyUp']);
  assert.equal(isControlling(), false, 'applying input alone does not hold the window; the screen loop does');
});

test('the TikTok Shop product ID is taken from a pasted link', () => {
  assert.equal(shopIdFrom('1729384756123456789'), '1729384756123456789');
  assert.equal(shopIdFrom('https://shop.tiktok.com/view/product/1729384756123456789?region=ID&locale=id-ID'), '1729384756123456789');
  assert.equal(shopIdFrom('https://www.tiktok.com/view/product/1729384756123456789'), '1729384756123456789');
  assert.equal(shopIdFrom('https://seller-id.tokopedia.com/product/edit?product_id=1729384756123456789'), '1729384756123456789');
  assert.equal(shopIdFrom('https://vt.tokopedia.com/t/ZSabc123/'), '', 'a short link holds no ID');
  assert.equal(shopIdFrom('https://www.tokopedia.com/toko/mukena-safwah-rayon'), '');
  assert.equal(shopIdFrom(''), '');
});
