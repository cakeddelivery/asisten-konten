import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { DirectPostError, initializePrivatePost } from './tiktok-direct-post';
import { tiktokUploadToken } from './tiktok';
import { TikTokShopError, listShopConnections, postShoppableVideo, shoppableVideoStatus } from './tiktok-shop';
import { shoppablePlan } from './production-scheduler';
import { safeFailCode, sanitizeTikTokPublishUrl } from './connector-resources';
import { readWorkspaceSlotState, tiktokAccountRevoked, tiktokTargetHeldForJob } from './revoked-accounts';

type Job = { id:string; account:string; caption:string; due:number; duration:number; state:string; media:Uint8Array; publish_id:string|null; draft_id?:string|null; open_id?:string|null; business_profile_id?:string|null };
/** Creates/migrates the direct-job tables on an open connection. */
export function ensureDirectJobTables(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER,
    duration REAL, state TEXT, media BLOB, publish_id TEXT, next_check INTEGER DEFAULT 0, draft_id TEXT, open_id TEXT);
  CREATE TABLE IF NOT EXISTS direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);`);
  const columns=new Set((db.prepare('PRAGMA table_info(direct_job)').all() as {name:string}[]).map(item=>item.name));
  // TikTok-side scheduling: when the video was handed to TikTok's own scheduler (handed_at), or 1 in
  // no_tiktok_schedule when TikTok Studio could not schedule it (it is then posted at its time, as before).
  // lease_token: the browser-post claim's ownership token (claim answer only).
  for(const column of ['draft_id TEXT','open_id TEXT','posted_at INTEGER','attempts INTEGER DEFAULT 0',
    'sent_at INTEGER','handed_at INTEGER','no_tiktok_schedule INTEGER DEFAULT 0','lease_token TEXT','business_profile_id TEXT','ai_label_at INTEGER','content_check_at INTEGER','schedule_attempts INTEGER DEFAULT 0']){
    if(columns.has(column.split(' ')[0]))continue;
    // Two processes migrating at once: the loser sees "duplicate column".
    try{db.exec('ALTER TABLE direct_job ADD COLUMN '+column);}
    catch(error){if(!/duplicate column/i.test(String((error as Error)?.message??error)))throw error;}
  }
  // One-time revive (2026-12-18): videos whose TikTok hand-over gave up
  // under the old shared 3-attempt budget (schedule_unavailable, posted at
  // their time instead) get a fresh hand-over budget once this column
  // lands, while their time is still far enough ahead to schedule.
  // One-time revive (2026-12-18 evening): hand-overs that burned their
  // budget on the content-check switch bug (wrong switch read, copyright
  // dialog unrecognised) get a fresh budget and go again at once once the
  // fixed connector lands, while their time is still schedulable.
  if(!columns.has('schedule_revive_v17')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v17 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('content_check_not_set','ai_label_not_set','schedule_retry','schedule_unavailable'))`)
      .run(Date.now()+15*60_000);}catch{/* a fresh DB has no such jobs */}
  }
  // One-time revive v22 (2026-12-18 night): 3 videos sat unscheduled and
  // no Diana post went out that evening. Hand-overs that burned their
  // budget under the account-lockout/switch faults get a fresh budget;
  // overdue videos parked in review by a PRE-Post failure (label AI,
  // content check, product, upload — Post was never pressed, so nothing
  // can double) go back to scheduled due now and post at once. Uncertain
  // outcomes (publication_uncertain, captcha_after_post, interrupted,
  // revoked) are never revived.
  if(!columns.has('schedule_revive_v22')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v22 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND (COALESCE(no_tiktok_schedule,0)=1 OR id IN (SELECT id FROM direct_job_error WHERE code IN
        ('content_check_not_set','ai_label_not_set','schedule_retry','schedule_unavailable',
         'product_not_found','product_not_attached','product_link_unavailable')))`).run(Date.now()+15*60_000);}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=0, due=?, next_check=0
      WHERE state='review' AND due<=? AND media IS NOT NULL
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('content_check_not_set','ai_label_not_set','schedule_unavailable','product_not_found',
         'product_not_attached','ui_changed_upload','browser_step_failed','post_button_disabled'))`)
      .run(Date.now(), Date.now());}catch{/* fresh DB */}
  }
  if(!columns.has('schedule_attempts')){
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, next_check=0
      WHERE state='scheduled' AND COALESCE(no_tiktok_schedule,0)=1 AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code='schedule_unavailable')`)
      .run(Date.now()+15*60_000);}catch{/* a fresh DB has no such jobs */}
  }
}
function dbWork<T>(work:(db:DatabaseSync)=>T){
  const db=new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec('PRAGMA busy_timeout=3000;');
    ensureDirectJobTables(db);
    return work(db);
  } finally { db.close(); }
}
// Tombstone/held check + the update it guards in ONE write transaction:
// a revocation (workspace tombstone + direct-job park) committing on
// another process either lands before this transaction (and is seen by
// the check) or waits for it (and then parks the job again). Without
// BEGIN IMMEDIATE the check and the update could be split by that commit
// and a revoked post could be revived to scheduled.
function dbWorkTx<T>(work:(db:DatabaseSync)=>T){
  return dbWork(db=>{
    db.exec('BEGIN IMMEDIATE');
    try { const out=work(db); db.exec('COMMIT'); return out; }
    catch(error){ try{db.exec('ROLLBACK');}catch{} throw error; }
  });
}
// A post whose account was revoked must never be revived by retry,
// reschedule, approve, or a schedule move while the tombstone stands.
// The tombstone is read on the same connection as the update, so the
// check and the write cannot be split by a concurrent revocation commit
// landing between them (the revocation's own direct-job update then
// parks the job again). When the workspace cannot be read, a job already
// marked account_slot_revoked still refuses (fail closed); after a
// deliberate re-bind clears the tombstone, retry works again.
function revokedForJob(db:DatabaseSync,row:{account:string;open_id?:string|null;error_code?:string|null;draft_id?:string|null;business_profile_id?:string|null}){
  const state=readWorkspaceSlotState(db);
  // Workspace unreadable is fail-closed, not "no news": without the slot
  // state the job cannot prove its account is still chosen, so claim,
  // retry, reschedule, approve, and finish all refuse/park. Judged from
  // the job's enqueue snapshot (account + business profile), so a deleted
  // or moved draft cannot resurrect a held post.
  const held=tiktokTargetHeldForJob(state,{account:row.account,openId:row.open_id,
    draftId:row.draft_id,businessProfileId:row.business_profile_id});
  if(held)return held==='tiktok_slot_revoked'?'account_slot_revoked':held;
  return false;
}
// Same check, but a momentarily unreadable workspace (DB lock, transient
// storage failure) is told apart from a real hold: a job that has not
// started posting yet is deferred with its reason and retried by itself
// once the workspace reads again, instead of parking in review forever
// for a one-off read failure. In-flight finishes keep the fail-closed
// revokedForJob above (the post may already be live).
export const WORKSPACE_UNREADABLE_RETRY_MS = 60_000;
function heldReasonForJob(db:DatabaseSync,row:{account:string;open_id?:string|null;draft_id?:string|null;business_profile_id?:string|null}){
  const state=readWorkspaceSlotState(db);
  if(!state)return 'workspace_unreadable' as const;
  const held=tiktokTargetHeldForJob(state,{account:row.account,openId:row.open_id,
    draftId:row.draft_id,businessProfileId:row.business_profile_id});
  if(held)return held==='tiktok_slot_revoked'?'account_slot_revoked' as const:held;
  return false;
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
  // Error codes are sanitized on read too: a row written before the safe
  // code shape existed must not hand a stored secret back to the dashboard.
  return dbWork(db=>(db.prepare(`SELECT j.id,j.due,j.state,j.publish_id,j.media IS NOT NULL AS has_media,j.account,j.draft_id,j.business_profile_id,
    e.code AS error_code,e.log_id FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id ORDER BY j.due DESC LIMIT 50`).all() as
    {id:string;due:number;state:string;publish_id:string|null;has_media:number;
      account:string;draft_id:string|null;business_profile_id:string|null;error_code:string|null;log_id:string|null}[])
      .map(row=>({...row,
      // A publish_id written before URL validation (query token and all)
      // is reduced to origin+path on read, never handed back verbatim.
      publish_id:row.publish_id && row.publish_id.startsWith('https://')
        ? sanitizeTikTokPublishUrl(row.publish_id) ?? null : row.publish_id,
      error_code:row.error_code?safeFailCode(row.error_code,'browser_post_failed'):null})));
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
/**
 * Inserts one direct job on an open connection (deliver's final
 * transaction enqueues through here, atomically with its lease/tombstone
 * re-check and the render job's completion). Duplicate id is ignored:
 * the post exists once however often delivery is retried.
 */
export function insertDirectJobRow(db:DatabaseSync,id:string,account:string,caption:string,due:number,duration:number,video:Buffer,draftId?:string,openId?:string,held?:string,businessProfileId?:string){
  const payload=seal(Buffer.from(JSON.stringify({caption,video:video.toString('base64')})));
  const added=db.prepare("INSERT OR IGNORE INTO direct_job(id,account,due,duration,state,media,draft_id,open_id,business_profile_id) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id,account,due,duration,held?'review':'scheduled',payload,draftId??null,openId??null,businessProfileId??null).changes===1;
  if(added&&held)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id,'qc_failed',held.slice(0,600));
  return added;
}
export function enqueueDirectJob(id:string,account:string,caption:string,due:number,duration:number,video:Buffer,draftId?:string,openId?:string,held?:string,businessProfileId?:string){
  return dbWork(db=>insertDirectJobRow(db,id,account,caption,due,duration,video,draftId,openId,held,businessProfileId));
}
// "Setujui & posting" for a video held by its quality check: it is posted at its own time, or now when that has passed.
export function approveHeldPost(draftId:string,now=Date.now()){
  return dbWorkTx(db=>{
    const row=db.prepare(`SELECT j.id,j.due,j.account,j.open_id,j.draft_id,j.business_profile_id,e.code AS error_code FROM direct_job j JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=? AND j.state='review' AND e.code='qc_failed'
      AND j.media IS NOT NULL ORDER BY j.due DESC LIMIT 1`).get(draftId) as {id:string;due:number;account:string;open_id:string|null;draft_id:string|null;business_profile_id:string|null;error_code:string}|undefined;
    if(!row||revokedForJob(db,row))return false;
    db.prepare("UPDATE direct_job SET state='scheduled',due=?,attempts=0,next_check=0 WHERE id=? AND state='review'").run(Math.max(row.due,now),row.id);
    db.prepare('DELETE FROM direct_job_error WHERE id=?').run(row.id);
    return true;
  });
}
export function moveDirectJobSchedule(id:string,due:number){
  return dbWorkTx(db=>{
    const row=db.prepare(`SELECT j.account,j.open_id,j.draft_id,j.business_profile_id,e.code AS error_code FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id
      WHERE j.id=? AND j.state='scheduled'`).get(id) as {account:string;open_id:string|null;draft_id:string|null;business_profile_id:string|null;error_code:string|null}|undefined;
    if(!row||revokedForJob(db,row))return false;
    return db.prepare("UPDATE direct_job SET due=?,state='scheduled',next_check=0 WHERE id=? AND state='scheduled'").run(due,id).changes===1;
  });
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
    WHERE state='scheduled' AND due<=? AND COALESCE(next_check,0)<=? AND account NOT LIKE 'browser:%' ORDER BY due LIMIT 1) RETURNING *`).get(Date.now(), Date.now(), Date.now()) as Job|undefined);
  const job=queued&&process.env.TIKTOK_SANDBOX==='true'?{...queued,due:Date.now()+30_000}:queued;
  if(job&&job!==queued)dbWork(db=>db.prepare("UPDATE direct_job SET due=?,state='scheduled' WHERE id=? AND state='sending'").run(job.due,job.id));
  // Every update after the claim is conditional on the state this worker
  // left the job in. A revocation that parks the job in review
  // (account_slot_revoked) mid-upload therefore wins: later writes change
  // nothing, the error row is not overwritten, and the next send step is
  // not started. A post that physically reached TikTok before the revoke
  // stays in review for the owner to check, never counted as posted here.
  const stillSending=()=>dbWork(db=>!!db.prepare("SELECT 1 FROM direct_job WHERE id=? AND state='sending'").get(job!.id));
  const parkReview=(code:string,detail:string|null)=>{
    dbWork(db=>{
      const changed=db.prepare("UPDATE direct_job SET state='review' WHERE id=? AND state='sending'").run(job!.id).changes===1;
      if(changed)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(job!.id,safeFailCode(code,'publication_uncertain'),detail);
    });
  };
  // Nothing has been sent yet at these checks: a momentarily unreadable
  // workspace defers the job back to scheduled with its reason instead
  // of parking it in review; a real hold still parks.
  const deferUnreadable=()=>dbWork(db=>{
    const changed=db.prepare(`UPDATE direct_job SET state='scheduled', sent_at=NULL, next_check=? WHERE id=? AND state='sending'`)
      .run(Date.now()+WORKSPACE_UNREADABLE_RETRY_MS,job!.id).changes===1;
    if(changed)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(job!.id,'workspace_unreadable',null);
  });
  if(job){
    // Claimed after a revocation the enqueue raced past: never send.
    const revoked=dbWork(db=>heldReasonForJob(db,{account:job.account,open_id:job.open_id,draft_id:job.draft_id,business_profile_id:job.business_profile_id}));
    if(revoked==='workspace_unreadable'){deferUnreadable();return;}
    if(revoked){parkReview(revoked,null);return;}
    try{
      const payload=JSON.parse(unseal(job.media).toString('utf8'));
      const video=Buffer.from(payload.video,'base64');
      // Yellow cart: the profile posts this video through TikTok Shop with its product anchor (published publicly).
      const shop=job.draft_id?await shoppablePlan(job.draft_id,listShopConnections().map(item=>item.openId)):undefined;
      if(!stillSending())return;
      const heldNow=dbWork(db=>heldReasonForJob(db,{account:job.account,open_id:job.open_id,draft_id:job.draft_id,business_profile_id:job.business_profile_id}));
      if(heldNow==='workspace_unreadable'){deferUnreadable();return;}
      if(heldNow){parkReview(heldNow,null);return;}
      // The profile posts with the yellow cart but it cannot be attached: held for the owner (with a notice), never
      // posted without its cart. "Coba posting lagi" after fixing the product (or the TikTok Shop link) posts it.
      if(shop&&'hold' in shop){parkReview(shop.hold,null);return;}
      if(shop){
        const posted=await postShoppableVideo(shop.creator,{video,caption:payload.caption,productId:shop.productId,productName:shop.productName});
        dbWork(db=>db.prepare("UPDATE direct_job SET publish_id=?, state='processing' WHERE id=? AND state='sending'").run(`tts:${shop.creator}:${posted.videoId}`,job.id));
        return;
      }
      const {publishId,uploadUrl}=await initializePrivatePost({accountId:job.account,caption:payload.caption,videoBytes:video.length,durationSeconds:job.duration,openId:job.open_id??undefined});
      // Revoked while TikTok was initializing: the upload itself never starts.
      const recorded=dbWork(db=>db.prepare("UPDATE direct_job SET publish_id=? WHERE id=? AND state='sending'").run(publishId,job.id).changes===1);
      if(!recorded)return;
      const response=await fetch(uploadUrl,{method:'PUT',headers:{'Content-Type':'video/mp4','Content-Length':String(video.length),'Content-Range':`bytes 0-${video.length-1}/${video.length}`},body:new Uint8Array(video),redirect:'error',signal:AbortSignal.timeout(90_000)});
      if(response.status!==201)throw new DirectPostError('upload_http_'+response.status);
      dbWork(db=>db.prepare("UPDATE direct_job SET state='processing' WHERE id=? AND state='sending'").run(job.id));
    }catch(error){
      if(error instanceof TikTokShopError){
        parkReview('shop_'+error.code,error.detail.slice(0,200)||null);
        return;
      }
      const known = error instanceof DirectPostError;
      const code = known ? error.code : error instanceof Error && /^(account_changed|creator_options_changed|publish_scope_required|invalid_video_metadata)$/.test(error.message)
        ? error.message : 'publication_uncertain';
      parkReview(code,known ? error.logId : null);
    }
  }
  const pending=dbWork(db=>db.prepare(`UPDATE direct_job SET next_check=? WHERE id=(SELECT id FROM direct_job
    WHERE state IN ('processing','review','sending') AND publish_id IS NOT NULL AND account NOT LIKE 'browser:%' AND next_check<=? ORDER BY next_check LIMIT 1) RETURNING *`)
    .get(Date.now()+30_000,Date.now()) as Job|undefined);
  if(!pending)return;
  // A status answer resolves a stuck post, but never overwrites a revoke
  // review: that job stays for the owner even when TikTok reports it live.
  const resolvePending=(state:string,code:string|null,detail:string|null)=>{
    // Held/revoked after the send started: the status answer never
    // counts it posted here; it parks in review for the owner to check
    // the account, exactly like a browser finish. A momentarily
    // unreadable workspace resolves nothing and parks nothing: the job
    // keeps its state and the status check retries on its next_check.
    const held=dbWork(db=>heldReasonForJob(db,{account:pending.account,open_id:pending.open_id,draft_id:pending.draft_id,business_profile_id:pending.business_profile_id}));
    if(held==='workspace_unreadable')return;
    if(held){
      dbWork(db=>{
        const changed=db.prepare(`UPDATE direct_job SET state='review' WHERE id=? AND state IN ('processing','sending','review')`).run(pending.id).changes===1;
        if(changed)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(pending.id,held,null);
      });
      return;
    }
    dbWork(db=>{
      const changed=db.prepare(`UPDATE direct_job SET state=? WHERE id=? AND state IN ('processing','sending')
        OR (id=? AND state='review' AND NOT EXISTS (SELECT 1 FROM direct_job_error WHERE id=? AND code IN ('account_slot_revoked','tiktok_no_active_slot','tiktok_slot_revoked')))`)
        .run(state,pending.id,pending.id,pending.id).changes===1;
      if(!changed)return;
      if(code)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(pending.id,safeFailCode(code,'publication_uncertain'),detail);
      else db.prepare('DELETE FROM direct_job_error WHERE id=?').run(pending.id);
      db.exec(`UPDATE direct_job SET media=NULL WHERE id IN (
        SELECT id FROM direct_job WHERE state IN ('PUBLISH_COMPLETE','FAILED') AND media IS NOT NULL
        ORDER BY due DESC, id DESC LIMIT -1 OFFSET 5
      )`);
    });
  };
  // A shoppable video: its result comes from TikTok Shop.
  if(pending.publish_id?.startsWith('tts:')){
    const [,creator,videoId]=pending.publish_id.split(':');
    const status=await shoppableVideoStatus(creator,videoId).catch(()=>'PROCESSING');
    if(status==='SUCCESS')resolvePending('PUBLISH_COMPLETE',null,null);
    else if(status==='FAIL')resolvePending('FAILED','shop_post_failed',null);
    return;
  }
  const account=await tiktokUploadToken('video.publish',pending.open_id??undefined);
  if(account?.accountId!==pending.account)return;
  const response=await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/',{method:'POST',headers:{authorization:'Bearer '+account.token,'content-type':'application/json'},body:JSON.stringify({publish_id:pending.publish_id}),redirect:'error',signal:AbortSignal.timeout(15_000)});
  const {data,error}=await response.json();
  if(response.ok && error?.code==='ok' && ['PUBLISH_COMPLETE','FAILED'].includes(data?.status)){
    if(data.status==='FAILED'){
      const failure = new DirectPostError('tiktok_publication_failed',{code:data.fail_reason,log_id:error.log_id});
      resolvePending('FAILED',failure.code,failure.logId);
    }else resolvePending('PUBLISH_COMPLETE',null,null);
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
// Hand-overs to TikTok's scheduler have their OWN budget: a failure before
// the Schedule step (AI label, product, processing) must not burn it, and
// three selector hiccups on a slow VPS must not permanently disable native
// scheduling for a video whose time is still days away (2026-12-18).
export const SCHEDULE_HANDOVER_ATTEMPTS = 8;
export const scheduleRetryDelayMs = (attempt: number) =>
  Math.min(60, 5 * 2 ** Math.max(0, attempt - 1)) * 60_000;
type BrowserJob = { id: string; account: string; due: number; duration: number; draft_id: string | null; media: Uint8Array; attempts: number };
// TIKTOK SCHEDULES THE POST. A finished video is handed to TikTok Studio's own scheduler as soon as it is ready
// (from SCHEDULE_MIN_LEAD_MS before its time), so the owner sees it in TikTok Studio
// (Postingan > Terjadwal) and TikTok publishes it at that time even when the connector is off. Asiko keeps no copy
// once TikTok has it. TikTok takes times in steps of 5 minutes, at least 15 minutes and at most 10 days ahead.
// A video closer to its time, or one TikTok Studio could not schedule, is posted at its time from the window.
export const SCHEDULE_MIN_LEAD_MS = 15 * 60_000;
export const SCHEDULE_MAX_LEAD_MS = 9 * 86_400_000;
export const TIKTOK_SCHEDULE_STEP_MS = 5 * 60_000;
export const tiktokScheduleTime = (due: number) => Math.ceil(due / TIKTOK_SCHEDULE_STEP_MS) * TIKTOK_SCHEDULE_STEP_MS;
export const tiktokSchedulingOn = () => process.env.ASIKO_TIKTOK_SCHEDULE !== '0';
export function claimBrowserPost(accounts: string[], now = Date.now()) {
  const wantedAll = [...new Set(accounts.filter(id => id.startsWith('browser:')))].slice(0, 20);
  return dbWorkTx(db => {
    // A revoked account is never handed a post, even when the connector
    // still offers its window (the route filters too; this is the lock at
    // the queue itself, for jobs enqueued before the revocation).
    const slotState = readWorkspaceSlotState(db);
    const wanted = slotState
      ? wantedAll.filter(account => !tiktokAccountRevoked(slotState, account))
      : [];
    const lost = db.prepare(`UPDATE direct_job SET state='review' WHERE state='posting' AND next_check<=? AND account LIKE 'browser:%' RETURNING id`).all(now) as { id: string }[];
    for (const { id } of lost) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'browser_post_interrupted', null);
    // A scheduled post whose target is held (slot revoked / deactivated /
    // emptied / deleted without an explicit legacy choice) or whose draft
    // was deleted or moved is parked in review with its reason, never
    // handed to the window: posting it would aim at an account the user
    // stopped choosing. Judged from the job's enqueue snapshot, not the
    // draft's current existence/profile. A workspace that cannot be read
    // right now is different: nothing is handed out (fail-closed), but
    // the job stays scheduled, deferred with its reason
    // (workspace_unreadable) and retried automatically — a transient DB
    // lock must not park a normal legacy post in review forever.
    if (wantedAll.length) {
      const marksAll = wantedAll.map(() => '?').join(',');
      const scheduled = db.prepare(`SELECT id,account,open_id,draft_id,business_profile_id,next_check FROM direct_job
        WHERE state='scheduled' AND account IN (${marksAll})`).all(...wantedAll) as
        { id: string; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null; next_check: number | null }[];
      for (const job of scheduled) {
        const held = heldReasonForJob(db, job);
        if (!held) continue;
        if (held === 'workspace_unreadable') {
          if ((job.next_check ?? 0) <= now) {
            db.prepare(`UPDATE direct_job SET next_check=?
              WHERE id=? AND state='scheduled'`)
              .run(now + WORKSPACE_UNREADABLE_RETRY_MS, job.id);
            db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
              .run(job.id, 'workspace_unreadable', null);
          }
          continue;
        }
        const changed = db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL
          WHERE id=? AND state='scheduled'`).run(job.id).changes === 1;
        if (changed) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
          .run(job.id, held, null);
      }
    }
    if (!wanted.length) return undefined;
    const ready = wanted.filter(account => {
      // Every upload counts, a post or a hand-over to TikTok's scheduler: both are an upload in TikTok Studio.
      const recent = db.prepare(`SELECT COUNT(*) AS n, MAX(COALESCE(handed_at, posted_at)) AS last FROM direct_job WHERE account=? AND COALESCE(handed_at, posted_at)>?`).get(account, now - 86_400_000) as { n: number; last: number | null };
      const busy = db.prepare(`SELECT 1 FROM direct_job WHERE account=? AND state='posting'`).get(account);
      // A finished video is uploaded to TikTok's scheduler immediately,
      // back-to-back with the previous hand-over: no artificial gap waits
      // for the airtime. Daily cap + one-at-a-time lease still apply.
      // The daily cap paces early hand-overs; it must never strand a video
      // whose time has already come (2026-12-18 evening: due, unscheduled,
      // never claimed, no reason shown).
      const overdue = db.prepare(`SELECT 1 FROM direct_job WHERE account=? AND state='scheduled' AND due<=? AND COALESCE(next_check,0)<=?`).get(account, now, now);
      return !busy && (recent.n < browserPostDailyMax() || !!overdue);
    });
    if (!ready.length) return undefined;
    const marks = ready.map(() => '?').join(',');
    // A video whose time has come first; then, earliest first, the videos TikTok can schedule.
    const early = tiktokSchedulingOn() ? 1 : 0;
    const leaseToken = randomBytes(32).toString('base64url');
    const job = db.prepare(`UPDATE direct_job SET state='posting', next_check=?, lease_token=?, attempts=COALESCE(attempts,0)+1 WHERE id=(SELECT id FROM direct_job
      WHERE state='scheduled' AND account IN (${marks}) AND COALESCE(next_check,0)<=? AND (due<=? OR (?=1 AND COALESCE(no_tiktok_schedule,0)=0 AND due>=? AND due<=?))
      ORDER BY (due<=?) DESC, due LIMIT 1) RETURNING id,account,due,duration,draft_id,media,attempts`)
      .get(now + BROWSER_POST_LEASE_MS, leaseToken, ...ready, now, now, early, now + SCHEDULE_MIN_LEAD_MS + 10 * 60_000, now + SCHEDULE_MAX_LEAD_MS, now) as BrowserJob | undefined;
    if (!job) return undefined;
    // A transient-unreadable deferral reason is cleared once the job is
    // really claimed; it must not linger as a stale error while posting.
    db.prepare(`DELETE FROM direct_job_error WHERE id=? AND code='workspace_unreadable'`).run(job.id);
    const payload = JSON.parse(unseal(job.media).toString('utf8')) as { caption: string; video: string };
    // `scheduleAt`: the connector schedules the post in TikTok Studio for this time instead of posting it now.
    // Only hand over when the upload can still finish with TikTok's 15-minute
  // minimum intact; closer than that, post at the due time instead of
  // burning a hand-over attempt on a time TikTok will refuse.
  const scheduleAt = job.due > now + SCHEDULE_MIN_LEAD_MS + 5 * 60_000 ? tiktokScheduleTime(job.due) : undefined;
    // leaseToken exists only in this claim answer: finish_post must present
    // it before the lease (next_check) runs out.
    return { id: job.id, account: job.account, due: job.due, duration: job.duration, draftId: job.draft_id, caption: payload.caption, attempt: job.attempts, leaseToken,
      bytes: Math.floor(payload.video.length * 3 / 4), ...(scheduleAt ? { scheduleAt } : {}) };
  });
}
/**
 * Extends a browser post's lease while the connector is still working on
 * it (a slow TikTok Studio upload must not expire into review, and a
 * finish after expiry is refused). Only the current owner, inside its
 * lease, may extend; an expired or revoked claim stays expired/review.
 */
export function extendBrowserPostLease(id: string, leaseToken?: string | null, now = Date.now()) {
  if (typeof leaseToken !== 'string' || !leaseToken) return false;
  return dbWorkTx(db => {
    const row = db.prepare(`SELECT account,open_id,draft_id,business_profile_id FROM direct_job
      WHERE id=? AND state='posting' AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`)
      .get(id, leaseToken, now) as { account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null } | undefined;
    if (!row) return false;
    // Deactivated/revoked mid-flight (or workspace unreadable): the lease
    // is not extended and the post parks in review, so its late finish
    // is refused instead of counted posted.
    const held = revokedForJob(db, row);
    if (held) {
      db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL WHERE id=? AND state='posting'`).run(id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, held, null);
      return false;
    }
    return db.prepare(`UPDATE direct_job SET next_check=?
      WHERE id=? AND state='posting' AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`)
      .run(now + BROWSER_POST_LEASE_MS, id, leaseToken, now).changes === 1;
  });
}
// The video of a post the connector is working on (only while it holds the claim).
export function browserPostVideo(id: string, leaseToken?: string | null, now = Date.now()) {
  // When the caller presents a lease token, only the current owner inside
  // its lease may download the video. A target held after the claim
  // (slot deactivated/revoked, workspace unreadable) refuses the
  // download too, so the physical post never starts from here.
  const row = dbWork(db => {
    const found = (leaseToken === undefined
      ? db.prepare(`SELECT media,account,open_id,draft_id,business_profile_id FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'`).get(id)
      : db.prepare(`SELECT media,account,open_id,draft_id,business_profile_id FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'
          AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`).get(id, leaseToken ?? '', now)) as
      { media: Uint8Array | null; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null } | undefined;
    return found && !revokedForJob(db, found) ? found : undefined;
  });
  if (!row?.media) return undefined;
  return Buffer.from((JSON.parse(unseal(row.media).toString('utf8')) as { video: string }).video, 'base64');
}
// The draft of a post the connector has claimed (for its cover photo).
export function browserPostDraftId(id: string, leaseToken?: string | null, now = Date.now()) {
  const row = dbWork(db => {
    const found = (leaseToken === undefined
      ? db.prepare(`SELECT draft_id,account,open_id,business_profile_id FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'`).get(id)
      : db.prepare(`SELECT draft_id,account,open_id,business_profile_id FROM direct_job WHERE id=? AND state='posting' AND account LIKE 'browser:%'
          AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`).get(id, leaseToken ?? '', now)) as
      { draft_id: string | null; account: string; open_id: string | null; business_profile_id: string | null } | undefined;
    return found && !revokedForJob(db, found) ? found : undefined;
  });
  return row?.draft_id ?? undefined;
}
// Only the connector that claimed the post, presenting its lease token
// before the lease runs out, may finish it. A finish without a token (an
// older connector), with a previous owner's token, or after expiry is
// refused and changes nothing: the claim sweep then puts the post in
// review instead of the result being taken from whoever asks first. The
// job is taken atomically (posting -> review under the token, token
// cleared) before the outcome below is written, so no second finish can
// also land.
export function finishBrowserPost(id: string, result: { ok: true; url?: string; scheduled?: boolean; aiLabel?: boolean; contentCheck?: boolean } | { ok: false; code: string; retry?: boolean; step?: string; detail?: string }, now = Date.now(), leaseToken?: string | null) {
  if (typeof leaseToken !== 'string' || !leaseToken) return false;
  return dbWorkTx(db => {
    const claimed = db.prepare(`SELECT account,open_id,draft_id,business_profile_id FROM direct_job
      WHERE id=? AND state='posting' AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`)
      .get(id, leaseToken, now) as { account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null } | undefined;
    if (!claimed) return false;
    // The slot was deactivated/revoked (or the workspace became
    // unreadable) after the claim: the finish is refused and the post
    // parks in review. A post that physically reached TikTok meanwhile
    // is for the owner to check; it is never counted posted here, and a
    // retry/schedule-unavailable outcome never re-queues it to the old
    // account.
    const held = revokedForJob(db, claimed);
    if (held) {
      db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL WHERE id=? AND state='posting'`).run(id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, held, null);
      return false;
    }
    const job = db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL
      WHERE id=? AND state='posting' AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?
      RETURNING attempts, due, schedule_attempts`).get(id, leaseToken, now) as { attempts: number | null; due: number; schedule_attempts: number | null } | undefined;
    if (!job) return false;
    // Scheduled in TikTok Studio: TikTok publishes it at that time. Asiko drops its copy of the video.
    if (result.ok && result.scheduled) {
      db.prepare(`UPDATE direct_job SET state='TIKTOK_SCHEDULED', handed_at=?, due=?, publish_id='tiktok-schedule', media=NULL,
        ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END, content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END WHERE id=?`)
        .run(now, tiktokScheduleTime(job.due), result.aiLabel ? 1 : 0, now, result.contentCheck ? 1 : 0, now, id);
      db.prepare('DELETE FROM direct_job_error WHERE id=?').run(id);
      return true;
    }
    // TikTok Studio could not schedule it this time (a changed/slow page, a
    // missing Schedule choice, a field that did not stick): nothing was
    // uploaded, so hand it over again automatically a few times while there
    // is still lead time. Only after those retries does it fall back to
    // posting from the window at its time — one hiccup must not permanently
    // disable TikTok scheduling for this video.
    if (!result.ok && result.code === 'schedule_unavailable') {
      const step = result.step && /^[a-z0-9_]{1,40}$/.test(result.step) ? `tahap ${result.step}` : null;
      const attempts = (job.schedule_attempts ?? 0) + 1;
      if (attempts < SCHEDULE_HANDOVER_ATTEMPTS && job.due > now + SCHEDULE_MIN_LEAD_MS) {
        const retryAt = Math.min(now + scheduleRetryDelayMs(attempts), job.due - SCHEDULE_MIN_LEAD_MS);
        db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=?, attempts=0, next_check=? WHERE id=?`).run(attempts, Math.max(retryAt, now + 2 * 60_000), id);
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'schedule_retry', step);
        return true;
      }
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, schedule_attempts=?, attempts=0, next_check=0 WHERE id=?`).run(attempts, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'schedule_unavailable', step);
      return true;
    }
    if (result.ok) {
      // Only a strict TikTok post URL (origin+path, query/fragment
      // stripped) is stored; anything else keeps the generic marker.
      db.prepare(`UPDATE direct_job SET state='PUBLISH_COMPLETE', posted_at=?, publish_id=?,
        ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END, content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END WHERE id=?`)
        .run(now, sanitizeTikTokPublishUrl(result.url) ?? 'browser', result.aiLabel ? 1 : 0, now, result.contentCheck ? 1 : 0, now, id);
      db.prepare('DELETE FROM direct_job_error WHERE id=?').run(id);
      // Only the newest finished videos are kept, as for the API worker.
      db.exec(`UPDATE direct_job SET media=NULL WHERE id IN (SELECT id FROM direct_job WHERE state IN ('PUBLISH_COMPLETE','FAILED') AND media IS NOT NULL
        ORDER BY due DESC, id DESC LIMIT -1 OFFSET 5)`);
      return true;
    }
    // Safe detail only (step + caption letter counts), kept in the existing
    // detail column so the dashboard can say where the post stopped. The
    // caption text itself is never stored here.
    const detail = typeof result.detail === 'string' && /^tahap [a-z0-9_]{1,40}(: caption terbaca \d+ dari \d+ (?:huruf|karakter))?$/.test(result.detail)
      ? result.detail.slice(0, 120)
      : result.step && /^[a-z0-9_]{1,40}$/.test(result.step) ? `tahap ${result.step}` : null;
    db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
      .run(id, safeFailCode(result.code, 'browser_post_failed'), detail);
    // A hand-over that fails before the Schedule step (label AI, product,
    // processing) keeps its native-schedule chance while lead time and
    // hand-over budget remain; only then is it posted at its time instead.
    if (result.retry && job.due > now + SCHEDULE_MIN_LEAD_MS) {
      const attempts = (job.schedule_attempts ?? 0) + 1;
      if (attempts < SCHEDULE_HANDOVER_ATTEMPTS) {
        const retryAt = Math.min(now + scheduleRetryDelayMs(attempts), job.due - SCHEDULE_MIN_LEAD_MS);
        db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=?, attempts=0, next_check=? WHERE id=?`)
          .run(attempts, Math.max(retryAt, now + 2 * 60_000), id);
        return true;
      }
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, schedule_attempts=?, attempts=0, next_check=0 WHERE id=?`).run(attempts, id);
      return true;
    }
    if (result.retry && job.due > now && (job.attempts ?? 1) >= BROWSER_POST_ATTEMPTS) {
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=0, next_check=0 WHERE id=?`).run(id);
      return true;
    }
    // A pre-Post failure never shifts the airtime and never parks in
    // review: nothing was published, so retrying is safe. Due stays put,
    // next try in 5 minutes (15 after the attempt budget, forever, with
    // the error row naming the step) — a 20.00 slot must not drift to
    // 20.40 then die in review (2026-12-18).
    if (result.retry) {
      const exhausted = (job.attempts ?? 1) >= BROWSER_POST_ATTEMPTS;
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=?, next_check=? WHERE id=?`)
        .run(exhausted ? 0 : job.attempts ?? 1, now + (exhausted ? 15 : 5) * 60_000, id);
    }
    else db.prepare(`UPDATE direct_job SET state='review' WHERE id=?`).run(id);
    return true;
  });
}
/**
 * Revoking a TikTok slot stops its direct posts: scheduled jobs never go
 * out, and a post already in flight (posting/sending/processing) is marked
 * review with its lease token cleared, so its late finish is refused and
 * the result is not counted as posted — the owner checks the account
 * first, because the physical post may already have happened. Nothing
 * already published is touched. Returns how many jobs were stopped.
 */
export function revokeDirectJobsForAccount(accountRef: string, now = Date.now()) {
  if (!accountRef) return 0;
  return dbWorkTx(db => {
    const rows = db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL
      WHERE state IN ('scheduled','posting','sending','processing')
        AND (account=? OR open_id=?)
      RETURNING id`).all(accountRef, accountRef) as { id: string }[];
    for (const { id } of rows)
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'account_slot_revoked', null);
    return rows.length;
  });
}
/**
 * Deactivating (not revoking) the TikTok slot that controlled a profile
 * stops its direct posts the same way: scheduled and in-flight jobs of
 * that profile park in review with their lease cleared, so a late finish
 * is refused and nothing posts to the account the user just stopped
 * choosing. Legacy jobs without a profile snapshot park when they aim at
 * the deactivated slot's account. Returns how many jobs were stopped.
 */
export function holdDirectJobsForProfile(
  businessProfileId: string, accountRef?: string | null,
): number {
  if (!businessProfileId) return 0;
  return dbWorkTx(db => {
    const rows = db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL
      WHERE state IN ('scheduled','posting','sending','processing')
        AND (business_profile_id=?
          OR (business_profile_id IS NULL AND ? IS NOT NULL
            AND (account=? OR open_id=?)))
      RETURNING id`).all(businessProfileId, accountRef ?? null,
        accountRef ?? null, accountRef ?? null) as { id: string }[];
    for (const { id } of rows)
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
        .run(id, 'tiktok_no_active_slot', null);
    return rows.length;
  });
}
// "Coba posting lagi" for a post that stopped: it is posted again at the next run. The owner is asked to check the
// account first (the dashboard says so), because a post interrupted after it was sent may be on TikTok already.
// Works for every way of posting: the connector's Chrome window, TikTok Shop (yellow cart) and the Content Posting API.
// A post stopped by revoking its account is refused here while the
// tombstone stands: only a deliberate re-bind of that account (which
// clears the tombstone) makes "Coba posting lagi" work again.
export function retryPost(draftId: string, now = Date.now()) {
  return dbWorkTx(db => {
    const row = db.prepare(`SELECT j.id, j.account, j.open_id, j.draft_id, j.business_profile_id, e.code AS error_code FROM direct_job j
      LEFT JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=? AND j.state IN ('review','FAILED') AND j.media IS NOT NULL
      ORDER BY j.due DESC LIMIT 1`).get(draftId) as { id: string; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null; error_code: string | null } | undefined;
    if (!row || revokedForJob(db, row)) return false;
    const browser = row.account.startsWith('browser:');
    // An API post starts from scratch: the earlier publish id belongs to the attempt that stopped.
    db.prepare(`UPDATE direct_job SET state='scheduled', due=?, attempts=0, next_check=0${browser ? '' : ', publish_id=NULL, sent_at=NULL'} WHERE id=? AND state IN ('review','FAILED')`).run(now, row.id);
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
  return dbWorkTx(db => {
    const row = db.prepare(`SELECT j.id, j.account, j.open_id, j.draft_id, j.business_profile_id, e.code AS error_code FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=?
      AND j.state IN ('review','FAILED','scheduled') AND j.media IS NOT NULL AND COALESCE(e.code,'')<>'qc_failed' ORDER BY j.due DESC LIMIT 1`).get(draftId) as { id: string; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null; error_code: string | null } | undefined;
    if (!row || revokedForJob(db, row)) return false;
    const browser = row.account.startsWith('browser:');
    db.prepare(`UPDATE direct_job SET state='scheduled', due=?, attempts=0, next_check=0${browser ? '' : ', publish_id=NULL, sent_at=NULL'} WHERE id=? AND state IN ('review','FAILED','scheduled')`).run(due, row.id);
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
