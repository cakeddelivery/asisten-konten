// Switches the Flow account in the existing Chrome window: clicks "Switch account", then picks the account in
// the Google chooser tab that opens, then waits for Flow to come back. Usage: node <this> <port> <email>
const [port = '9333', email] = process.argv.slice(2);
if (!email) throw new Error('usage: <port> <email>');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const listTabs = async () => (await (await fetch('http://127.0.0.1:' + port + '/json')).json()).filter(t => t.type === 'page');
async function evaluate(tab, expression) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(Error('cdp_unreachable')); });
  try {
    return await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(Error('cdp_timeout')), 25000);
      ws.addEventListener('message', function onMessage(e) { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); ws.removeEventListener('message', onMessage); m.error ? fail(Error(m.error.message)) : ok(m.result); } });
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  } finally { ws.close(); }
}
const report = { from: null, steps: [] };
let flow = (await listTabs()).find(t => /^https:\/\/flow\.google\.com/.test(t.url));
if (!flow) throw new Error('no Flow tab in this window');
// 1. Open the account panel and click "Switch account".
const opened = await evaluate(flow, `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const name = e => (e.getAttribute('aria-label') ?? '').trim();
  const btn = [...document.querySelectorAll('[role=button],button,[aria-label]')].find(e => /^Account details$/.test(name(e)));
  if (!btn) return JSON.stringify({ error: 'no_account_button' });
  btn.click();
  let link = null;
  for (let i = 0; i < 12 && !link; i++) { await sleep(300); link = document.querySelector('a.switch-account-link'); }
  if (!link) return JSON.stringify({ error: 'no_switch_link' });
  const panelText = (link.closest('[role=dialog],cdk-overlay-container')?.innerText || '').replace(/\\s+/g, ' ');
  link.click();
  return JSON.stringify({ email: (panelText.match(/[\\w.+-]+@[\\w-]+\\.\\w.]+/) || [])[0] ?? null });
})()`);
report.from = JSON.parse(opened.result.value);
report.steps.push('clicked Switch account');
// 2. The chooser opens as its own Google tab (or navigates the Flow tab to it).
let chooser;
for (let i = 0; i < 20 && !chooser; i++) { await sleep(500); chooser = (await listTabs()).find(t => /accounts\.google\.com/.test(t.url) && /AccountChooser|accountchooser|signin/i.test(t.url)); }
if (!chooser) throw new Error('chooser tab never opened');
// 3. Pick the account by its email.
const picked = await evaluate(chooser, `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const email = ${JSON.stringify(email)};
  let row = null;
  for (let i = 0; i < 20 && !row; i++) {
    row = [...document.querySelectorAll('[role=link],[data-identifier],div,li')].find(e => (e.getAttribute('data-identifier') === email || (e.innerText || '').includes(email)) && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 160);
    if (!row) await sleep(500);
  }
  if (!row) return JSON.stringify({ error: 'account_not_offered', emails: [...new Set((document.body.innerText || '').match(/[\\w.+-]+@[\\w-]+\\.\\w.]+/g) || [])] });
  row.click();
  return JSON.stringify({ clicked: email });
})()`);
report.steps.push(JSON.parse(picked.result.value));
// 4. Wait for the chooser to hand control back to Flow.
for (let i = 0; i < 30; i++) { await sleep(1000); if (!(await listTabs()).some(t => t.id === chooser.id)) break; }
await sleep(3000);
// 5. Read who Flow is signed in as now (opens and closes the panel, nothing else).
flow = (await listTabs()).find(t => /^https:\/\/flow\.google\.com/.test(t.url));
const who = await evaluate(flow, `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const name = e => (e.getAttribute('aria-label') ?? '').trim();
  const btn = [...document.querySelectorAll('[role=button],button,[aria-label]')].find(e => /^Account details$/.test(name(e)));
  if (!btn) return JSON.stringify({ error: 'no_account_button', href: location.href });
  btn.click();
  let link = null;
  for (let i = 0; i < 12 && !link; i++) { await sleep(300); link = [...document.querySelectorAll('a')].find(e => /Google Flow credits/i.test(e.innerText)); }
  const panel = link ? link.closest('[role=dialog],[role=menu],cdk-overlay-container,mat-mdc-menu-panel') : null;
  const text = panel ? (panel.innerText || '').replace(/\\s+/g, ' ') : '';
  const close = panel ? [...panel.querySelectorAll('button,[role=button]')].find(e => /^close$/i.test(name(e))) : null;
  if (close) close.click();
  return JSON.stringify({ href: location.href, email: (text.match(/[\\w.+-]+@[\\w-]+\\.\\w.]+/) || [])[0] ?? null, credits: link ? Number(link.innerText.replace(/[^0-9]/g, '')) : null });
})()`);
report.now = JSON.parse(who.result.value);
console.log(JSON.stringify(report, null, 2));
