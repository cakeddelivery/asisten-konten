import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ADMIN_SPACE, browserMode, geminiConnected, geminiText } from './gemini';
import { parseTrendWords, trendPrompt, trendSystem, type TrendWord } from './trend-words';

// The current list of viral words (see trend-words.ts), kept on the server for every writer: Autopilot, the caption
// route and the dashboard. Refreshed once a week by the server with the owner's Gemini (Google search), or by the
// owner's browser when Google refuses the server's location. Words the owner switched off are never used.
export const TREND_MAX_AGE_MS = 7 * 86_400_000;
type Stored = { words: TrendWord[]; sources: { title: string; url: string }[]; refreshedAt: number; disabled: string[] };
function db<T>(work: (d: DatabaseSync) => T): T {
  const path = process.env.ASKO_DB_PATH; if (!path || !isAbsolute(path)) throw Error('Absolute database path required');
  const d = new DatabaseSync(path);
  try { d.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS trend_words(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)'); return work(d); }
  finally { d.close(); }
}
export function readTrends(): Stored {
  try {
    const row = db(d => d.prepare('SELECT payload FROM trend_words WHERE id=1').get() as { payload: string } | undefined);
    const value = row ? JSON.parse(row.payload) as Partial<Stored> : {};
    return { words: value.words ?? [], sources: value.sources ?? [], refreshedAt: value.refreshedAt ?? 0, disabled: value.disabled ?? [] };
  } catch { return { words: [], sources: [], refreshedAt: 0, disabled: [] }; }
}
function write(value: Stored) { db(d => d.prepare('INSERT OR REPLACE INTO trend_words VALUES(1,?)').run(JSON.stringify(value))); }
export function saveTrends(words: TrendWord[], sources: Stored['sources'], now = Date.now()) {
  if (!words.length) return false;
  const current = readTrends();
  // Only https links are kept: the list is shown as clickable sources in the dashboard.
  const safe = sources.filter(item => { try { return new URL(item.url).protocol === 'https:'; } catch { return false; } })
    .map(item => ({ title: String(item.title ?? '').slice(0, 200), url: item.url.slice(0, 500) }));
  write({ words, sources: safe.slice(0, 8), refreshedAt: now, disabled: current.disabled.filter(word => words.some(item => item.word.toLowerCase() === word)) });
  return true;
}
export function setTrendDisabled(word: string, disabled: boolean) {
  const current = readTrends();
  const key = word.toLowerCase();
  const set = new Set(current.disabled);
  if (disabled) set.add(key); else set.delete(key);
  write({ ...current, disabled: [...set].slice(0, 50) });
}
// The words a writer may use now: switched on, and no older than a month (a stale list is worse than none).
export function activeTrends(now = Date.now()) {
  const current = readTrends();
  if (now - current.refreshedAt > 31 * 86_400_000) return [];
  return current.words.filter(item => !current.disabled.includes(item.word.toLowerCase()));
}
// Server-side refresh with the owner's Gemini; returns whether a new list was saved.
export async function refreshTrends(now = Date.now(), force = false) {
  const current = readTrends();
  if (!force && now - current.refreshedAt < TREND_MAX_AGE_MS) return false;
  if (!geminiConnected(ADMIN_SPACE) || browserMode(ADMIN_SPACE)) return false;
  const answer = await geminiText(ADMIN_SPACE, { search: true, temperature: 0.4, system: trendSystem, prompt: trendPrompt(now) });
  return saveTrends(parseTrendWords(answer.text), answer.sources, now);
}
