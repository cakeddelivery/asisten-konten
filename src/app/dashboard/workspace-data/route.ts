import { z } from 'zod';
import { accessMode, currentAccount, denied, privateHeaders } from '@/lib/private-access';
import { effectivePlan, planFor } from '@/lib/accounts';
import { database, readPayload, readRow, shared, startingWorkspace, writePayload } from '@/lib/workspace-store';
import { cleanRevokedTargets, tryParseWorkspacePayload, workspaceSchema } from '@/lib/workspace-data';
import { mergeView, viewOf } from '@/lib/profiles';
import { guardWorkspaceSlotFields } from '@/lib/account-slots';
import { accountSlotMode } from '@/lib/account-slot-queue';

const maxBytes = 1_500_000;
// `data` is parsed tolerantly below (tryParseWorkspacePayload): slot
// metadata in the client's copy is server-owned and replaced from the
// stored workspace, so a stale/forged/newer slot shape must not 422 an
// ordinary dashboard save, while corrupt core data still does.
const envelope = z.object({version:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1), data:z.unknown()});
const reply = (data: unknown, status=200) => Response.json(data,{status,headers:privateHeaders});

function gate(request: Request) {
  const mode = accessMode();
  if (mode === 'demo') return {rejection: reply(null,404)};
  if (mode === 'unavailable') return {rejection: denied(503)};
  const account = currentAccount(request.headers);
  if (!account) return {rejection: denied(401)};
  return {account};
}

export async function GET(request: Request) {
  const {rejection, account} = gate(request);
  if (rejection) return rejection;
  try {
    const db = database();
    try {
      const row = readRow(db, account);
      // Only the active business profile's briefs, products and content (see lib/profiles).
      return reply(row ? {version:row.version,data:viewOf(readPayload(row.payload))} : {version:0,data:viewOf(startingWorkspace(account))});
    } finally { db.close(); }
  } catch { return reply(null,503); }
}

export async function PUT(request: Request) {
  const {rejection, account} = gate(request);
  if (rejection) return rejection;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return reply({code:'bad_origin'},403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(null,415);
  if (!request.body || Number(request.headers.get('content-length')) > maxBytes) return reply({code:'too_large'},413);
  let input: unknown;
  try {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return reply({code:'too_large'},413);
      }
      chunks.push(value);
    }
    input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  } catch { return reply(null,400); }
  const result = envelope.safeParse(input);
  if (!result.success) return reply(null,422);
  const {version} = result.data;
  const view = tryParseWorkspacePayload(result.data.data);
  if (!view) return reply({code:'invalid_workspace'},422);
  try {
    const db = database();
    try {
      const row = readRow(db, account);
      const stored = row ? readPayload(row.payload) : undefined;
      // A save from a tab still showing another profile would mix that profile's content into this one.
      if (stored && row!.version === version && view.activeProfileId && view.activeProfileId !== viewOf(stored).activeProfileId) return reply({code:'profile_changed'},409);
      // Slot metadata, revocation tombstones, and the plan are server-owned:
      // whatever the client sent for them is ignored and replaced from the
      // stored workspace / account record, so this whole-workspace save can
      // never bypass the slot flag gate, bind verification, plan limits or
      // retention, or forge accountRef/machine/profileRef/credits. Slot
      // changes go through the gated account-slots API only. Ignoring (not
      // rejecting) keeps an ordinary dashboard save from a stale tab working.
      const guarded = guardWorkspaceSlotFields(stored, mergeView(stored, view), effectivePlan(account), {
        preserveLegacyFlowAccounts: accountSlotMode() !== 'off',
      });
      // First save has no stored profile to preserve a TikTok link from, so a
      // client-seeded tiktokAccountId (which read migration would present as
      // an active TikTok slot) is dropped; linking happens server-side only.
      if (!stored && guarded.profiles) {
        guarded.profiles = guarded.profiles.map(profile => {
          const copy = {...profile};
          delete copy.tiktokAccountId;
          return copy;
        });
      }
      // A save must not aim drafts/profiles/pool back at a revoked account:
      // tombstoned targets are parked/unlinked/removed (stored tombstones
      // are the authority; re-binding goes through the account-slots API).
      const cleaned = cleanRevokedTargets(guarded, stored?.accountSlotTombstones).data;
      const merged = workspaceSchema.safeParse(cleaned);
      if (!merged.success) return reply({code:'invalid_workspace',detail:merged.error.issues.slice(0,3).map(i=>i.path.join('.')||'data').join(', ')},422);
      const data = merged.data;
      // The plan's video quota (all profiles together): a workspace may keep what it already has, but not grow past it.
      const quota = planFor(effectivePlan(account)).videos;
      if (data.drafts.length > quota && data.drafts.length > (stored?.drafts.length ?? 0)) return reply({code:'quota',quota},422);
      const payload = writePayload(data);
      const update = shared(account)
        ? version === 0
          ? db.prepare('INSERT INTO workspace VALUES (1,1,?) ON CONFLICT(id) DO NOTHING').run(payload)
          : db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(payload,version)
        : version === 0
          ? db.prepare('INSERT INTO user_workspace VALUES (?,1,?) ON CONFLICT(user_id) DO NOTHING').run(account.id,payload)
          : db.prepare('UPDATE user_workspace SET version=version+1, payload=? WHERE user_id=? AND version=?').run(payload,account.id,version);
      return update.changes === 1 ? reply({version:version+1,data:viewOf(data)}) : reply({code:'version_conflict'},409);
    } finally { db.close(); }
  } catch { return reply(null,503); }
}
