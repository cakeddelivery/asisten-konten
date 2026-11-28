// Diagnostic + fix: a Chrome tab that is not the active tab in its window is `document.hidden`, and Flow then
// ignores every click and never renders its asset list. Activates the Flow tab in each window and reports the
// visibility before and after.
// Usage: node scripts/activate-flow-tab.mjs
for (const port of [9333, 9334]) {
  const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter(tab => tab.type === 'page');
  const flow = tabs.find(tab => /^https:\/\/flow\.google\.com/.test(tab.url ?? ''));
  if (!flow) { console.log(port, 'no flow tab'); continue; }
  const read = async () => {
    const ws = new WebSocket(flow.webSocketDebuggerUrl);
    await new Promise(resolve => { ws.onopen = resolve; });
    const reply = new Promise(resolve => ws.addEventListener('message', event => resolve(JSON.parse(event.data))));
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, expression:
      `JSON.stringify({ hidden: document.hidden, visibility: document.visibilityState,` +
      ` assetList: !![...document.querySelectorAll('[role=listbox]')].find(e => (e.getAttribute('aria-label') ?? '') === 'Asset list') })` } }));
    const message = await reply; ws.close();
    return message.result?.result?.value ?? JSON.stringify(message.error ?? message);
  };
  console.log(port, 'before:', await read());
  // HTTP endpoint of the same debugger: brings the tab to the front of its window.
  await fetch(`http://127.0.0.1:${port}/json/activate/${flow.id}`).then(response => response.text()).catch(error => 'activate failed ' + error.message);
  await new Promise(resolve => setTimeout(resolve, 2500));
  console.log(port, 'after :', await read());
}