// Diagnostic: clicks "New project" on the Flow home page the way openFirstProject does, then reports what the
// page does over the next seconds (address, dialogs, buttons), so project creation can be made reliable.
// Usage: node scripts/trace-new-project.mjs [cdpPort]
const port = Number(process.argv[2] ?? 9334);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter(tab => tab.type === 'page');
const flow = tabs.find(tab => /^https:\/\/flow\.google\.com/.test(tab.url ?? ''));
console.log('tab', flow.id.slice(0, 8), flow.url);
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
const snapshot = () => ev(`JSON.stringify({
  url: location.href,
  dialogs: [...document.querySelectorAll('[role=dialog]')].map(d => (d.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 160)),
  inputs: [...document.querySelectorAll('[role=dialog] input, [role=dialog] textarea')].map(i => ({ label: i.getAttribute('aria-label') ?? i.getAttribute('placeholder') ?? '', type: i.type })),
  buttons: [...document.querySelectorAll('[role=dialog] button, [role=dialog] [role=button]')].map(b => (b.getAttribute('aria-label') ?? b.innerText ?? '').replace(/\\s+/g,' ').trim()).filter(Boolean).slice(0, 12),
})`);
console.log('before:', await snapshot());
const clicked = await ev(`(() => { const e = [...document.querySelectorAll('button,[role=button]')].find(e => /^(add\\s*)?New project$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); if (!e) return 'missing'; e.click(); return 'clicked'; })()`);
console.log('click:', clicked);
for (let i = 0; i < 6; i++) { await sleep(1500); console.log(`t+${(i + 1) * 1.5}s:`, await snapshot()); }
ws.close();