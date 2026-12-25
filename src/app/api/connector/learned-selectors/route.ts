import { accessMode, denied, privateHeaders } from '@/lib/private-access';
import { connectorAuthorized } from '@/lib/connector-token';
import { learnedSelectors, noteLearnedFailure, rollbackLearnedSelector, saveLearnedSelector } from '@/lib/learned-selectors';

// Self-healing selectors (lib/learned-selectors): the posting connector
// reads the learned ways before a post, stores a new one ONLY with the
// verified filled -> results -> attached proof, reports failures (the
// second rolls back), or rolls back explicitly. Connector-token only;
// nothing here carries cookies, sessions or passwords.
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

export async function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  return reply({ learned: learnedSelectors() });
}

export async function POST(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!connectorAuthorized(request.headers)) return denied(401);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return reply({ ok: false, reason: 'invalid_request' }, 422);
  if (body.action === 'failure') return reply({ ok: true, ...noteLearnedFailure(String(body.step ?? '')) });
  if (body.action === 'rollback') return reply({ ok: true, rolledBack: rollbackLearnedSelector(String(body.step ?? '')) });
  const saved = saveLearnedSelector(body);
  return saved ? reply({ ok: true, learned: saved })
    : reply({ ok: false, reason: 'proof_or_spec_rejected' }, 422);
}
