import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { DirectPostError, initializePrivatePost } from './tiktok-direct-post';
import { tiktokUploadToken } from './tiktok';
import { TikTokShopError, listShopConnections, postShoppableVideo, shoppableVideoStatus } from './tiktok-shop';
import { shoppablePlan } from './production-scheduler';

type Job = { id:string; account:string; caption:string; due:number; duration:number; state:string; media:Uint8Array; publish_id:string|null; draft_id?:string|null; open_id?:string|null };
function dbWork<T>(work:(db:DatabaseSync)=>T){
  const db=new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER,
      duration REAL, state TEXT, media BLOB, publish_id TEXT, next_check INTEGER DEFAULT 0, draft_id TEXT, open_id TEXT);
    CREATE TABLE IF NOT EXISTS direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);`);
    const columns=new Set((db.prepare('PRAGMA table_info(direct_job)').all() as {name:string}[]).map(item=>item.name));
    if(!columns.has('draft_id'))db.exec('ALTER TABLE direct_job ADD COLUMN draft_id TEXT');
    if(!columns.has('open_id'))db.exec('ALTER TABLE direct_job ADD COLUMN open_id TEXT');
    if(!columns.has('posted_at'))db.exec('ALTER TABLE direct_job ADD COLUMN posted_at INTEGER');
    if(!columns.has('attempts'))db.exec('ALTER TABLE direct_job ADD COLUMN attempts INTEGER DEFAULT 0');
    if(!columns.has('sent_at'))db.exec('ALTER TABLE direct_job ADD COLUMN sent_at INTEGER');
    // TikTok-side scheduling: when the video was handed to TikTok's own scheduler (handed_at), or 1 in
    // no_tiktok_schedule when TikTok Studio could not schedule it (it is then posted at its time, as before).
    if(!columns.has('handed_at'))db.exec('ALTER TABLE direct_job ADD COLUMN handed_at INTEGER');
    if(!columns.has('no_tiktok_schedule'))db.exec('ALTER TABLE direct_job ADD COLUMN no_tiktok_schedule INTEGER DEFAULT 0');
    return work(db);
  } finally { db.close(); }
}
function seal(bytes:Buffer){
  const iv=randomUUID().replaceAll('-','').slice(0,24);
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),Buffer.from(iv,'hex'));
  const data=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return Buffer.concat([Buffer.from(iv,'hex'),cipher.getAuthTag(),data]);
}
function unseal(bytes:Uint8Array){
  const d=createDecipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),bytes.subarray(0,12));
  d.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([d.update(bytes.subarray(28)),d.final()]);
}
export function listDirectJobs(){
  return dbWork(db=>db.prepare(`SELECT j.id,j.due,j.state,j.publish_id,j.media IS NOT NULL AS has_media,j.account,j.draft_id,
    e.code AS error_code,e.log_id FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id ORDER BY j.due DESC LIMIT 50`).all());
}
export function directJobVideo(id:string){
  const row=dbWork(db=>db.prepare('SELECT media FROM direct_job WHERE id=?').get(id));
  if (!row?.media) return;
  const payload=JSON.parse(unseal(row.media as Uint8Array).toString('utf8'));
  return Buffer.from(payload.video,'base64');
}
// The finished video of a draft: the newest direct job made from it. The dashboard knows drafts, not job ids.
export function directDraftVideo(draftId:string){
  const row=dbWork(db=>db.prepare('SELECT media FROM direct_job WHERE draft_id=? AND media IS NOT NULL ORDER BY due DESC LIMIT 1').get(draftId));
  if (!row?.media) return;
  const payload=JSON.parse(unseal(row.media as Uint8Array).toString('utf8'));
  return Buffer.from(payload.video,'base64');
}
// `held`: a video that failed its quality check (Review kuliner) is stored for review instead of being scheduled; the
// reason is kept with it (in the error's detail column, log_id) and the owner releases it with approveHeldPost.
export function enqueueDirectJob(id:string,account:string,caption:string,due:number,duration:number,video:Buffer,draftId?:string,openId?:string,held?:string){
  const payload=seal(Buffer.from(JSON.stringify({caption,video:video.toString('base64')})));
  return dbWork(db=>{
    const added=db.prepare("INSERT OR IGNORE INTO direct_job(id,account,due,duration,state,media,draft_id,open_id) VALUES(?,?,?,?,?,?,?,?)")
      .run(id,account,due,duration,held?'review':'scheduled',payload,draftId??null,openId??null).changes===1;
    if(added&&held)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id,'qc_failed',held.slice(0,300));
    return added;
  });
}
// "Setujui & posting" for a video held by its quality check: it is posted at its own time, or now when that has passed.
export function approveHeldPost(draftId:string,now=Date.now()){
  return dbWork(db=>{
    const row=db.prepare(`SELECT j.id,j.due FROM direct_job j JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=? AND j.state='review' AND e.code='qc_failed'
      AND j.media IS NOT NULL ORDER BY j.due DESC LIMIT 1`).get(draftId) as {id:string;due:number}|undefined;
    if(!row)return false;
    db.prepare("UPDATE direct_job SET state='scheduled',due=?,attempts=0,next_check=0 WHERE id=?").run(Math.max(row.due,now),row.id);
    db.prepare('DELETE FROM direct_job_error WHERE id=?').run(row.id);
    return true;
  });
}
export function moveDirectJobSchedule(id:string,due:number){
  return dbWork(db=>db.prepare("UPDATE direct_job SET due=?,state='scheduled',next_check=0 WHERE id=? AND state='scheduled'").run(due,id).changes===1);
}
// A post through the API (TikTok Shop or the Content Posting API) that never reaches an answer is not left "posting"
// forever: one whose send was cut off (server restarted while uploading) after SEND_LEASE_MS, and one TikTok never
// reported on after STATUS_GIVE_UP_MS, goes to review with a reason. The owner is told (push) and checks the account
// before "Coba posting lagi", because TikTok may have published it after all.
export const SEND_LEASE_MS = 15 * 60_000;
export const STATUS_GIVE_UP_MS = 3 * 3600_000;
export function sweepStuckPosts(now = Date.now()) {
  return dbWork(db => {
    const cut = db.prepare(`UPDATE direct_job SET state='review' WHERE state='sending' AND publish_id IS NULL AND account NOT LIKE 'browser:%'
      AND COALESCE(sent_at,0)<=? RETURNING id`).all(now - SEND_LEASE_MS) as { id: string }[];
    for (const { id } of cut) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'publication_uncertain', null);
    const silent = db.prepare(`UPDATE direct_job SET state='review' WHERE state IN ('sending','processing') AND account NOT LIKE 'browser:%'
      AND COALESCE(sent_at,due)<=? RETURNING id`).all(now - STATUS_GIVE_UP_MS) as { id: string }[];
    for (const { id } of silent) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'post_status_unknown', null);
    return cut.length + silent.length;
  });
}
export async function runDirectWorker(){
  sweepStuckPosts();
  const queued=dbWork(db=>db.prepare(`UPDATE direct_job SET state='sending', sent_at=? WHERE id=(SELECT id FROM direct_job
    WHERE state='scheduled' AND due<=? AND account NOT LIKE 'browser:%' ORDER BY due LIMIT 1) RETURNING *`).get(Date.now(), Date.now()) as Job|undefined);
  const job=queued&&process.env.TIKTOK_SANDBOX==='true'?{...queued,due:Date.now()+30_000}:queued;
  if(job&&job!==queued)dbWork(db=>db.prepare("UPDATE direct_job SET due=?,state='scheduled' WHERE id=?").run(job.due,job.id));
  if(job){
    try{
      const payload=JSON.parse(unseal(job.media).toString('utf8'));
      const video=Buffer.from(payload.video,'base64');
      // Yellow cart: the profile posts this video through TikTok Shop with its product anchor (published publicly).
      const shop=job.draft_id?await shoppablePlan(job.draft_id,listShopConnections().map(item=>item.openId)):undefined;
      // The profile posts with the yellow cart but it cannot be attached: held for the owner (with a notice), never
      // posted without its cart. "Coba posting lagi" after fixing the product (or the TikTok Shop link) posts it.
      if(shop&&'hold' in shop){
        dbWork(db=>{
          db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(job.id,shop.hold,null);
          db.prepare("UPDATE direct_job SET state='review' WHERE id=?").run(job.id);
        });
        return;
      }
      if(shop){
        const posted=await postShoppableVideo(shop.creator,{video,caption:payload.caption,productId:shop.productId,productName:shop.productName});
        dbWork(db=>db.prepare("UPDATE direct_job SET publish_id=?, state='processing' WHERE id=?").run(`tts:${shop.creator}:${posted.videoId}`,job.id));
        return;
      }
      const {publishId,uploadUrl}=await initializePrivatePost({accountId:job.account,caption:payload.caption,videoBytes:video.length,durationSeconds:job.duration,openId:job.open_id??undefined});
      dbWork(db=>db.prepare('UPDATE direct_job SET publish_id=? WHERE id=?').run(publishId,job.id));
      const response=await fetch(uploadUrl,{method:'PUT',headers:{'Content-Type':'video/mp4','Content-Length':String(video.length),'Content-Range':`bytes 0-${video.length-1}/${video.length}`},body:new Uint8Array(video),redirect:'error',signal:AbortSignal.timeout(90_000)});
      if(response.status!==201)throw new DirectPostError('upload_http_'+response.status);
      dbWork(db=>db.prepare("UPDATE direct_job SET state='processing' WHERE id=?").run(job.id));
    }catch(error){
      const known = error instanceof DirectPostError;
      if (error instanceof TikTokShopError) {
        dbWork(db=>{
          db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(job.id,'shop_'+error.code,error.detail.slice(0,200)||null);
          db.prepare("UPDATE direct_job SET state='review' WHERE id=?").run(job.id);
        });
        return;
      }
      const code = known ? error.code : error instanceof Error && /^(account_changed|creator_options_changed|publish_scope_required|invalid_video_metadata)$/.test(error.message)
        ? error.message : 'publication_uncertain';
      dbWork(db=>{
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(job.id,code,known ? error.logId : null);
        db.prepare("UPDATE direct_job SET state='review' WHERE id=?").run(job.id);
      });
    }
  }
  const pending=dbWork(db=>db.prepare(`UPDATE direct_job SET next_check=? WHERE id=(SELECT id FROM direct_job
    WHERE state IN ('processing','review','sending') AND publish_id IS NOT NULL AND account NOT LIKE 'browser:%' AND next_check<=? ORDER BY next_check LIMIT 1) RETURNING *`)
    .get(Date.now()+30_000,Date.now()) as Job|undefined);
  if(!pending)return;
  // A shoppable video: its result comes from TikTok Shop.
  if(pending.publish_id?.startsWith('tts:')){
    const [,creator,videoId]=pending.publish_id.split(':');
    const status=await shoppableVideoStatus(creator,videoId).catch(()=>'PROCESSING');
    if(status==='SUCCESS'||status==='FAIL')dbWork(db=>{
      if(status==='FAIL')db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(pending.id,'shop_post_failed',null);
      else db.prepare('DELETE FROM direct_job_error WHERE id=?').run(pending.id);
      db.prepare('UPDATE direct_job SET state=? WHERE id=?').run(status==='SUCCESS'?'PUBLISH_COMPLETE':'FAILED',pending.id);
    });
    return;
  }
  const account=await tiktokUploadToken('video.publish',pending.open_id??undefined);
  if(account?.accountId!==pending.account)return;
  const response=await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/',{method:'POST',headers:{authorization:'Bearer '+account.token,'content-type':'application/json'},body:JSON.stringify({publish_id:pending.publish_id}),redirect:'error',signal:AbortSignal.timeout(15_000)});
  const {data,error}=await response.json();
  if(response.ok && error?.code==='ok' && ['PUBLISH_COMPLETE','FAILED'].includes(data?.status)){
    dbWork(db=>{
      if(data.status==='FAILED'){
        const failure = new DirectPostError('tiktok_publication_failed',{code:data.fail_reason,log_id:error.log_id});
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(pending.id,failure.code,failure.logId);
      }else db.prepare('DELETE FROM direct_job_error WHERE id=?').run(pending.id);
      db.prepare('UPDATE direct_job SET state=? WHERE id=?').run(data.status,pending.id);
      db.exec(`UPDATE direct_job SET media=NULL WHERE id IN (
        SELECT id FROM direct_job WHERE state IN ('PUBLISH_COMPLETE','FAILED') AND media IS NOT NULL
        ORDER BY due DESC, id DESC LIMIT -1 OFFSET 5
      )`);
    });
  }
}

// ---- Posting through a connector's Chrome window (accounts in lib/browser-tiktok) ----
// A video for a browser account waits here until its time; the connector serving that account claims it, downloads
// the video, posts it in TikTok Studio and reports back. Nothing is posted twice by itself: a claim that is never
// reported (connector restarted halfway) ends as "review", because TikTok may already have published it.
export const BROWSER_POST_LEASE_MS = 25 * 60_000;
// Spacing between two posts of one account, and the most posts a day, so the account never posts like a machine.
export const BROWSER_POST_GAP_MS = 15 * 60_000;
export const browserPostDailyMax = () => { const value = Number(process.env.ASIKO_BROWSER_POST_DAILY_MAX); return Number.isInteger(value) && value > 0 ? value : 12; };
// Failures before "Post" was pressed (page not ready, upload stuck) are tried again this many times, 20 minutes apart.
export const BROWSER_POST_ATTEMPTS = 3;
type BrowserJob = { id: string; account: string; due: number; duration: number; draft_id: string | null; media: Uint8Array; attempts: number };
// TIKTOK SCHEDULES THE POST. A finished video is handed to TikTok Studio's own scheduler as soon as it is ready
// (between SCHEDULE_MIN_LEAD_MS and SCHEDULE_MAX_LEAD_MS before its time), so the owner sees it in TikTok Studio
// (Postingan > Terjadwal) and TikTok publishes it at that time even when the connector is off. Asiko keeps no copy
// once TikTok has it. TikTok takes times in steps of 5 minutes, at least 15 minutes and at most 10 days ahead.
// A video closer to its time, or one TikTok Studio could not schedule, is posted at its time from the window.
export const SCHEDULE_MIN_LEAD_MS = 30 * 60_000;
export const SCHEDULE_MAX_LEAD_MS = 9 * 86_400_000;
export const TIKTOK_SCHEDULE_STEP_MS = 5 * 60_000;
export const tiktokScheduleTime = (due: number) => Math.ceil(due / TIKTOK_SCHEDULE_STEP_MS) * TIKTOK_SCHEDULE_STEP_MS;
export const tiktokSchedulingOn = () => process.env.ASIKO_TIKTOK_SCHEDULE !== '0';
export function claimBrowserPost(accounts: string[], now = Date.now()) {
  const wanted = [...new Set(accounts.filter(id => id.startsWith('browser:')))].slice(0, 20);
  return dbWork(db => {
    const lost = db.prepare(`UPDATE direct_job SET state='review' WHERE state='posting' AND next_check<=? AND account LIKE 'browser:%' RETURNING id`).all(now) as { id: string }[];
    for (const { id } of lost) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'browser_post_interrupted', null);
    if (!wanted.length) return undefined;
    const ready = wanted.filter(account => {
      // Every upload counts, a post or a hand-over to TikTok's scheduler: both are an upload in TikTok Studio.
      const recent = db.prepare(`SELECT COUNT(*) AS n, MAX(COALESCE(handed_at, posted_at)) AS last FROM direct_job WHERE account=? AND COALESCE(handed_at, posted_at)>?`).get(account, now - 86_400_000) as { n: number; last: number | null };
      const busy = db.prepare(`SELECT 1 FROM direct_job WHERE account=? AND state='posting'`).get(account);
      return !busy && recent.n < browserPostDailyMax() && (!recent.last || now - recent.last >= BROWSER_POST_GAP_MS);
    });
    if (!ready.length) return undefined;
    const marks = ready.map(() => '?').join(',');
    // A video whose time has come first; then, earliest first, the videos TikTok can schedule.
    const early = tiktokSchedulingOn() ? 1 : 0;
    const job = db.prepare(`UPDATE direct_job SET state='posting', next_check=?, attempts=COALESCE(attempts,0)+1 WHERE id=(SELECT id FROM direct_job
      WHERE state='scheduled' AND account IN (${marks}) AND COALESCE(next_check,0)<=? AND (due<=? OR (?=1 AND COALESCE(no_tiktok_schedule,0)=0 AND due>=? AND due<=?))
      ORDER BY (due<=?) DESC, due LIMIT 1) RETURNING id,account,due,duration,draft_id,media,attempts`)
      .get(now + BROWSER_POST_LEASE_MS, ...ready, now, now, early, now + SCHEDULE_MIN_LEAD_MS, now + SCHEDULE_MAX_LEAD_MS, now) as BrowserJob | undefined;
    if (!job) return undefined;
    const payload = JSON.parse(unseal(job.media).toString('utf8')) as { caption: string; video: string };
    // `scheduleAt`: the connector schedules the post in TikTok Studio for this time instead of posting it now.
    const scheduleAt = job.due > now ? tiktokScheduleTime(job.due) : undefined;
    return { id: job.id, account: job.account, due: job.due, duration: job.duration, draftId: job.draft_id, caption: payload.caption, attempt: job.attempts,
      bytes: Math.floor(payload.video.length * 3 / 4), ...(scheduleAt ? { scheduleAt } : {}) };
  });
}
// The video of a post the connector is working on (only while it holds the claim).
export function browserPostVideo(id: string) {
  const row = dbWork(db => db.prepare(`SELECT media FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'`).get(id)) as { media: Uint8Array | null } | undefined;
  if (!row?.media) return undefined;
  return Buffer.from((JSON.parse(unseal(row.media).toString('utf8')) as { video: string }).video, 'base64');
}
// The draft of a post the connector has claimed (for its cover photo).
export function browserPostDraftId(id: string) {
  const row = dbWork(db => db.prepare(`SELECT draft_id FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'`).get(id)) as { draft_id: string | null } | undefined;
  return row?.draft_id ?? undefined;
}
export function finishBrowserPost(id: string, result: { ok: true; url?: string; scheduled?: boolean } | { ok: false; code: string; retry?: boolean; step?: string; detail?: string }, now = Date.now()) {
  return dbWork(db => {
    const job = db.prepare(`SELECT attempts, due FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'`).get(id) as { attempts: number | null; due: number } | undefined;
    if (!job) return false;
    // Scheduled in TikTok Studio: TikTok publishes it at that time. Asiko drops its copy of the video.
    if (result.ok && result.scheduled) {
      db.prepare(`UPDATE direct_job SET state='TIKTOK_SCHEDULED', handed_at=?, due=?, publish_id='tiktok-schedule', media=NULL WHERE id=?`).run(now, tiktokScheduleTime(job.due), id);
      db.prepare('DELETE FROM direct_job_error WHERE id=?').run(id);
      return true;
    }
    // TikTok Studio offered no way to schedule it (the page changed, or not for this video): nothing was uploaded,
    // so it goes back to waiting and is posted from the window at its time, the way it always was.
    if (!result.ok && result.code === 'schedule_unavailable') {
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=MAX(COALESCE(attempts,1)-1,0), next_check=0 WHERE id=?`).run(id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'schedule_unavailable', null);
      return true;
    }
    if (result.ok) {
      db.prepare(`UPDATE direct_job SET state='PUBLISH_COMPLETE', posted_at=?, publish_id=? WHERE id=?`).run(now, result.url ?? 'browser', id);
      db.prepare('DELETE FROM direct_job_error WHERE id=?').run(id);
      // Only the newest finished videos are kept, as for the API worker.
      db.exec(`UPDATE direct_job SET media=NULL WHERE id IN (SELECT id FROM direct_job WHERE state IN ('PUBLISH_COMPLETE','FAILED') AND media IS NOT NULL
        ORDER BY due DESC, id DESC LIMIT -1 OFFSET 5)`);
      return true;
    }
    // Safe detail only (step + caption letter counts), kept in the existing
    // detail column so the dashboard can say where the post stopped. The
    // caption text itself is never stored here.
    const detail = typeof result.detail === 'string' && /^tahap [a-z0-9_]{1,40}(: caption terbaca \d+ dari \d+ huruf)?$/.test(result.detail)
      ? result.detail.slice(0, 120)
      : result.step && /^[a-z0-9_]{1,40}$/.test(result.step) ? `tahap ${result.step}` : null;
    db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, result.code, detail);
    // A hand-over to TikTok's scheduler that keeps failing before anything was sent: posted at its time instead.
    if (result.retry && job.due > now && (job.attempts ?? 1) >= BROWSER_POST_ATTEMPTS) {
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=0, next_check=0 WHERE id=?`).run(id);
      return true;
    }
    // Tried again in 20 minutes; a video handed over early keeps its own time (it is scheduled again, or posted then).
    if (result.retry && (job.attempts ?? 1) < BROWSER_POST_ATTEMPTS) db.prepare(`UPDATE direct_job SET state='scheduled', due=?, next_check=? WHERE id=?`).run(Math.max(job.due, now + 20 * 60_000), now + 20 * 60_000, id);
    else db.prepare(`UPDATE direct_job SET state='review' WHERE id=?`).run(id);
    return true;
  });
}
// "Coba posting lagi" for a post that stopped: it is posted again at the next run. The owner is asked to check the
// account first (the dashboard says so), because a post interrupted after it was sent may be on TikTok already.
// Works for every way of posting: the connector's Chrome window, TikTok Shop (yellow cart) and the Content Posting API.
export function retryPost(draftId: string, now = Date.now()) {
  return dbWork(db => {
    const row = db.prepare(`SELECT id, account FROM direct_job WHERE draft_id=? AND state IN ('review','FAILED') AND media IS NOT NULL
      ORDER BY due DESC LIMIT 1`).get(draftId) as { id: string; account: string } | undefined;
    if (!row) return false;
    const browser = row.account.startsWith('browser:');
    // An API post starts from scratch: the earlier publish id belongs to the attempt that stopped.
    db.prepare(`UPDATE direct_job SET state='scheduled', due=?, attempts=0, next_check=0${browser ? '' : ', publish_id=NULL, sent_at=NULL'} WHERE id=?`).run(now, row.id);
    if (!browser) db.prepare('DELETE FROM direct_job_error WHERE id=?').run(row.id);
    else db.prepare(`DELETE FROM direct_job_error WHERE id=? AND code IN ('cart_unavailable','shop_creator_disconnected')`).run(row.id);
    return true;
  });
}
export const retryBrowserPost = retryPost;

// "Jadwalkan ulang": a finished video that missed its time (its post stopped, or nothing could post it) is posted at
// a new time instead. Its credits were spent already, so it is never left behind. Not for a video held by its quality
// check: that one waits for "Setujui & posting" after the owner watched it.
export function reschedulePost(draftId: string, due: number) {
  return dbWork(db => {
    const row = db.prepare(`SELECT j.id, j.account FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=?
      AND j.state IN ('review','FAILED','scheduled') AND j.media IS NOT NULL AND COALESCE(e.code,'')<>'qc_failed' ORDER BY j.due DESC LIMIT 1`).get(draftId) as { id: string; account: string } | undefined;
    if (!row) return false;
    const browser = row.account.startsWith('browser:');
    db.prepare(`UPDATE direct_job SET state='scheduled', due=?, attempts=0, next_check=0${browser ? '' : ', publish_id=NULL, sent_at=NULL'} WHERE id=?`).run(due, row.id);
    db.prepare('DELETE FROM direct_job_error WHERE id=?').run(row.id);
    return true;
  });
}
// Drafts whose video is finished but not posted (stopped, or still waiting after its time), however old.
export function unpostedDraftIds(now = Date.now()) {
  try {
    return new Set(dbWork(db => (db.prepare(`SELECT draft_id FROM direct_job WHERE draft_id IS NOT NULL AND media IS NOT NULL
      AND (state IN ('review','FAILED') OR (state='scheduled' AND due < ?))`).all(now) as { draft_id: string }[]).map(row => row.draft_id)));
  } catch { return new Set<string>(); }
}
