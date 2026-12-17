import type { DatabaseSync } from 'node:sqlite';
import { BROWSER_SEEN_MS, browserUsername, isBrowserAccount } from './browser-tiktok';
import { failCode } from './fail-code';
import { profilesOf } from './profiles';
import { spentFailures } from './production-scheduler';
import { workspaceSchema, type WorkspaceData } from './workspace-data';
import { database, readPayload, writePayload } from './workspace-store';

// Admin cleanup for terminal production errors only. This deliberately does
// not reuse productionQueue(): that dashboard list is capped and mixes in
// healthy late/ready work. Cleanup reads every draft and every related job,
// classifies only spent render failures and stopped posts, then revalidates
// the exact preview inside one write transaction before deleting anything.

export type ErrorCleanupScope = { profileId?: string; accountRef?: string };
export type ErrorCleanupKind = 'render_failed' | 'post_failed';
export type ErrorCleanupItem = {
  draftId: string;
  title: string;
  profileId: string;
  profileName: string;
  accountRef?: string;
  accountLabel: string;
  kind: ErrorCleanupKind;
  reason: string;
  scheduledAt?: string;
  blocked: boolean;
  blockedReason?: string;
};
export type ErrorCleanupGroup = {
  profileId: string;
  profileName: string;
  accountRef?: string;
  accountLabel: string;
  count: number;
  blockedCount: number;
  renderFailed: number;
  postFailed: number;
  items: ErrorCleanupItem[];
};
export type ErrorCleanupPreview = {
  total: number;
  blockedTotal: number;
  groups: ErrorCleanupGroup[];
};
export type ErrorCleanupResult = {
  deleted: number;
  renderJobsDeleted: number;
  postJobsDeleted: number;
  removedAccountRefs: string[];
  groups: Array<Omit<ErrorCleanupGroup, 'items'>>;
};

export class ErrorCleanupError extends Error {
  constructor(public code: 'workspace_missing' | 'stale_preview' | 'confirmation_required' | 'invalid_scope') {
    super(code);
  }
}

type ConnectorRow = {
  id: string; draft_id: string; state: string; created_at: number;
  finished_at: number | null; credits_charged: number | null; code: string | null;
  claim_expires?: number | null; lease_token?: string | null;
};
type DirectRow = {
  id: string; draft_id: string | null; state: string; due: number;
  account: string | null; open_id: string | null; business_profile_id: string | null;
  code: string | null; lease_token?: string | null;
};
type BrowserRow = { account_id: string; username: string; seen_at: number };
type Snapshot = {
  version: number;
  data: WorkspaceData;
  connectorJobs: ConnectorRow[];
  directJobs: DirectRow[];
  browserAccounts: BrowserRow[];
  activeAccountRef?: string;
  oauthAccountRefs: Set<string>;
  tables: Set<string>;
};

const ACTIVE_RENDER = new Set(['claimed', 'running']);
const LIVE_RENDER = new Set(['queued', 'waiting', 'done']);
const ACTIVE_POST = new Set(['posting', 'sending', 'processing']);
const HEALTHY_POST = new Set(['scheduled', 'TIKTOK_SCHEDULED', 'PUBLISH_COMPLETE']);
const STOPPED_POST = new Set(['review', 'FAILED']);
// A QC hold is a finished video awaiting the owner's judgement, not a failed
// post. Cart/account holds are stopped posts and are included only when the
// direct job itself is terminal review/FAILED.
const HELD_NOT_ERROR = new Set(['qc_failed']);

const tableExists = (db: DatabaseSync, tables: Set<string>, name: string) => tables.has(name);
const columnsOf = (db: DatabaseSync, table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(item => item.name));

function snapshot(db: DatabaseSync): Snapshot {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
    .map(row => row.name));
  const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as
    { version: number; payload: Uint8Array } | undefined;
  if (!row) throw new ErrorCleanupError('workspace_missing');
  const data = readPayload(row.payload);

  let connectorJobs: ConnectorRow[] = [];
  if (tableExists(db, tables, 'connector_job')) {
    const columns = columnsOf(db, 'connector_job');
    const hasError = tableExists(db, tables, 'connector_job_error');
    connectorJobs = db.prepare(`SELECT j.id,j.draft_id,j.state,j.created_at,j.finished_at,
        ${columns.has('credits_charged') ? 'j.credits_charged' : 'NULL AS credits_charged'},
        ${columns.has('claim_expires') ? 'j.claim_expires' : 'NULL AS claim_expires'},
        ${columns.has('lease_token') ? 'j.lease_token' : 'NULL AS lease_token'},
        ${hasError ? 'e.code' : 'NULL'} AS code
      FROM connector_job j ${hasError ? 'LEFT JOIN connector_job_error e ON e.id=j.id' : ''}
      ORDER BY j.created_at DESC`).all() as ConnectorRow[];
  }

  let directJobs: DirectRow[] = [];
  if (tableExists(db, tables, 'direct_job')) {
    const columns = columnsOf(db, 'direct_job');
    const hasError = tableExists(db, tables, 'direct_job_error');
    directJobs = db.prepare(`SELECT j.id,
        ${columns.has('draft_id') ? 'j.draft_id' : 'NULL AS draft_id'},j.state,j.due,j.account,
        ${columns.has('open_id') ? 'j.open_id' : 'NULL AS open_id'},
        ${columns.has('business_profile_id') ? 'j.business_profile_id' : 'NULL AS business_profile_id'},
        ${columns.has('lease_token') ? 'j.lease_token' : 'NULL AS lease_token'},
        ${hasError ? 'e.code' : 'NULL'} AS code
      FROM direct_job j ${hasError ? 'LEFT JOIN direct_job_error e ON e.id=j.id' : ''}
      ORDER BY j.due DESC`).all() as DirectRow[];
  }

  const browserAccounts = tableExists(db, tables, 'browser_tiktok')
    ? db.prepare('SELECT account_id,username,seen_at FROM browser_tiktok').all() as BrowserRow[]
    : [];
  const activeAccountRef = tableExists(db, tables, 'tiktok_active')
    ? (db.prepare('SELECT open_id FROM tiktok_active WHERE id=1').get() as { open_id: string } | undefined)?.open_id
    : undefined;
  const oauthAccountRefs = new Set(tableExists(db, tables, 'tiktok_connection')
    ? (db.prepare('SELECT open_id FROM tiktok_connection').all() as { open_id: string }[]).map(item => item.open_id)
    : []);

  return { version: row.version, data, connectorJobs, directJobs, browserAccounts, activeAccountRef, oauthAccountRefs, tables };
}

function accountLabel(accountRef: string | undefined, browserAccounts: BrowserRow[]) {
  if (!accountRef) return 'Akun belum terhubung';
  const browser = browserAccounts.find(item => item.account_id === accountRef);
  if (browser) return '@' + browser.username.replace(/^@/, '');
  if (isBrowserAccount(accountRef)) return '@' + browserUsername(accountRef);
  return 'Akun TikTok terhubung';
}

function classify(state: Snapshot, scope: ErrorCleanupScope = {}): ErrorCleanupItem[] {
  if (scope.profileId !== undefined && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(scope.profileId)) {
    throw new ErrorCleanupError('invalid_scope');
  }
  if (scope.accountRef !== undefined && (!scope.accountRef || scope.accountRef.length > 200)) {
    throw new ErrorCleanupError('invalid_scope');
  }
  const profiles = profilesOf(state.data);
  const profileById = new Map(profiles.map(profile => [profile.id, profile]));
  const connectorByDraft = new Map<string, ConnectorRow[]>();
  for (const job of state.connectorJobs) {
    connectorByDraft.set(job.draft_id, [...(connectorByDraft.get(job.draft_id) ?? []), job]);
  }
  const directByDraft = new Map<string, DirectRow[]>();
  for (const job of state.directJobs) {
    if (!job.draft_id) continue;
    directByDraft.set(job.draft_id, [...(directByDraft.get(job.draft_id) ?? []), job]);
  }
  const spent = new Set(spentFailures(state.connectorJobs.map(job => ({
    draftId: job.draft_id, state: job.state, error: job.code,
    creditsCharged: job.credits_charged, createdAt: job.created_at,
  }))));

  const items: ErrorCleanupItem[] = [];
  for (const draft of state.data.drafts) {
    const profileId = draft.profileId ?? 'main';
    const profile = profileById.get(profileId) ?? profiles[0];
    const renders = connectorByDraft.get(draft.id) ?? [];
    const posts = directByDraft.get(draft.id) ?? [];
    const latestPost = posts[0];
    const accountRef = draft.tiktokAccountId
      ?? latestPost?.open_id
      ?? (latestPost?.account && isBrowserAccount(latestPost.account) ? latestPost.account : undefined)
      ?? profile?.tiktokAccountId;
    if (scope.profileId && profileId !== scope.profileId) continue;
    if (scope.accountRef && accountRef !== scope.accountRef) continue;

    const activeRender = renders.some(job => ACTIVE_RENDER.has(job.state));
    const activePost = posts.some(job => ACTIVE_POST.has(job.state));
    const blocked = activeRender || activePost;
    const blockedReason = activeRender
      ? 'Job render sedang claimed/running'
      : activePost ? 'Job posting sedang berjalan' : undefined;

    // A healthy or in-flight post wins over every older error row. This is
    // the anti-double-post guard: scheduled/TikTok-scheduled/published work
    // is never cleanup material, even if an old failed attempt exists.
    if (posts.some(job => HEALTHY_POST.has(job.state))) continue;

    const stoppedPost = posts.find(job => STOPPED_POST.has(job.state)
      && !HELD_NOT_ERROR.has(failCode(job.code)));
    const qcHeld = posts.some(job => job.state === 'review' && failCode(job.code) === 'qc_failed');
    if (qcHeld && !stoppedPost) continue;

    let kind: ErrorCleanupKind | undefined;
    let reason = '';
    if (stoppedPost) {
      kind = 'post_failed';
      reason = failCode(stoppedPost.code) || 'browser_post_failed';
    } else if (!posts.length && renders.length && !renders.some(job => LIVE_RENDER.has(job.state))
      && spent.has(draft.id)) {
      // No queued/waiting/done render remains and the newest failure spent
      // (or may have spent) Flow credits: exactly the dashboard's terminal
      // "render gagal" set. Pre-spend failures retry by themselves and stay.
      kind = 'render_failed';
      reason = failCode(renders[0].code) || 'render_failed';
    } else if (blocked && spentFailures(renders.filter(job => job.state === 'failed').map(job => ({ draftId: job.draft_id, state: job.state, error: job.code, creditsCharged: job.credits_charged, createdAt: job.created_at }))).includes(draft.id)
      && !renders.some(job => job.state === 'done')) {
      // Surface an otherwise-terminal failure that gained an active retry
      // after preview as blocked, rather than silently dropping it.
      kind = 'render_failed';
      reason = failCode(renders.find(job => job.state === 'failed')?.code) || 'render_failed';
    }
    if (!kind) continue;
    items.push({
      draftId: draft.id,
      title: draft.brief.title,
      profileId,
      profileName: profile?.name ?? 'Profil bisnis',
      ...(accountRef ? { accountRef } : {}),
      accountLabel: accountLabel(accountRef, state.browserAccounts),
      kind,
      reason,
      ...(draft.scheduledAt ? { scheduledAt: draft.scheduledAt } : {}),
      blocked,
      ...(blockedReason ? { blockedReason } : {}),
    });
  }
  return items.sort((a, b) => a.profileName.localeCompare(b.profileName)
    || a.accountLabel.localeCompare(b.accountLabel)
    || (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? '')
    || a.title.localeCompare(b.title));
}

function groupItems(items: ErrorCleanupItem[]): ErrorCleanupGroup[] {
  const groups = new Map<string, ErrorCleanupGroup>();
  for (const item of items) {
    const key = `${item.profileId}\0${item.accountRef ?? ''}`;
    const group = groups.get(key) ?? {
      profileId: item.profileId,
      profileName: item.profileName,
      ...(item.accountRef ? { accountRef: item.accountRef } : {}),
      accountLabel: item.accountLabel,
      count: 0,
      blockedCount: 0,
      renderFailed: 0,
      postFailed: 0,
      items: [],
    };
    group.items.push(item);
    if (item.blocked) group.blockedCount++;
    else {
      group.count++;
      if (item.kind === 'render_failed') group.renderFailed++;
      else group.postFailed++;
    }
    groups.set(key, group);
  }
  return [...groups.values()];
}

function previewFrom(state: Snapshot, scope: ErrorCleanupScope): ErrorCleanupPreview {
  const items = classify(state, scope);
  return {
    total: items.filter(item => !item.blocked).length,
    blockedTotal: items.filter(item => item.blocked).length,
    groups: groupItems(items),
  };
}

export function previewErrorCleanup(scope: ErrorCleanupScope = {}): ErrorCleanupPreview {
  const db = database();
  try {
    db.exec('PRAGMA busy_timeout=3000');
    return previewFrom(snapshot(db), scope);
  } finally { db.close(); }
}

function referencedElsewhere(data: WorkspaceData, accountRef: string) {
  return data.drafts.some(draft => draft.tiktokAccountId === accountRef)
    || profilesOf(data).some(profile => profile.tiktokAccountId === accountRef)
    || (data.accountSlots ?? []).some(slot => slot.platform === 'tiktok' && slot.accountRef === accountRef);
}

export function cleanupErrorDrafts(input: {
  draftIds: string[];
  scope?: ErrorCleanupScope;
  confirm: boolean;
  now?: number;
}): ErrorCleanupResult {
  if (!input.confirm) throw new ErrorCleanupError('confirmation_required');
  const requested = [...new Set(input.draftIds)];
  if (!requested.length || requested.length > 500
    || requested.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new ErrorCleanupError('stale_preview');
  }
  const scope = input.scope ?? {};
  const now = input.now ?? Date.now();
  const db = database();
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    try {
      const state = snapshot(db);
      const current = classify(state, scope).filter(item => !item.blocked);
      const currentById = new Map(current.map(item => [item.draftId, item]));
      // The client list is only a claim about the preview it saw. Every id
      // must still classify as a deletable error in this transaction; one
      // changed/active/healthy draft aborts the whole cleanup.
      if (requested.some(id => !currentById.has(id))) throw new ErrorCleanupError('stale_preview');
      const selected = requested.map(id => currentById.get(id)!);
      const selectedIds = new Set(requested);
      const candidateAccounts = [...new Set(selected.flatMap(item => item.accountRef ? [item.accountRef] : []))];

      let nextData: WorkspaceData = {
        ...state.data,
        drafts: state.data.drafts.filter(draft => !selectedIds.has(draft.id)),
      };

      // A released foreign browser account may still hold production
      // settings that keep Autopilot aimed at it. Remove those settings and
      // its stale browser row only when nothing healthy references it: no
      // remaining draft, no business-profile link, no TikTok slot, not the
      // active account, no OAuth connection, and no other direct job.
      const removedAccountRefs: string[] = [];
      for (const accountRef of candidateAccounts) {
        if (!isBrowserAccount(accountRef)) continue;
        if (state.activeAccountRef === accountRef || state.oauthAccountRefs.has(accountRef)) continue;
        if (referencedElsewhere(nextData, accountRef)) continue;
        const otherDirect = state.directJobs.some(job => !job.draft_id || !selectedIds.has(job.draft_id)
          ? job.account === accountRef || job.open_id === accountRef
          : false);
        if (otherDirect) continue;
        const browser = state.browserAccounts.find(item => item.account_id === accountRef);
        if (browser && now - browser.seen_at <= BROWSER_SEEN_MS) continue;
        nextData = {
          ...nextData,
          productionProfiles: (nextData.productionProfiles ?? []).filter(item => item.accountId !== accountRef),
        };
        removedAccountRefs.push(accountRef);
      }

      const parsed = workspaceSchema.safeParse(nextData);
      if (!parsed.success) throw new ErrorCleanupError('stale_preview');

      let renderJobsDeleted = 0;
      let postJobsDeleted = 0;
      const placeholders = requested.map(() => '?').join(',');
      if (state.tables.has('connector_job')) {
        if (state.tables.has('connector_job_error')) {
          db.prepare(`DELETE FROM connector_job_error WHERE id IN
            (SELECT id FROM connector_job WHERE draft_id IN (${placeholders}))`).run(...requested);
        }
        renderJobsDeleted = Number(db.prepare(
          `DELETE FROM connector_job WHERE draft_id IN (${placeholders})`).run(...requested).changes);
      }
      if (state.tables.has('direct_job')) {
        const directColumns = columnsOf(db, 'direct_job');
        if (directColumns.has('draft_id')) {
          if (state.tables.has('direct_job_error')) {
            db.prepare(`DELETE FROM direct_job_error WHERE id IN
              (SELECT id FROM direct_job WHERE draft_id IN (${placeholders}))`).run(...requested);
          }
          postJobsDeleted = Number(db.prepare(
            `DELETE FROM direct_job WHERE draft_id IN (${placeholders})`).run(...requested).changes);
        }
      }
      if (removedAccountRefs.length && state.tables.has('browser_tiktok')) {
        const deleteBrowser = db.prepare('DELETE FROM browser_tiktok WHERE account_id=?');
        for (const accountRef of removedAccountRefs) deleteBrowser.run(accountRef);
      }

      const updated = db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?')
        .run(writePayload(parsed.data), state.version);
      if (updated.changes !== 1) throw new ErrorCleanupError('stale_preview');
      db.exec('COMMIT');
      return {
        deleted: selected.length,
        renderJobsDeleted,
        postJobsDeleted,
        removedAccountRefs,
        groups: groupItems(selected).map(({ items: _items, ...group }) => group),
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
      throw error;
    }
  } finally { db.close(); }
}
