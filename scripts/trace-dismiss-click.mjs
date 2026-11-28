// Diagnostic: does a programmatic .click() on "Get started" actually close the dialog? Tries .click(), then a real
// mouse event at the button's centre, and reports which one works.
// Usage: node scripts/trace-dismiss-click.mjs [cdpPort]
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
const FIND = `[...document.querySelectorAll('[role=dialog]')].find(d => /Get started/i.test(d.innerText ?? ''))`;
const COUNT = `[...document.querySelectorAll('[role=dialog]')].filter(d => /Get started/i.test(d.innerText ?? '')).length`;
console.log('url:', flow.url, '| dialog count:', await ev(COUNT));
console.log('programmatic .click():', await ev(`(() => { const d = ${FIND}; if (!d) return 'no dialog'; const b = [...d.querySelectorAll('button')].find(b => /Get started/i.test(b.innerText ?? '')); if (!b) return 'no button'; b.click(); return 'clicked'; })()`));
await sleep(1200);
console.log('dialog count after .click():', await ev(COUNT));
if (await ev(COUNT)) {
  const rect = await ev(`(() => { const d = ${FIND}; if (!d) return null; const b = [...d.querySelectorAll('button')].find(b => /Get started/i.test(b.innerText ?? '')); if (!b) return null; const r = b.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`);
  console.log('button centre:', rect);
  if (rect) {
    const { x, y } = JSON.parse(rect);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
    await sleep(1200);
    console.log('dialog count after real mouse click:', await ev(COUNT));
  }
}
ws.close();