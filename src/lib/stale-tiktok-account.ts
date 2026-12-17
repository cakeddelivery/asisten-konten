import type { DatabaseSync } from 'node:sqlite';
import { revokedAccountTombstone } from './account-slots';
import { BROWSER_SEEN_MS, browserUsername, isBrowserAccount } from './browser-tiktok';
import { failCode } from './fail-code';
import { profilesOf } from './profiles';
import { spentFailures } from './production-scheduler';
import { workspaceSchema, type WorkspaceData } from './workspace-data';
import { database, readPayload, writePayload } from './workspace-store';

// Explicit admin removal for stale browser TikTok accounts. The old
// "Lepas akun ini" only cleared the active pointer, so a foreign account
// reported once by a connector Chrome stayed in the dropdown forever and
// its production profile kept Autopilot (and its warning) alive. This
// preview + confirmed removal deletes only that account's browser row,
// production profile, business-profile links and TikTok slots. Healthy,
// scheduled or published drafts and active jobs block removal; nothing
// about drafts or products is deleted.

export type StaleTikTokPreviewItem = {
  accountRef: string;
  username: string;
  accountLabel: string;
  seenAt: number;
  machine: string;
  profileId: string;
  active: boolean;
  productionProfiles: number;
  autopilot: boolean;
  linkedProfiles: string[];
  slots: number;
  errorDrafts: number;
  blockers: string[];
  removable: boolean;
};
export type StaleTikTokResult = {
  accountRef: string;
  username: string;
  productionProfilesRemoved: number;
  profilesUnlinked: number;
  slotsRemoved: number;
  activeCleared: boolean;
};

export class StaleTikTokError extends Error {
  constructor(public code: 'workspace_missing' | 'stale_preview' | 'confirmation_required' | 'blocked' | 'not_found') {
    super(code);
  }
}

type BrowserRow = { account_id: string; username: string; machine: string; profile_id: string; seen_at: number };
type ConnectorRow = { draft_id: string; state: string; created_at: number; credits_charged: number | null; code: string | null };
type DirectRow = { draft_id: string | null; state: string; account: string | null; open_id: string | null; code: string | null };
type Snapshot = {
  version: number; data: WorkspaceData; browser: BrowserRow[];
  connectorJobs: ConnectorRow[]; directJobs: DirectRow[];
  activeAccountRef?: string; oauthRefs: Set<string>; tables: Set<string>;
};

const ACTIVE_RENDER = new Set(['claimed', 'running']);
const LIVE_RENDER = new Set(['queued', 'waiting', 'done']);
const ACTIVE_POST = new Set(['posting', 'sending', 'processing']);
const HEALTHY_POST = new Set(['scheduled', 'TIKTOK_SCHEDULED', 'PUBLISH_COMPLETE']);
const STOPPED_POST = new Set(['review', 'FAILED']);

function snapshot(db: DatabaseSync): Snapshot {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(r => r.name));
  const row = db.prepare('SELECT version,payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array } | undefined;
  if (!row) throw new StaleTikTokError('workspace_missing');
  const cols = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name));
  let connectorJobs: ConnectorRow[] = [];
  if (tables.has('connector_job')) {
    const c = cols('connector_job'); const hasError = tables.has('connector_job_error');
    connectorJobs = db.prepare(`SELECT j.draft_id,j.state,j.created_at,
      ${c.has('credits_charged') ? 'j.credits_charged' : 'NULL AS credits_charged'},
      ${hasError ? 'e.code' : 'NULL'} AS code
      FROM connector_job j ${hasError ? 'LEFT JOIN connector_job_error e ON e.id=j.id' : ''}`).all() as ConnectorRow[];
  }
  let directJobs: DirectRow[] = [];
  if (tables.has('direct_job')) {
    const c = cols('direct_job'); const hasError = tables.has('direct_job_error');
    directJobs = db.prepare(`SELECT ${c.has('draft_id') ? 'j.draft_id' : 'NULL AS draft_id'},j.state,j.account,
      ${c.has('open_id') ? 'j.open_id' : 'NULL AS open_id'},${hasError ? 'e.code' : 'NULL'} AS code
      FROM direct_job j ${hasError ? 'LEFT JOIN direct_job_error e ON e.id=j.id' : ''}`).all() as DirectRow[];
  }
  return {
    version: row.version,
    data: readPayload(row.payload),
    browser: tables.has('browser_tiktok')
      ? db.prepare('SELECT account_id,username,machine,profile_id,seen_at FROM browser_tiktok ORDER BY seen_at').all() as BrowserRow[] : [],
    connectorJobs, directJobs,
    activeAccountRef: tables.has('tiktok_active')
      ? (db.prepare('SELECT open_id FROM tiktok_active WHERE id=1').get() as { open_id: string } | undefined)?.open_id : undefined,
    oauthRefs: new Set(tables.has('tiktok_connection')
      ? (db.prepare('SELECT open_id FROM tiktok_connection').all() as { open_id: string }[]).map(r => r.open_id) : []),
    tables,
  };
}

// A draft is "healthy" for this account unless it is a terminal error of
// exactly the kind Bersihkan konten error removes. Healthy/scheduled/
// published/QC-held/pre-spend drafts keep their account: removal blocks.
function draftBlockers(state: Snapshot, accountRef: string) {
  const renders = new Map<string, ConnectorRow[]>();
  for (const job of state.connectorJobs) renders.set(job.draft_id, [...(renders.get(job.draft_id) ?? []), job]);
  const posts = new Map<string, DirectRow[]>();
  for (const job of state.directJobs) if (job.draft_id) posts.set(job.draft_id, [...(posts.get(job.draft_id) ?? []), job]);
  const spent = new Set(spentFailures(state.connectorJobs.map(j => ({
    draftId: j.draft_id, state: j.state, error: j.code, creditsCharged: j.credits_charged, createdAt: j.created_at,
  }))));
  let healthy = 0; let error = 0; let active = 0;
  for (const draft of state.data.drafts) {
    if (draft.tiktokAccountId !== accountRef) continue;
    const r = renders.get(draft.id) ?? []; const p = posts.get(draft.id) ?? [];
    if (r.some(j => ACTIVE_RENDER.has(j.state)) || p.some(j => ACTIVE_POST.has(j.state))) { active++; continue; }
    if (p.some(j => HEALTHY_POST.has(j.state))) { healthy++; continue; }
    const stopped = p.some(j => STOPPED_POST.has(j.state) && failCode(j.code) !== 'qc_failed');
    const qcHeld = p.some(j => j.state === 'review' && failCode(j.code) === 'qc_failed');
    if (!qcHeld && (stopped || (!p.length && r.length && !r.some(j => LIVE_RENDER.has(j.state)) && spent.has(draft.id)))) error++;
    else healthy++;
  }
  // Direct jobs for this account with no draft row we can classify.
  const orphanActive = state.directJobs.some(j => (j.account === accountRef || j.open_id === accountRef)
    && ACTIVE_POST.has(j.state));
  const orphanHealthy = state.directJobs.some(j => (j.account === accountRef || j.open_id === accountRef)
    && HEALTHY_POST.has(j.state) && !state.data.drafts.some(d => d.id === j.draft_id));
  return { healthy, error, active: active + (orphanActive ? 1 : 0), orphanHealthy };
}

function previewItem(state: Snapshot, row: BrowserRow, now: number, oauthUsernames: Set<string>): StaleTikTokPreviewItem {
  const accountRef = row.account_id;
  const username = row.username.replace(/^@/, '');
  const production = (state.data.productionProfiles ?? []).filter(p => p.accountId === accountRef);
  const linked = profilesOf(state.data).filter(p => p.tiktokAccountId === accountRef);
  const slots = (state.data.accountSlots ?? []).filter(s => s.platform === 'tiktok' && s.accountRef === accountRef);
  const drafts = draftBlockers(state, accountRef);
  const blockers: string[] = [];
  if (now - row.seen_at <= BROWSER_SEEN_MS) blockers.push('Akun masih terlihat di Chrome connector dalam 24 jam terakhir; keluarkan dulu dari TikTok di jendela itu atau tunggu sampai stale.');
  if (state.oauthRefs.has(accountRef) || oauthUsernames.has(username.toLowerCase())) {
    blockers.push('Akun yang sama masih terhubung lewat OAuth TikTok; putuskan koneksi OAuth-nya dulu.');
  }
  if (drafts.active) blockers.push(`${drafts.active} job render/posting akun ini masih aktif.`);
  if (drafts.healthy || drafts.orphanHealthy) {
    blockers.push(`${drafts.healthy + (drafts.orphanHealthy ? 1 : 0)} draft sehat/terjadwal/tayang memakai akun ini; pindahkan atau bersihkan draft itu dulu.`);
  }
  return {
    accountRef, username, accountLabel: '@' + username, seenAt: row.seen_at,
    machine: row.machine, profileId: row.profile_id,
    active: state.activeAccountRef === accountRef,
    productionProfiles: production.length,
    autopilot: production.some(p => p.enabled && p.autopilot),
    linkedProfiles: linked.map(p => p.name),
    slots: slots.length,
    errorDrafts: drafts.error,
    blockers,
    removable: blockers.length === 0,
  };
}

export function previewStaleTikTokAccounts(input: { now?: number; oauthUsernames?: string[] } = {}): StaleTikTokPreviewItem[] {
  const now = input.now ?? Date.now();
  const oauthUsernames = new Set((input.oauthUsernames ?? []).map(u => u.replace(/^@/, '').toLowerCase()));
  const db = database();
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const state = snapshot(db);
    // Only stale browser accounts are candidates; fresh ones stay untouched.
    // A stale account with a production profile but no browser row left is
    // surfaced too, so its Autopilot warning can still be cleared.
    const rows = state.browser.filter(r => now - r.seen_at > BROWSER_SEEN_MS);
    const known = new Set(rows.map(r => r.account_id));
    for (const profile of state.data.productionProfiles ?? []) {
      if (isBrowserAccount(profile.accountId) && !known.has(profile.accountId)
        && !state.browser.some(r => r.account_id === profile.accountId)) {
        rows.push({ account_id: profile.accountId, username: browserUsername(profile.accountId), machine: '', profile_id: '', seen_at: 0 });
      }
    }
    return rows.map(row => previewItem(state, row, now, oauthUsernames));
  } finally { db.close(); }
}

export function removeStaleTikTokAccount(input: {
  accountRef: string; confirm: boolean; now?: number; oauthUsernames?: string[];
}): StaleTikTokResult {
  if (!input.confirm) throw new StaleTikTokError('confirmation_required');
  if (!isBrowserAccount(input.accountRef) || input.accountRef.length > 200) throw new StaleTikTokError('not_found');
  const now = input.now ?? Date.now();
  const oauthUsernames = new Set((input.oauthUsernames ?? []).map(u => u.replace(/^@/, '').toLowerCase()));
  const db = database();
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    try {
      const state = snapshot(db);
      const row = state.browser.find(r => r.account_id === input.accountRef)
        ?? ((state.data.productionProfiles ?? []).some(p => p.accountId === input.accountRef)
          ? { account_id: input.accountRef, username: browserUsername(input.accountRef), machine: '', profile_id: '', seen_at: 0 }
          : undefined);
      if (!row) throw new StaleTikTokError('not_found');
      // Revalidate inside the transaction: a connector report, a new draft
      // or an OAuth connection since the preview blocks removal.
      const item = previewItem(state, row, now, oauthUsernames);
      if (!item.removable) throw new StaleTikTokError('blocked');

      const profiles = profilesOf(state.data);
      const unlinked = profiles.filter(p => p.tiktokAccountId === input.accountRef);
      const removedSlots = (state.data.accountSlots ?? []).filter(s => s.platform === 'tiktok' && s.accountRef === input.accountRef);
      // Tombstone every profile identity so read migration / auto-link can
      // never resurrect this account; explicit re-bind clears it.
      const tombstones = [...new Set([
        ...(state.data.accountSlotTombstones ?? []),
        ...profiles.map(p => revokedAccountTombstone('tiktok', p.id, input.accountRef)),
      ])];
      const nextData: WorkspaceData = {
        ...state.data,
        productionProfiles: (state.data.productionProfiles ?? []).filter(p => p.accountId !== input.accountRef),
        profiles: profiles.map(p => p.tiktokAccountId === input.accountRef ? { ...p, tiktokAccountId: undefined } : p),
        accountSlots: (state.data.accountSlots ?? []).filter(s => !(s.platform === 'tiktok' && s.accountRef === input.accountRef)),
        accountSlotTombstones: tombstones,
        // Terminal error drafts keep their content but lose the dead
        // account target, so no warning points at a removed account.
        drafts: state.data.drafts.map(d => d.tiktokAccountId === input.accountRef ? { ...d, tiktokAccountId: undefined } : d),
      };
      const parsed = workspaceSchema.safeParse(nextData);
      if (!parsed.success) throw new StaleTikTokError('stale_preview');
      if (state.tables.has('browser_tiktok')) {
        db.prepare('DELETE FROM browser_tiktok WHERE account_id=?').run(input.accountRef);
      }
      const activeCleared = state.activeAccountRef === input.accountRef;
      if (activeCleared && state.tables.has('tiktok_active')) {
        db.prepare('DELETE FROM tiktok_active WHERE id=1').run();
      }
      const updated = db.prepare('UPDATE workspace SET version=version+1,payload=? WHERE id=1 AND version=?')
        .run(writePayload(parsed.data), state.version);
      if (updated.changes !== 1) throw new StaleTikTokError('stale_preview');
      db.exec('COMMIT');
      return {
        accountRef: input.accountRef, username: item.username,
        productionProfilesRemoved: item.productionProfiles,
        profilesUnlinked: unlinked.length,
        slotsRemoved: removedSlots.length,
        activeCleared,
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already closed */ }
      throw error;
    }
  } finally { db.close(); }
}
