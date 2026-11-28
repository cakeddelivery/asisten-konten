// Diagnostic: steps through openFirstProject's own expressions on the live Flow tab and prints each result.
// Usage: node scripts/trace-open-project.mjs [cdpPort]
const port = Number(process.argv[2] ?? 9333);
const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter(tab => tab.type === 'page');
const flow = tabs.find(tab => /^https:\/\/flow\.google\.com/.test(tab.url ?? ''));
console.log('tab', flow?.id?.slice(0, 8), flow?.url);
const ws = new WebSocket(flow.webSocketDebuggerUrl);
await new Promise(resolve => { ws.onopen = resolve; });
let nextId = 1;
const ev = expression => new Promise((ok, fail) => {
  const id = nextId++;
  const timer = setTimeout(() => fail(Error('cdp_timeout')), 20000);
  ws.addEventListener('message', function onMessage(event) {
    const message = JSON.parse(event.data);
    if (message.id !== id) return;
    clearTimeout(timer); ws.removeEventListener('message', onMessage);
    ok(message.result);
  });
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
});
// Exactly the selectors openFirstProject uses (one backslash per regex, as in the connector source).
const FIRST_PROJECT = `[...document.querySelectorAll('a[href*="/project/"]')][0]?.getAttribute('href') ?? ''`;
const NEW_PROJECT = `(() => { const e = [...document.querySelectorAll('button,[role=button]')].find(e => /^(add\\s*)?New project$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); return e ? 'found' : 'missing'; })()`;
for (const [name, expression] of [['FIRST_PROJECT', FIRST_PROJECT], ['project link count', `document.querySelectorAll('a[href*="/project/"]').length`],
  ['NEW_PROJECT', NEW_PROJECT], ['readyState', 'document.readyState']]) {
  const result = await ev(expression).catch(error => ({ exceptionDetails: { text: error.message } }));
  console.log(name.padEnd(20), '=>', JSON.stringify(result.exceptionDetails ? result.exceptionDetails.text : result.result?.value));
}
ws.close();