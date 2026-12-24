import type { DatabaseSync } from 'node:sqlite';
import { profilesOf } from './profiles';
import { workspaceSchema, type WorkspaceData } from './workspace-data';
import { database, readPayload, writePayload } from './workspace-store';

// Purge "mulai dari nol" lane azka (keputusan Cak 2026-12-25): semua brief
// lama yang belum tayang dibuang supaya autopilot mengisi slot dari brief
// terbaru lane azka. Pola aman meniru lib/error-cleanup: preview dry-run,
// POST wajib confirm + draftIds persis dari preview, dan klasifikasi
// divalidasi ulang di dalam satu transaksi tulis sebelum apa pun dihapus.
//
// Yang TIDAK PERNAH disentuh:
// - draft dengan direct_job sehat/terjadwal TikTok/terbukti/sedang proses
//   posting (scheduled, TIKTOK_SCHEDULED, PUBLISH_COMPLETE, proof_pending,
//   verifying, posting, sending, processing) atau bukti handed/proof/url;
// - produk, profil bisnis, pengguna, env, backup (hanya drafts di payload
//   workspace + connector_job + direct_job belum sehat + scene storyboard
//   milik draft terhapus).
// Draft yang sedang claimed/running render (lane azka) ditandai blocked di
// preview dan tidak dihapus, supaya tidak tabrakan dengan worker.

export type LegacyPurgeCategory =
  | 'belum_antre' | 'antre_render' | 'render_gagal'
  | 'render_selesai_belum_tayang' | 'posting_gagal';

export type LegacyPurgeItem = {
  draftId: string;
  title: string;
  profileId: string;
  profileName: string;
  scheduledAt?: string;
  category: LegacyPurgeCategory;
  blocked: boolean;
  blockedReason?: string;
  connectorJobs: number;
  directJobs: number;
  storyboardScenes: number;
};

export type LegacyPurgePreview = {
  total: number;
  blockedTotal: number;
  protectedTotal: number;
  categories: Record<LegacyPurgeCategory, number>;
  related: { connectorJobs: number; directJobs: number; storyboardScenes: number };
  items: LegacyPurgeItem[];
};

export type LegacyPurgeResult = {
  deleted: number;
  categories: Record<LegacyPurgeCategory, number>;
  connectorJobsDeleted: number;
  directJobsDeleted: number;
  storyboardScenesDeleted: number;
};

export class LegacyPurgeError extends Error {
  constructor(public code: 'workspace_missing' | 'stale_preview' | 'confirmation_required') {
    super(code);
  }
}

// Direct job sehat/terjadwal TikTok/terbukti/sedang posting: draft-nya
// tidak boleh disentuh sama sekali (anti dobel posting).
const PROTECTED_POST = new Set(['scheduled', 'TIKTOK_SCHEDULED', 'PUBLISH_COMPLETE',
  'proof_pending', 'verifying', 'posting', 'sending', 'processing']);
const ACTIVE_RENDER = new Set(['claimed', 'running']);
const CATEGORIES: LegacyPurgeCategory[] = ['belum_antre', 'antre_render', 'render_gagal',
  'render_selesai_belum_tayang', 'posting_gagal'];
const emptyCategories = (): Record<LegacyPurgeCategory, number> =>
  Object.fromEntries(CATEGORIES.map(category => [category, 0])) as Record<LegacyPurgeCategory, number>;

type ConnectorRow = { id: string; draft_id: string; state: string; created_at: number };
type DirectRow = {
  id: string; draft_id: string | null; state: string;
  handed_at: number | null; proof_at: number | null; tiktok_url: string | null;
  posted_at: number | null; publish_id: string | null;
};
type Snapshot = {
  version: number;
  data: WorkspaceData;
  connectorJobs: ConnectorRow[];
  directJobs: DirectRow[];
  sceneCounts: Map<string, number>;
  tables: Set<string>;
};

const columnsOf = (db: DatabaseSync, table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(item => item.name));

function snapshot(db: DatabaseSync): Snapshot {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
    .map(row => row.name));
  const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as
    { version: number; payload: Uint8Array } | undefined;
  if (!row) throw new LegacyPurgeError('workspace_missing');
  const data = readPayload(row.payload);

  const connectorJobs = tables.has('connector_job')
    ? db.prepare('SELECT id,draft_id,state,created_at FROM connector_job ORDER BY created_at DESC')
      .all() as ConnectorRow[]
    : [];

  let directJobs: DirectRow[] = [];
  if (tables.has('direct_job')) {
    const columns = columnsOf(db, 'direct_job');
    const col = (name: string) => columns.has(name) ? `j.${name}` : `NULL AS ${name}`;
    directJobs = db.prepare(`SELECT j.id, ${col('draft_id')}, j.state, ${col('handed_at')},
        ${col('proof_at')}, ${col('tiktok_url')}, ${col('posted_at')}, ${col('publish_id')}
      FROM direct_job j`).all() as DirectRow[];
  }

  const sceneCounts = new Map<string, number>();
  if (tables.has('asiko_storyboard_scene')) {
    for (const item of db.prepare(
      'SELECT draft_id, COUNT(*) AS n FROM asiko_storyboard_scene GROUP BY draft_id',
    ).all() as { draft_id: string; n: number }[]) sceneCounts.set(item.draft_id, Number(item.n));
  }

  return { version: row.version, data, connectorJobs, directJobs, sceneCounts, tables };
}

function classify(state: Snapshot): { items: LegacyPurgeItem[]; protectedTotal: number } {
  const profiles = profilesOf(state.data);
  const profileById = new Map(profiles.map(profile => [profile.id, profile]));
  const connectorByDraft = new Map<string, ConnectorRow[]>();
  for (const job of state.connectorJobs)
    connectorByDraft.set(job.draft_id, [...(connectorByDraft.get(job.draft_id) ?? []), job]);
  const directByDraft = new Map<string, DirectRow[]>();
  for (const job of state.directJobs) {
    if (!job.draft_id) continue;
    directByDraft.set(job.draft_id, [...(directByDraft.get(job.draft_id) ?? []), job]);
  }

  const items: LegacyPurgeItem[] = [];
  let protectedTotal = 0;
  for (const draft of state.data.drafts) {
    const renders = connectorByDraft.get(draft.id) ?? [];
    const posts = directByDraft.get(draft.id) ?? [];
    // Sudah tayang / terjadwal TikTok / terbukti / sedang posting: dilindungi.
    // Bukti handed/proof/url melindungi walau state-nya sudah berubah.
    const protectedPost = posts.some(job => PROTECTED_POST.has(job.state)
      || job.handed_at !== null || job.proof_at !== null || !!job.tiktok_url
      || job.posted_at !== null
      || (typeof job.publish_id === 'string' && job.publish_id.startsWith('https://')));
    if (protectedPost) { protectedTotal++; continue; }

    const blocked = renders.some(job => ACTIVE_RENDER.has(job.state));
    const category: LegacyPurgeCategory = posts.length ? 'posting_gagal'
      : renders.some(job => job.state === 'done') ? 'render_selesai_belum_tayang'
      : renders.some(job => job.state === 'queued' || job.state === 'waiting') ? 'antre_render'
      : renders.length ? 'render_gagal'
      : 'belum_antre';
    const profileId = draft.profileId ?? 'main';
    items.push({
      draftId: draft.id,
      title: draft.brief.title,
      profileId,
      profileName: profileById.get(profileId)?.name ?? 'Profil bisnis',
      ...(draft.scheduledAt ? { scheduledAt: draft.scheduledAt } : {}),
      category,
      blocked,
      ...(blocked ? { blockedReason: 'Render azka sedang claimed/running' } : {}),
      connectorJobs: renders.length,
      directJobs: posts.length,
      storyboardScenes: state.sceneCounts.get(draft.id) ?? 0,
    });
  }
  items.sort((a, b) => a.profileName.localeCompare(b.profileName)
    || (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? '')
    || a.title.localeCompare(b.title));
  return { items, protectedTotal };
}

function previewFrom(state: Snapshot): LegacyPurgePreview {
  const { items, protectedTotal } = classify(state);
  const deletable = items.filter(item => !item.blocked);
  const categories = emptyCategories();
  for (const item of deletable) categories[item.category]++;
  return {
    total: deletable.length,
    blockedTotal: items.length - deletable.length,
    protectedTotal,
    categories,
    related: {
      connectorJobs: deletable.reduce((sum, item) => sum + item.connectorJobs, 0),
      directJobs: deletable.reduce((sum, item) => sum + item.directJobs, 0),
      storyboardScenes: deletable.reduce((sum, item) => sum + item.storyboardScenes, 0),
    },
    items,
  };
}

/** Preview dry-run: hitungan per kategori, tidak menghapus apa pun. */
export function previewLegacyPurge(): LegacyPurgePreview {
  const db = database();
  try {
    db.exec('PRAGMA busy_timeout=3000');
    return previewFrom(snapshot(db));
  } finally { db.close(); }
}

export function purgeLegacyDrafts(input: {
  draftIds: string[];
  confirm: boolean;
  now?: number;
}): LegacyPurgeResult {
  if (!input.confirm) throw new LegacyPurgeError('confirmation_required');
  const requested = [...new Set(input.draftIds)];
  if (!requested.length || requested.length > 1000
    || requested.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new LegacyPurgeError('stale_preview');
  }
  const now = input.now ?? Date.now();
  const db = database();
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    try {
      const state = snapshot(db);
      const current = classify(state).items.filter(item => !item.blocked);
      const currentById = new Map(current.map(item => [item.draftId, item]));
      // Daftar dari klien hanya klaim atas preview yang ia lihat. Setiap id
      // wajib masih terklasifikasi bisa dihapus di transaksi ini; satu draft
      // yang berubah jadi sehat/terbukti/blocked membatalkan seluruh purge.
      if (requested.some(id => !currentById.has(id))) throw new LegacyPurgeError('stale_preview');
      const selected = requested.map(id => currentById.get(id)!);
      const selectedIds = new Set(requested);
      const categories = emptyCategories();
      for (const item of selected) categories[item.category]++;

      const nextData: WorkspaceData = {
        ...state.data,
        drafts: state.data.drafts.filter(draft => !selectedIds.has(draft.id)),
      };
      const parsed = workspaceSchema.safeParse(nextData);
      if (!parsed.success) throw new LegacyPurgeError('stale_preview');

      const placeholders = requested.map(() => '?').join(',');
      let connectorJobsDeleted = 0;
      let directJobsDeleted = 0;
      let storyboardScenesDeleted = 0;
      if (state.tables.has('connector_job')) {
        if (state.tables.has('connector_job_error')) {
          db.prepare(`DELETE FROM connector_job_error WHERE id IN
            (SELECT id FROM connector_job WHERE draft_id IN (${placeholders}))`).run(...requested);
        }
        connectorJobsDeleted = Number(db.prepare(
          `DELETE FROM connector_job WHERE draft_id IN (${placeholders})`).run(...requested).changes);
      }
      if (state.tables.has('direct_job') && columnsOf(db, 'direct_job').has('draft_id')) {
        // Hanya direct_job belum sehat milik draft terhapus: klasifikasi di
        // atas sudah memastikan tidak ada yang sehat/terbukti di antaranya.
        if (state.tables.has('direct_job_error')) {
          db.prepare(`DELETE FROM direct_job_error WHERE id IN
            (SELECT id FROM direct_job WHERE draft_id IN (${placeholders}))`).run(...requested);
        }
        directJobsDeleted = Number(db.prepare(
          `DELETE FROM direct_job WHERE draft_id IN (${placeholders})`).run(...requested).changes);
      }
      if (state.tables.has('asiko_storyboard_scene')) {
        storyboardScenesDeleted = Number(db.prepare(
          `DELETE FROM asiko_storyboard_scene WHERE draft_id IN (${placeholders})`).run(...requested).changes);
      }

      const updated = db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?')
        .run(writePayload(parsed.data), state.version);
      if (updated.changes !== 1) throw new LegacyPurgeError('stale_preview');

      // Jejak purge: jumlah per kategori, tanpa isi brief/produk.
      db.exec(`CREATE TABLE IF NOT EXISTS legacy_purge_log(
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, deleted INTEGER NOT NULL,
        categories TEXT NOT NULL, connector_jobs INTEGER NOT NULL,
        direct_jobs INTEGER NOT NULL, storyboard_scenes INTEGER NOT NULL)`);
      db.prepare(`INSERT INTO legacy_purge_log(at,deleted,categories,connector_jobs,direct_jobs,storyboard_scenes)
        VALUES(?,?,?,?,?,?)`).run(now, selected.length, JSON.stringify(categories),
        connectorJobsDeleted, directJobsDeleted, storyboardScenesDeleted);

      db.exec('COMMIT');
      return {
        deleted: selected.length,
        categories,
        connectorJobsDeleted,
        directJobsDeleted,
        storyboardScenesDeleted,
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
      throw error;
    }
  } finally { db.close(); }
}
