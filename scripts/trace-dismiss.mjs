// Diagnostic: finds the "Get started" dialog button the way openFirstProject does and reports why a click on it
// may not land (selector match, visibility, what covers it).
// Usage: node scripts/trace-dismiss.mjs [cdpPort]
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
console.log('url:', flow.url);
console.log(await ev(`(() => {
  const norm = e => (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim();
  const dialogs = [...document.querySelectorAll('[role=dialog]')];
  return JSON.stringify(dialogs.map(d => ({
    text: (d.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 90),
    buttons: [...d.querySelectorAll('button,[role=button]')].map(b => {
      const r = b.getBoundingClientRect();
      const top = r.width ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      return { label: norm(b), tag: b.tagName, w: Math.round(r.width), h: Math.round(r.height),
        covered: top ? !(b === top || b.contains(top)) : 'offscreen',
        topTag: top ? top.tagName + '.' + String(top.className).slice(0, 40) : null };
    }),
  })), null, 1);
})()`));
ws.close();