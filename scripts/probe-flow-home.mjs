// Diagnostic: dumps what the Flow home page offers for an account that has no project open (buttons, links,
// headings), so the connector can create a project instead of failing with flow_not_ready.
// Usage: node scripts/probe-flow-home.mjs [authUser] [cdpPort]
import { listTabs, switchAccount, flowTabs } from '../connector/flow-accounts.mjs';

const authUser = Number(process.argv[2] ?? 2);
const port = Number(process.argv[3] ?? 9333);
const session = tab => new Promise((resolve, reject) => {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  ws.onopen = () => resolve({
    async eval(expression) {
      const id = Math.floor(Math.random() * 1e9);
      return new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(Error('cdp_timeout')), 30000);
        ws.addEventListener('message', function onMessage(event) {
          const message = JSON.parse(event.data);
          if (message.id !== id) return;
          clearTimeout(timer); ws.removeEventListener('message', onMessage);
          message.error ? fail(Error(message.error.message)) : ok(message.result);
        });
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      });
    },
    close() { ws.close(); },
  });
  ws.onerror = () => reject(Error('cdp_unreachable'));
});

const accounts = (await (await fetch('http://127.0.0.1:8787/profiles')).json()).find(item => item.cdpPort === port);
const account = (accounts.accounts ?? []).find(item => item.authUser === authUser);
const state = await switchAccount(port, authUser, account?.account);
console.log('switched to', JSON.stringify({ authUser, account: account?.account, state: state?.state, href: state?.href }));
const tab = (await flowTabs(port))[0].tab;
const cdp = await session(tab);
try {
  const dump = `JSON.stringify({
    url: location.href,
    ready: document.readyState,
    title: document.title,
    buttons: [...document.querySelectorAll('button,[role=button]')].map(e => (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim()).filter(Boolean).slice(0, 40),
    links: [...document.querySelectorAll('a[href]')].map(e => ({ t: (e.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 40), h: e.getAttribute('href') })).filter(x => x.t || x.h.includes('project')).slice(0, 40),
    projectLinks: document.querySelectorAll('a[href*="/project/"]').length,
    headings: [...document.querySelectorAll('h1,h2')].map(e => (e.innerText ?? '').replace(/\\s+/g,' ').trim()).filter(Boolean).slice(0, 15),
    bodyText: (document.body.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 900),
  }, null, 1)`;
  const { result } = await cdp.eval(dump);
  console.log(result?.value);
} finally { cdp.close(); }