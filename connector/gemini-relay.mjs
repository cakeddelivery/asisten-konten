// Carries the Asiko server's Gemini calls to Google from this machine. Google refuses the server's location for the
// Gemini API but accepts this one (the owner's VPS or PC in Indonesia), so Autopilot can write captions and scripts
// with Gemini. The connector only calls out: it waits on the server for the next call, sends it to Google, and
// posts the answer back. Only Google's Gemini API is ever called, with the two headers it needs.
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const safePath = path => typeof path === "string" && path.length < 2000 && /^\/[A-Za-z0-9._\-/:?=&%]*$/.test(path) && !path.includes("..");

// Sends one call to Google and returns { status, contentType, body }.
export async function sendToGoogle(request, fetchImpl = fetch) {
  if (!safePath(request?.path) || !["GET", "POST"].includes(request.method)) return { status: 400, body: JSON.stringify({ error: { message: "relay_refused", status: "INVALID_ARGUMENT" } }) };
  const headers = {};
  for (const name of ["x-goog-api-key", "content-type"]) if (typeof request.headers?.[name] === "string") headers[name] = request.headers[name];
  try {
    const response = await fetchImpl(GOOGLE + request.path, { method: request.method, headers, body: request.method === "POST" ? request.body : undefined,
      redirect: "error", signal: AbortSignal.timeout(170_000) });
    return { status: response.status, contentType: response.headers.get("content-type") ?? "application/json", body: await response.text() };
  } catch (error) {
    return { status: 503, body: JSON.stringify({ error: { message: "relay: " + String(error?.message ?? error).slice(0, 120), status: "UNAVAILABLE" } }) };
  }
}

export function createGeminiRelay({ server, auth, log = () => {}, fetchImpl = fetch, maxBusy = 4 }) {
  let running = false, busy = 0;
  const call = (path, init = {}) => fetchImpl(server().replace(/\/$/, "") + path, {
    ...init, headers: { "content-type": "application/json", authorization: auth() }, redirect: "error" });
  async function handle(request) {
    busy++;
    try {
      const answer = await sendToGoogle(request, fetchImpl);
      await call("/api/connector/gemini", { method: "POST", body: JSON.stringify({ id: request.id, ...answer }), signal: AbortSignal.timeout(60_000) }).catch(() => {});
    } finally { busy--; }
  }
  async function loop() {
    let announced = false;
    while (running) {
      if (!server()) { await sleep(30_000); continue; }
      if (busy >= maxBusy) { await sleep(500); continue; }
      const answer = await call("/api/connector/gemini", { signal: AbortSignal.timeout(40_000) })
        .then(r => r.ok ? r.json() : r.status === 404 ? { gone: true } : null).catch(() => null);
      // An Asiko server without this feature yet: ask again much later.
      if (answer?.gone) { await sleep(10 * 60_000); continue; }
      if (!answer) { await sleep(15_000); continue; }
      if (!announced) { log("Gemini lewat connector ini: siap."); announced = true; }
      if (answer.request) void handle(answer.request);
    }
  }
  return { start() { if (running) return false; running = true; void loop(); return true; }, stop() { running = false; } };
}
