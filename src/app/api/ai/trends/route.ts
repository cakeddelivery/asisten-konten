import { z } from 'zod';
import { accountRequest, geminiFailure, reply } from '@/lib/account-request';
import { ADMIN_SPACE, browserMode, geminiConnected } from '@/lib/gemini';
import { activeTrends, readTrends, refreshTrends, saveTrends, setTrendDisabled, TREND_MAX_AGE_MS } from '@/lib/trend-store';
import { cleanTrendWords } from '@/lib/trend-words';

// KOSAKATA VIRAL: the words trending on TikTok Indonesia this month, which the writers may use (at most one per
// caption or script, never in the call to action). Every account reads the active list; only the owner refreshes it
// or switches a word off. When Google refuses the server's location the owner's browser searches and sends the list.
const source = z.object({ title: z.string().max(200), url: z.string().max(500) });
const save = z.object({ words: z.array(z.unknown()).max(40), sources: z.array(source).max(12).optional() });
const toggle = z.object({ word: z.string().trim().min(1).max(40), disabled: z.boolean() });

export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const stored = readTrends();
  const owner = account.role === 'super_admin';
  return reply({ words: owner ? stored.words : activeTrends(), active: activeTrends().map(item => item.word), disabled: owner ? stored.disabled : [],
    sources: stored.sources, refreshedAt: stored.refreshedAt || null, maxAgeMs: TREND_MAX_AGE_MS, owner,
    browser: owner && geminiConnected(ADMIN_SPACE) && browserMode(ADMIN_SPACE), connected: owner && geminiConnected(ADMIN_SPACE) });
}

// {} refreshes with the server's Gemini now; {words, sources} saves the list the owner's browser found.
export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  if (account.role !== 'super_admin') return reply({ code: 'forbidden' }, 403);
  const body = await request.json().catch(() => ({})) as unknown;
  const found = save.safeParse(body);
  if (found.success) {
    const words = cleanTrendWords(found.data.words);
    if (!words.length) return reply({ code: 'empty', message: 'Tidak ada kata viral yang aman dipakai dari hasil pencarian.' }, 422);
    saveTrends(words, found.data.sources ?? []);
    return reply({ saved: words.length, refreshedAt: readTrends().refreshedAt });
  }
  if (!geminiConnected(ADMIN_SPACE)) return reply({ code: 'not_connected', message: 'Hubungkan Gemini dulu di Pengaturan.' }, 409);
  if (browserMode(ADMIN_SPACE)) return reply({ code: 'browser' }, 409);
  try {
    const saved = await refreshTrends(Date.now(), true);
    if (!saved) return reply({ code: 'empty', message: 'Gemini belum menemukan kata viral yang aman. Coba lagi nanti.' }, 502);
    return reply({ saved: readTrends().words.length, refreshedAt: readTrends().refreshedAt });
  } catch (error) { return geminiFailure(error); }
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  if (account.role !== 'super_admin') return reply({ code: 'forbidden' }, 403);
  const parsed = toggle.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid_request' }, 400);
  setTrendDisabled(parsed.data.word, parsed.data.disabled);
  return reply({ disabled: readTrends().disabled });
}
