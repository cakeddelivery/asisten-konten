// Gemini through a connector machine. Google refuses the Asiko server's location for the Gemini API, but accepts the
// owner's VPS/PC in Indonesia. A connector that runs there takes the server's Gemini calls and sends them to Google
// itself: it waits on /api/connector/gemini for the next call, sends it, and posts Google's answer back. Nothing
// is opened on the connector's side and nothing is stored: calls live in memory until answered (or time out).

export const RELAY_SEEN_MS = 90_000;     // a connector that asked this recently is there to carry calls
const CLAIM_WAIT_MS = 20_000;            // a call nobody picks up in this time fails (Gemini "unavailable")
const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta';

export type RelayRequest = { id: string; method: 'GET' | 'POST'; path: string; headers: Record<string, string>; body?: string };
export type RelayAnswer = { status: number; contentType?: string; body: string };
type Pending = { request: RelayRequest; resolve: (answer: RelayAnswer) => void; reject: (error: Error) => void; claimed: boolean };
type Store = { queue: Pending[]; inflight: Map<string, Pending>; waiters: Set<() => void>; seenAt: number; next: number };
const store: Store = ((globalThis as { __asikoGeminiRelay?: Store }).__asikoGeminiRelay ??= { queue: [], inflight: new Map(), waiters: new Set(), seenAt: 0, next: 1 });

export const relayAvailable = (now = Date.now()) => process.env.ASIKO_GEMINI_VIA_CONNECTOR !== '0' && now - store.seenAt < RELAY_SEEN_MS;

// Same shape as fetch, for gemini-core's calls (only Google's Gemini API addresses are accepted).
export async function relayFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith(GOOGLE + '/')) throw new Error('relay_url');
  const headers = new Headers(init.headers);
  const request: RelayRequest = {
    id: 'g' + (store.next++) + '-' + Math.random().toString(36).slice(2, 10), method: init.method === 'POST' ? 'POST' : 'GET', path: url.slice(GOOGLE.length),
    headers: Object.fromEntries(['x-goog-api-key', 'content-type'].flatMap(name => headers.get(name) ? [[name, headers.get(name)!]] : [])),
    ...(typeof init.body === 'string' ? { body: init.body } : {}),
  };
  const answer = await new Promise<RelayAnswer>((resolve, reject) => {
    const pending: Pending = { request, resolve, reject, claimed: false };
    const drop = (error: Error) => { store.queue = store.queue.filter(item => item !== pending); store.inflight.delete(request.id); reject(error); };
    const unclaimed = setTimeout(() => { if (!pending.claimed) drop(new Error('relay_unclaimed')); }, CLAIM_WAIT_MS);
    init.signal?.addEventListener('abort', () => { clearTimeout(unclaimed); drop(new Error('relay_timeout')); });
    pending.resolve = value => { clearTimeout(unclaimed); store.inflight.delete(request.id); resolve(value); };
    store.queue.push(pending);
    for (const wake of [...store.waiters]) wake();
  });
  return new Response(answer.body, { status: answer.status, headers: { 'content-type': answer.contentType ?? 'application/json' } });
}

// The connector's long request: the next call to send, or undefined after `ms`.
export async function takeRelayRequest(ms = 25_000, signal?: AbortSignal) {
  store.seenAt = Date.now();
  if (!store.queue.length) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); store.waiters.delete(done); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      store.waiters.add(done);
      signal?.addEventListener('abort', done);
    });
  }
  store.seenAt = Date.now();
  if (signal?.aborted) return undefined;
  const pending = store.queue.shift();
  if (!pending) return undefined;
  pending.claimed = true;
  store.inflight.set(pending.request.id, pending);
  return pending.request;
}

// Google's answer, from the connector.
export function finishRelayRequest(id: string, answer: RelayAnswer) {
  const pending = store.inflight.get(id);
  if (!pending) return false;
  pending.resolve(answer);
  return true;
}

export function resetRelay() { store.queue = []; store.inflight.clear(); store.waiters.clear(); store.seenAt = 0; }
