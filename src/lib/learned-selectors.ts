// Self-healing TikTok Studio selectors (owner order 2026-12-25): when
// TikTok changes its UI, the connector scans the visible panel, scores
// candidates by intent, tries the best one ONLY inside the modelled step
// (add product / yellow cart), and verifies filled -> results -> attached.
// Only then is the selector stored here, with connector release, time and
// proof, and tried first on the next post. Repeated failure rolls it back
// (deleted) so the connector re-learns instead of repeating a dead way.
// Scope is deliberately narrow: only modelled steps, only safe spec
// shapes, never cookies/session/passwords, never free-form learning.
import { withDb } from './accounts';

export const LEARNABLE_STEPS = ['product_search'] as const;
export type LearnedProof = { filled: boolean; results: boolean; attached: boolean };
export type LearnedSelector = {
  step: string; spec: { xpath?: string; css?: string; text?: string };
  via: string | null; score: number | null; release: number | null;
  learnedAt: number; proof: LearnedProof; successes: number; failures: number;
};

const table = (db: Parameters<Parameters<typeof withDb>[0]>[0]) => db.exec(
  `CREATE TABLE IF NOT EXISTS learned_selector(
     step TEXT PRIMARY KEY, spec_json TEXT NOT NULL, via TEXT, score REAL,
     release INTEGER, learned_at INTEGER NOT NULL, proof_json TEXT NOT NULL,
     successes INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0)`);

/** A spec the connector may reuse: one bounded xpath/css/text way, no
 * script, no URL, no credential-shaped content. */
export function safeLearnedSpec(raw: unknown): LearnedSelector['spec'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const spec = raw as Record<string, unknown>;
  const kinds = ['xpath', 'css', 'text'].filter(kind => typeof spec[kind] === 'string' && (spec[kind] as string).trim());
  if (kinds.length !== 1) return null;
  const value = String(spec[kinds[0]]).trim();
  if (value.length > 300 || /javascript:|data:|https?:|cookie|password|session|token/i.test(value)) return null;
  if (kinds[0] === 'xpath' && !value.startsWith('//')) return null;
  return { [kinds[0]]: value };
}

export function saveLearnedSelector(input: {
  step?: unknown; spec?: unknown; via?: unknown; score?: unknown; release?: unknown;
  proof?: Partial<LearnedProof> | null; now?: number;
}): LearnedSelector | null {
  const step = typeof input.step === 'string' ? input.step : '';
  if (!(LEARNABLE_STEPS as readonly string[]).includes(step)) return null;
  const spec = safeLearnedSpec(input.spec);
  if (!spec) return null;
  const proof = input.proof;
  // Stored ONLY after the verified chain; anything less is a guess.
  if (!proof?.filled || !proof?.results || !proof?.attached) return null;
  const via = typeof input.via === 'string'
    ? input.via.replace(/\d{9,}/g, '[angka]').slice(0, 80) : null;
  const score = typeof input.score === 'number' && Number.isFinite(input.score) ? input.score : null;
  const release = typeof input.release === 'number' && Number.isInteger(input.release) ? input.release : null;
  const learnedAt = input.now ?? Date.now();
  return withDb(db => {
    table(db);
    db.prepare(`INSERT INTO learned_selector(step,spec_json,via,score,release,learned_at,proof_json,successes,failures)
      VALUES(?,?,?,?,?,?,?,1,0)
      ON CONFLICT(step) DO UPDATE SET spec_json=excluded.spec_json, via=excluded.via, score=excluded.score,
        release=excluded.release, learned_at=excluded.learned_at, proof_json=excluded.proof_json,
        successes=learned_selector.successes+1, failures=0`)
      .run(step, JSON.stringify(spec), via, score, release, learnedAt,
        JSON.stringify({ filled: true, results: true, attached: true }));
    return rowOf(db, step);
  });
}

function rowOf(db: Parameters<Parameters<typeof withDb>[0]>[0], step: string): LearnedSelector | null {
  const row = db.prepare('SELECT * FROM learned_selector WHERE step=?').get(step) as Record<string, unknown> | undefined;
  if (!row) return null;
  const spec = safeLearnedSpec(JSON.parse(String(row.spec_json)));
  if (!spec) return null;
  return { step, spec, via: (row.via as string) ?? null,
    score: row.score == null ? null : Number(row.score),
    release: row.release == null ? null : Number(row.release),
    learnedAt: Number(row.learned_at),
    proof: JSON.parse(String(row.proof_json)) as LearnedProof,
    successes: Number(row.successes), failures: Number(row.failures) };
}

export function learnedSelectors(): Record<string, LearnedSelector> {
  return withDb(db => {
    table(db);
    const out: Record<string, LearnedSelector> = {};
    for (const step of LEARNABLE_STEPS) {
      const row = rowOf(db, step);
      if (row) out[step] = row;
    }
    return out;
  });
}

/** A learned selector failed in use: count it; the second failure rolls
 * it back (deleted) so the next post re-learns from the live panel. */
export function noteLearnedFailure(step: string): { failures: number; rolledBack: boolean } {
  if (!(LEARNABLE_STEPS as readonly string[]).includes(step)) return { failures: 0, rolledBack: false };
  return withDb(db => {
    table(db);
    db.prepare('UPDATE learned_selector SET failures=failures+1 WHERE step=?').run(step);
    const row = rowOf(db, step);
    if (!row) return { failures: 0, rolledBack: false };
    if (row.failures >= 2) {
      db.prepare('DELETE FROM learned_selector WHERE step=?').run(step);
      return { failures: row.failures, rolledBack: true };
    }
    return { failures: row.failures, rolledBack: false };
  });
}

/** Manual rollback (owner/admin or connector): forget the learned way. */
export function rollbackLearnedSelector(step: string): boolean {
  if (!(LEARNABLE_STEPS as readonly string[]).includes(step)) return false;
  return withDb(db => {
    table(db);
    return Number(db.prepare('DELETE FROM learned_selector WHERE step=?').run(step).changes) > 0;
  });
}
