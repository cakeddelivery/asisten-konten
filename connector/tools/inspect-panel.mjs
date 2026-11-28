// Diagnostics for the Flow account panel. Usage: node tools/inspect-panel.mjs <cdpPort> [--raw]
// Talks to the Flow tab over CDP and prints the panel text verbatim (or the parsed fields).
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [portArg, flag] = process.argv.slice(2);
const port = Number(portArg);
if (!Number.isInteger(port)) { console.error("usage: node inspect-panel.mjs <cdpPort> [--raw]"); process.exit(2); }

// The page-side script lives in its own file (plain JavaScript), so there is no nested escaping here.
const SCRIPT = readFileSync(join(import.meta.dirname, "panel-page.js"), "utf8");

const tabs = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
const isFlow = u => /^https:\/\/(flow\.google\.com|labs\.google\/fx)/.test(u ?? "");
const tab = Array.isArray(tabs) ? tabs.find(t => t.type === "page" && isFlow(t.url)) : undefined;
if (!tab) {
  console.log(JSON.stringify({ port, error: "no Flow tab", tabs: (tabs ?? []).filter(t => t.type === "page").map(t => t.url) }));
  process.exit(1);
}
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error("cdp websocket failed")); });
const reply = await new Promise(ok => {
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) ok(m); };
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: SCRIPT, returnByValue: true, awaitPromise: true } }));
});
ws.close();
const exception = reply.result?.exceptionDetails;
if (exception) { console.log(JSON.stringify({ port, error: exception.exception?.description ?? exception.text })); process.exit(1); }
const value = reply.result?.result?.value ?? {};
if (flag === "--raw") { console.log("--- port " + port + " " + (value.href ?? "")); console.log(value.panelText ?? value.error ?? ""); }
else console.log(JSON.stringify(value));
