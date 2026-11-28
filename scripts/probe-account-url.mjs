// Diagnostic: opens an account's Flow address (/u/N/) in the window's Flow tab, waits, and reports who the page
// says is signed in. Used when switchAccount reports account_mismatch.
// Usage: node scripts/probe-account-url.mjs <cdpPort> <authUser>
const port = Number(process.argv[2] ?? 9333);
const authUser = Number(process.argv[3] ?? 2);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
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
const ev = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
const url = 'https://flow.google.com' + (authUser ? `/u/${authUser}` : '') + '/?hl=en';
console.log('navigating to', url);
await send('Page.navigate', { url });
for (const wait of [4000, 4000]) {
  await sleep(wait);
  console.log(await ev(`JSON.stringify({ url: location.href, emails: (document.body.innerText ?? '').match(/[\\w.+-]+@[\\w-]+\\.[\\w.]+/g) ?? [],
    gate: /18 OR OLDER/i.test(document.body.innerText ?? ''), hidden: document.hidden,
    projectLinks: document.querySelectorAll('a[href*="/project/"]').length })`));
}
ws.close();