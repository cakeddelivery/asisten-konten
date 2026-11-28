// Diagnostic: what does the Flow tab really show? Used when every render fails with flow_not_ready although the
// account switch succeeded: the tab may be on an age/consent gate instead of Flow itself.
// Usage: node scripts/probe-age-gate.mjs [cdpPort]
const port = Number(process.argv[2] ?? 9333);
const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter(tab => tab.type === 'page');
for (const tab of tabs.filter(tab => /flow\.google\.com|accounts\.google\.com/.test(tab.url ?? ''))) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(resolve => { ws.onopen = resolve; });
  const reply = new Promise(resolve => ws.addEventListener('message', event => resolve(JSON.parse(event.data))));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, expression:
    `JSON.stringify({ url: location.href, title: document.title, hidden: document.hidden,` +
    ` buttons: [...document.querySelectorAll('button,[role=button]')].map(e => (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim()).filter(Boolean).slice(0, 12),` +
    ` text: (document.body.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 420) })` } }));
  const message = await reply;
  console.log('\n' + (message.result?.result?.value ?? JSON.stringify(message.error ?? message)));
  ws.close();
}