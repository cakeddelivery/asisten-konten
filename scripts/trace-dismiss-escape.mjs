// Diagnostic: can the "Get started" dialog be closed at all? Tries Escape, then clicking the backdrop, and reports
// whether the pilot's own locator still sees the asset list underneath.
// Usage: node scripts/trace-dismiss-escape.mjs [cdpPort]
const port = Number(process.argv[2] ?? 9333);
const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter(tab => tab.type === 'page');
const flow = tabs.find(tab => /^https:\/\/flow\.google\.com/.test(tab.url ?? ''));
const ws = new WebSocket(flow.webSocketDebuggerUrl);
await new Promise(resolve => { ws.onopen = resolve; });
let nextId = 1;
const send = (method, params = {}) => new Promise((ok, fail) => {
  const id = nextId++;
  const timer = setTimeout(() => fail(Error('cdp_timeout')), 20000);
  ws.addEventListener('message', function onMessage(event) {
    const message = JSON.parse(event.data);
    if (message.id !== id) return;
    clearTimeout(timer); ws.removeEventListener('message', onMessage);
    message.error ? fail(Error(message.error.message)) : ok(message.result);
  });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const COUNT = `[...document.querySelectorAll('[role=dialog]')].filter(d => /Get started/i.test(d.innerText ?? '')).length`;
const VIEW = `JSON.stringify({ w: innerWidth, h: innerHeight, vw: visualViewport ? visualViewport.height : null, hidden: document.hidden, min: !!document.fullscreenElement })`;
console.log('viewport:', await ev(VIEW), '| dialog count:', await ev(COUNT));
console.log('listbox "Asset list" present:', await ev(`!![...document.querySelectorAll('[role=listbox]')].find(e => (e.getAttribute('aria-label') ?? '') === 'Asset list')`));
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(1000);
console.log('after Escape, dialog count:', await ev(COUNT));
if (await ev(COUNT)) {
  // The backdrop of a Material dialog closes it on a real click: click well outside the dialog card.
  const box = await ev(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].find(d => /Get started/i.test(d.innerText ?? '')); if (!d) return null; const r = d.getBoundingClientRect(); return JSON.stringify({ l: r.left, t: r.top }); })()`);
  console.log('dialog card box:', box);
  if (box) {
    const { l, t } = JSON.parse(box);
    const x = Math.max(5, l - 40), y = Math.max(5, t - 40);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
    await sleep(1000);
    console.log('after backdrop click, dialog count:', await ev(COUNT));
  }
}
ws.close();