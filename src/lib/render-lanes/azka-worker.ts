// Worker lane azka: claim job yang sama dengan connector, render scene
// lewat API azka, QC produk yang sama, deliver ke jalur edit+posting
// yang sama. Connector Flow tidak disentuh; flag ASIKO_AZKA_LANE yang
// memutuskan lane ini jalan dan claim render connector berhenti.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  claimConnectorJobById, clearSlotConstraint, failConnectorJob, heartbeatConnectorJob,
  listClaimableConnectorJobs, releaseConnectorJob,
} from '../connector-jobs';
import {
  backgroundPhotoForDraft, briefForDraft, characterPhotoForDraft, deliverConnectorJob,
  planForDraft, qualityCheckJob, readDraft, validBriefForClaim,
} from '../connector-deliver';
import { coverPhoto } from '../product-look';
import { storyboardFirstFrame } from '../storyboard-store';
import {
  AzkaError, azkaClientFromEnv, azkaClipPlan, azkaComplexity, azkaLaneEnabled,
  azkaSceneRequest, azkaSpeechLine, type AzkaClient, type AzkaReference,
} from './azka';
import { groqScript } from './groq';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export type AzkaLaneStatus = {
  mode: string;
  healthy: boolean;
  detail: string;
  updatedAt: number;
  todayScenes: number;
  lastJobId?: string;
};

function dbPath(): string | undefined {
  const path = process.env.ASKO_DB_PATH;
  return path && path.startsWith('/') ? path : undefined;
}

function statusTable(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS azka_lane_status(
    id INTEGER PRIMARY KEY CHECK(id=1), healthy INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0,
    day TEXT NOT NULL DEFAULT '', today_scenes INTEGER NOT NULL DEFAULT 0,
    last_job_id TEXT)`);
}

export function writeAzkaLaneStatus(detail: string, healthy: boolean, jobId?: string, scenes = 0) {
  const path = dbPath();
  if (!path) return;
  const db = new DatabaseSync(path);
  try {
    statusTable(db);
    const day = new Date().toISOString().slice(0, 10);
    const row = db.prepare('SELECT day, today_scenes FROM azka_lane_status WHERE id=1')
      .get() as { day: string; today_scenes: number } | undefined;
    const today = (row?.day === day ? row.today_scenes : 0) + scenes;
    db.prepare(`INSERT INTO azka_lane_status(id,healthy,detail,updated_at,day,today_scenes,last_job_id)
      VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET healthy=excluded.healthy,
      detail=excluded.detail, updated_at=excluded.updated_at, day=excluded.day,
      today_scenes=excluded.today_scenes, last_job_id=COALESCE(excluded.last_job_id, azka_lane_status.last_job_id)`)
      .run(healthy ? 1 : 0, detail.slice(0, 300), Date.now(), day, today, jobId ?? null);
  } catch { /* status tidak boleh menghentikan produksi */ } finally { db.close(); }
}

export function readAzkaLaneStatus(): AzkaLaneStatus | undefined {
  const path = dbPath();
  if (!path) return undefined;
  const db = new DatabaseSync(path);
  try {
    statusTable(db);
    const row = db.prepare('SELECT * FROM azka_lane_status WHERE id=1').get() as
      Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      mode: process.env.ASIKO_AZKA_LANE ?? 'off',
      healthy: row.healthy === 1,
      detail: String(row.detail ?? ''),
      updatedAt: Number(row.updated_at ?? 0),
      todayScenes: Number(row.today_scenes ?? 0),
      lastJobId: row.last_job_id ? String(row.last_job_id) : undefined,
    };
  } catch { return undefined; } finally { db.close(); }
}

/** Rem biaya harian: batas scene/hari dari env, bawaan 300 scene. */
export function azkaDailySceneCap(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.ASIKO_AZKA_DAILY_SCENES);
  return Number.isInteger(value) && value > 0 ? value : 300;
}

function footageDir(jobId: string): string | undefined {
  const base = process.env.ASIKO_AZKA_FOOTAGE_DIR
    ?? (dbPath() ? join(dirname(dbPath()!), 'azka-footage') : undefined);
  return base ? join(base, jobId) : undefined;
}

/** Footage gagal QC/edit disimpan maks 24 jam, lalu dibersihkan. */
export function sweepAzkaFootage(now = Date.now()): number {
  const base = process.env.ASIKO_AZKA_FOOTAGE_DIR
    ?? (dbPath() ? join(dirname(dbPath()!), 'azka-footage') : undefined);
  if (!base) return 0;
  let removed = 0;
  try {
    for (const entry of readdirSync(base)) {
      const dir = join(base, entry);
      try {
        if (statSync(dir).mtimeMs < now - 24 * 3600_000) {
          rmSync(dir, { recursive: true, force: true });
          removed++;
        }
      } catch { /* satu folder rusak tidak menghentikan sweep */ }
    }
  } catch { /* folder belum ada */ }
  return removed;
}

/** Video final tersimpan 7 hari; sesudah tayang media dibersihkan. */
export function sweepAzkaFinalMedia(now = Date.now()): number {
  const path = dbPath();
  if (!path) return 0;
  const db = new DatabaseSync(path);
  try {
    const result = db.prepare(`UPDATE direct_job SET media=NULL
      WHERE media IS NOT NULL AND due < ?
      AND state IN ('PUBLISH_COMPLETE','TIKTOK_SCHEDULED')`)
      .run(now - 7 * 24 * 3600_000);
    return Number(result.changes);
  } catch { return 0; } finally { db.close(); }
}

function dataUrl(image: { mime: string; bytes: Buffer } | undefined): string | undefined {
  if (!image?.bytes?.length || image.bytes.length > 3_500_000) return undefined;
  return `data:${image.mime};base64,${image.bytes.toString('base64')}`;
}

function referencesFor(draftId: string, sceneIndex: number, outdoor: boolean): AzkaReference[] {
  const draft = readDraft(draftId);
  const refs: AzkaReference[] = [];
  const model = dataUrl(characterPhotoForDraft(draftId));
  if (model) refs.push({ role: 'model', dataUrl: model });
  const product = dataUrl(coverPhoto(draft?.product?.id));
  if (product) refs.push({ role: 'product', dataUrl: product });
  if (!outdoor) {
    const background = dataUrl(backgroundPhotoForDraft(draftId));
    if (background) refs.push({ role: 'background', dataUrl: background });
  }
  if (sceneIndex === 0) {
    const first = dataUrl(storyboardFirstFrame(draftId));
    if (first) refs.push({ role: 'first-frame', dataUrl: first });
  }
  return refs.slice(0, 7);
}

async function renderScene(
  client: AzkaClient, request: ReturnType<typeof azkaSceneRequest>,
  heartbeat: () => void,
): Promise<Buffer> {
  let task = await client.submitVideo(request);
  const deadline = Date.now() + 15 * 60_000;
  while (task.status === 'proses') {
    if (Date.now() > deadline) throw new AzkaError(504, 'azka_scene_timeout');
    await sleep(5000);
    heartbeat();
    task = await client.task(task.id);
  }
  if (task.status !== 'selesai' || !task.hasil_url) {
    throw new AzkaError(502, task.pesan_error ?? 'azka_scene_failed');
  }
  return client.download(task.hasil_url);
}

export type AzkaLaneRunResult =
  | { state: 'off' | 'no_key' | 'idle' | 'capped' }
  | { state: 'delivered' | 'editing' | 'failed'; jobId: string; detail: string };

// Editing (assemble+subtitle+cover di deliverConnectorJob) berjalan
// paralel dengan render job berikutnya: render azka 1 worker tidak
// boleh nganggur menunggu FFmpeg. Batas worker edit dari env.
const pendingEdits = new Set<Promise<void>>();
export function azkaEditWorkers(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.ASIKO_AZKA_EDIT_WORKERS);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 8) : 3;
}

/**
 * Satu putaran lane: ambil satu job, render semua scene berurutan
 * (1 worker azka = 1 proses), QC, retake scene gagal maks 2x,
 * deliver. Loop instrumentation memanggil ini terus-menerus.
 */
export async function runAzkaLaneOnce(
  client: AzkaClient | undefined = azkaClientFromEnv(),
): Promise<AzkaLaneRunResult> {
  if (!azkaLaneEnabled()) return { state: 'off' };
  if (!client) {
    writeAzkaLaneStatus('Lane azka aktif tapi ASIKO_AZKA_API_KEY belum diisi di server.', false);
    return { state: 'no_key' };
  }
  const status = readAzkaLaneStatus();
  if ((status?.todayScenes ?? 0) >= azkaDailySceneCap()) {
    writeAzkaLaneStatus('Rem biaya harian lane azka tercapai; produksi berhenti sampai besok.', false);
    return { state: 'capped' };
  }
  for (const candidate of listClaimableConnectorJobs(Date.now(), 100)) {
    const brief = briefForDraft(candidate.draftId);
    if (!validBriefForClaim(brief)) continue;
    const plan = planForDraft(candidate.draftId);
    if (!plan?.scenes?.length || plan.scenes.length > 9) continue;
    const claimed = claimConnectorJobById(candidate.id, Date.now(), 'azka', { machine: 'azka' });
    if (!claimed) continue;
    if (claimed.slotId) clearSlotConstraint(claimed.id);
    const leaseToken = claimed.leaseToken;
    const heartbeat = () => { heartbeatConnectorJob(claimed.id, Date.now(), { leaseToken }); };
    const dir = footageDir(claimed.id);
    try {
      heartbeat();
      // Durasi lane azka minimal 15 detik final 720p, kombinasi clip
      // menyesuaikan kompleksitas produk. Beat brief terkunci dipetakan
      // ke clip: hook -> detail/try-on -> CTA.
      const durations = azkaClipPlan(azkaComplexity(brief!.product?.knowledge, brief!.product?.category));
      const beatIndex = durations.length >= 4 ? [0, 1, 3, 4] : [0, 2, 4];
      const productName = brief!.product?.name ?? brief!.title;
      // Naskah Groq per produk (variasi + VO manusiawi); gagal = template
      // brief terkunci, produksi tidak berhenti.
      const script = await groqScript({
        productName,
        knowledge: brief!.product?.knowledge,
        angle: brief!.direction?.lines?.join(' ') ?? brief!.goal ?? 'manfaat produk',
        scenes: durations.length,
        persona: brief!.persona,
        cta: brief!.cta,
      }).catch(() => undefined);
      const lines = durations.map((_, index) => azkaSpeechLine(
        index === durations.length - 1 ? 'cta' : index === 0 ? 'hook' : 'detail',
        script?.lines[index] ?? plan.speech?.[beatIndex[index]]?.[0]?.text));
      const sceneAt = (index: number) => plan.scenes[Math.min(beatIndex[index], plan.scenes.length - 1)] as {
        prompt: string; part?: string; backgroundMode?: string;
        finalDuration?: number; duration: number;
      };
      const requestAt = (index: number, repair = false) => {
        const scene = sceneAt(index);
        const references = referencesFor(candidate.draftId, index, scene.backgroundMode === 'outdoor');
        const has = (role: string) => references.some(ref => ref.role === role);
        // Plan server tidak membawa look/setting (hanya flag foto);
        // deskripsi tertulis hanya dipakai bila foto acuannya tidak ada,
        // supaya kata tidak bertentangan dengan foto.
        return azkaSceneRequest({
          prompt: [script?.visual[index], scene.prompt,
            !has('model') && brief!.characterLook ? `Model look: ${brief!.characterLook}` : '',
            !has('product') && brief!.product?.look ? `Product look: ${brief!.product.look}` : '',
            !has('background') && brief!.settingLook ? `Setting: ${brief!.settingLook}` : '',
            repair ? 'REPAIR: the product must match its reference photo exactly in colour, motif, shape and details; no morphing, floating, extra fingers or warped face.' : '']
            .filter(Boolean).join(' '),
          line: lines[index],
          part: index === durations.length - 1 ? 'cta' : scene.part,
          references,
          finalSeconds: durations[index],
          resolution: '720p',
        });
      };
      const clips: { bytes: Buffer; duration: number }[] = [];
      for (let index = 0; index < durations.length; index++) {
        const request = requestAt(index);
        const bytes = await renderScene(client, request, heartbeat);
        if (dir) {
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `scene-${index + 1}.mp4`), bytes);
        }
        clips.push({ bytes, duration: request.duration });
        writeAzkaLaneStatus(`Render scene ${index + 1}/${durations.length} selesai.`, true, claimed.id, 1);
        await sleep(3000);
      }
      // QC produk yang sama dengan lane Flow; scene gagal di-render ulang.
      let qc = await qualityCheckJob(claimed.id,
        clips.map((clip, index) => ({ index, bytes: clip.bytes })), undefined, leaseToken);
      const failedOf = () => qc.checked
        ? qc.shots.filter(shot => !shot.ok).map(shot => shot.index) : [];
      let retaken: number[] = [];
      for (let attempt = 0; attempt < 2 && qc.checked && failedOf().length; attempt++) {
        for (const index of failedOf()) {
          const request = requestAt(index, true);
          clips[index] = { bytes: await renderScene(client, request, heartbeat), duration: request.duration };
          if (dir) writeFileSync(join(dir, `scene-${index + 1}.mp4`), clips[index].bytes);
          retaken.push(index);
          writeAzkaLaneStatus(`Retake scene ${index + 1} selesai.`, true, claimed.id, 1);
          await sleep(3000);
        }
        qc = await qualityCheckJob(claimed.id,
          clips.map((clip, index) => ({ index, bytes: clip.bytes })), undefined, leaseToken);
      }
      const qcSummary = { checked: qc.checked,
        failed: qc.checked ? qc.shots.filter(shot => !shot.ok).map(shot => ({ index: shot.index, problems: shot.problems })) : [],
        retaken };
      const edit = (async () => {
        try {
          const delivered = await deliverConnectorJob(claimed.id, clips, qcSummary, { leaseToken, speechLines: lines, hookLine: script?.hook });
          // Edit lulus dan video final tersimpan: footage mentah hapus.
          if (dir) rmSync(dir, { recursive: true, force: true });
          writeAzkaLaneStatus(
            delivered.held ? 'Video selesai tapi ditahan QC untuk dicek pemilik.'
              : 'Video selesai, masuk antrean jadwal posting profil bisnisnya.',
            true, claimed.id);
        } catch (error) {
          const code = error instanceof Error ? error.message : 'edit_failed';
          writeAzkaLaneStatus(`Edit video gagal: ${code}. Footage disimpan maks 24 jam.`, false, claimed.id);
        }
      })();
      pendingEdits.add(edit);
      void edit.finally(() => pendingEdits.delete(edit));
      if (pendingEdits.size >= azkaEditWorkers()) await Promise.race(pendingEdits);
      return { state: 'editing', jobId: claimed.id, detail: 'edit_paralel' };
    } catch (error) {
      const code = error instanceof AzkaError ? error.code : 'azka_lane_failed';
      failConnectorJob(claimed.id, 'flow_render_failed', Date.now(), { leaseToken });
      writeAzkaLaneStatus(`Lane azka gagal: ${code}. Footage disimpan maks 24 jam untuk diagnosis.`, false, claimed.id);
      return { state: 'failed', jobId: claimed.id, detail: code };
    }
  }
  writeAzkaLaneStatus('Lane azka siap, antrean render kosong.', true);
  return { state: 'idle' };
}

/** Lepas job yang belum sempat submit (dipakai jalur error awal). */
export function releaseAzkaClaim(jobId: string, leaseToken: string) {
  return releaseConnectorJob(jobId, Date.now(), { leaseToken });
}
