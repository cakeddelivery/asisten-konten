// "Layar connector": the owner watches, and when nothing is rendering also uses, the Chrome window of a connector
// machine (the VPS Chrome where Flow and TikTok are signed in) from the dashboard, without VNC or an SSH tunnel.
//
// The connector cannot be reached from outside (it only calls out), so everything passes through this server:
//  - the connector waits on a long request until somebody opens the screen page (waitForViewer);
//  - while the page stays open, the connector sends a picture of the window about once a second (pushFrame) and
//    gets back the clicks and keys typed in the dashboard since the previous picture;
//  - the page waits for the next picture (readFrame) and sends input (queueInput).
// Nothing is written to disk: pictures and typed text (a Google password while signing in) live in memory only,
// for a few seconds, and are gone when the page is closed.

export const VIEW_MS = 20_000;          // a viewer counts as present this long after its last request
export const FRAME_STALE_MS = 15_000;   // a picture older than this is not shown as live
const MAX_INPUTS = 50;
const MAX_TEXT = 200;

export type ScreenTab = { id: string; title: string; url: string };
export type ScreenFrame = {
  seq: number; at: number; image: string; width: number; height: number;
  tabs: ScreenTab[]; tabId: string | null; busy: 'render' | 'post' | null; controlling: boolean; note?: string;
};
export type ScreenInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: (typeof KEYS)[number] }
  | { type: 'tab'; tabId: string }
  | { type: 'open'; target: (typeof TARGETS)[number] }
  | { type: 'back' } | { type: 'reload' } | { type: 'close'; tabId: string }
  | { type: 'scan' } | { type: 'scan_cancel' } | { type: 'tiktok' } | { type: 'release' } | { type: 'open_chrome' };

export const KEYS = ['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete'] as const;
// Pages the dashboard may open in the connector window: only the ones this feature is for. The connector maps each
// name to its address, so no address typed in the dashboard ever reaches the window.
export const TARGETS = ['flow', 'add_google', 'tiktok_studio', 'tiktok_login'] as const;

type Machine = {
  wantUntil: number; control: boolean; tabId: string | null;
  waiters: Set<() => void>; frame?: ScreenFrame; frameWaiters: Set<() => void>; inputs: ScreenInput[]; connectorAt: number;
};
const store = ((globalThis as { __asikoScreens?: Map<string, Machine> }).__asikoScreens ??= new Map<string, Machine>());
const machineOf = (name: string) => {
  let item = store.get(name);
  if (!item) { item = { wantUntil: 0, control: false, tabId: null, waiters: new Set(), frameWaiters: new Set(), inputs: [], connectorAt: 0 }; store.set(name, item); }
  return item;
};
export const validMachine = (value: unknown): value is string => typeof value === 'string' && /^[\w .:@-]{1,80}$/.test(value);
const wake = (set: Set<() => void>) => { for (const fn of [...set]) fn(); set.clear(); };
function wait(set: Set<() => void>, ms: number, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); set.delete(done); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    set.add(done);
    signal?.addEventListener('abort', done);
  });
}

// The dashboard page is open on this machine's screen (called on every request the page makes).
export function requestView(machine: string, now = Date.now()) {
  const item = machineOf(machine);
  const wasIdle = item.wantUntil <= now;
  item.wantUntil = now + VIEW_MS;
  if (wasIdle) wake(item.waiters);
}

// The connector's long request: answers at once while somebody watches, else when somebody starts watching or after
// `ms` (the connector then simply asks again).
export async function waitForViewer(machine: string, ms = 25_000, signal?: AbortSignal, now = () => Date.now()) {
  const item = machineOf(machine);
  item.connectorAt = now();
  if (item.wantUntil <= now()) await wait(item.waiters, ms, signal);
  return { want: item.wantUntil > now() };
}

// A picture from the connector. The answer carries what the dashboard typed or clicked since the previous one.
export function pushFrame(machine: string, frame: Omit<ScreenFrame, 'seq' | 'at'>, now = Date.now()) {
  const item = machineOf(machine);
  item.connectorAt = now;
  item.frame = { ...frame, seq: (item.frame?.seq ?? 0) + 1, at: now };
  wake(item.frameWaiters);
  const inputs = item.inputs.splice(0);
  const want = item.wantUntil > now;
  // Nobody watches any more: the window goes back to the connector, also when "Selesai" was never pressed.
  if (!want) { item.control = false; item.tabId = null; }
  return { want, control: item.control, tabId: item.tabId, inputs };
}

// The dashboard waits for a picture newer than `after`.
export async function readFrame(machine: string, after: number, ms = 8_000, signal?: AbortSignal, now = () => Date.now()) {
  requestView(machine, now());
  const item = machineOf(machine);
  if (!item.frame || item.frame.seq <= after || now() - item.frame.at > FRAME_STALE_MS) await wait(item.frameWaiters, ms, signal);
  const frame = item.frame && item.frame.seq > after ? item.frame : undefined;
  return { frame, connectorSeen: item.connectorAt ? now() - item.connectorAt < 60_000 : false, live: !!item.frame && now() - item.frame.at <= FRAME_STALE_MS };
}

// Checks what the dashboard sent; anything unexpected is refused rather than passed on to the window.
export function parseInput(value: unknown): ScreenInput | undefined {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object') return undefined;
  const unit = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const tabId = (t: unknown) => typeof t === 'string' && /^[A-Za-z0-9]{1,64}$/.test(t);
  switch (v.type) {
    case 'click': return unit(v.x) && unit(v.y) ? { type: 'click', x: v.x as number, y: v.y as number } : undefined;
    case 'scroll': return unit(v.x) && unit(v.y) && typeof v.dy === 'number' && Math.abs(v.dy) <= 3000 ? { type: 'scroll', x: v.x as number, y: v.y as number, dy: Math.round(v.dy) } : undefined;
    case 'text': return typeof v.text === 'string' && v.text.length > 0 && v.text.length <= MAX_TEXT && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v.text) ? { type: 'text', text: v.text } : undefined;
    case 'key': return KEYS.includes(v.key as (typeof KEYS)[number]) ? { type: 'key', key: v.key as (typeof KEYS)[number] } : undefined;
    case 'tab': return tabId(v.tabId) ? { type: 'tab', tabId: v.tabId as string } : undefined;
    case 'close': return tabId(v.tabId) ? { type: 'close', tabId: v.tabId as string } : undefined;
    case 'open': return TARGETS.includes(v.target as (typeof TARGETS)[number]) ? { type: 'open', target: v.target as (typeof TARGETS)[number] } : undefined;
    case 'back': case 'reload': case 'scan': case 'scan_cancel': case 'tiktok': case 'release': case 'open_chrome': return { type: v.type };
    default: return undefined;
  }
}

// Input from the dashboard. Any input asks the connector to hold new renders and posts while the owner works in the
// window; 'release' gives the window back.
export function queueInput(machine: string, input: ScreenInput, now = Date.now()) {
  const item = machineOf(machine);
  requestView(machine, now);
  if (input.type === 'release') item.control = false;
  else item.control = true;
  if (input.type === 'tab') item.tabId = input.tabId;
  if (item.inputs.length >= MAX_INPUTS) return false;
  item.inputs.push(input);
  return true;
}

// For tests.
export function resetScreens() { store.clear(); }
