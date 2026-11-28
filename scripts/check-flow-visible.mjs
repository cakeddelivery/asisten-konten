// Diagnostic: is each Flow window really visible to the page? A hidden tab ignores clicks and never renders its
// asset list, so every render ends in "waiting for Asset list".
// Usage: node scripts/check-flow-visible.mjs
for (const port of [9333, 9334]) {
  const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter(tab => tab.type === 'page');
  const flow = tabs.find(tab => /^https:\/\/flow\.google\.com/.test(tab.url ?? ''));
  if (!flow) { console.log(port, 'no flow tab'); continue; }
  const ws = new WebSocket(flow.webSocketDebuggerUrl);
  await new Promise(resolve => { ws.onopen = resolve; });
  const reply = new Promise(resolve => ws.addEventListener('message', event => resolve(JSON.parse(event.data))));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, expression:
    `JSON.stringify({ hidden: document.hidden, visibility: document.visibilityState, hasFocus: document.hasFocus(),` +
    ` assetList: !![...document.querySelectorAll('[role=listbox]')].find(e => (e.getAttribute('aria-label') ?? '') === 'Asset list'),` +
    ` dialogs: [...document.querySelectorAll('[role=dialog]')].map(d => (d.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 50)) })` } }));
  const message = await reply;
  console.log(port, message.result?.result?.value ?? JSON.stringify(message.error ?? message));
  ws.close();
}