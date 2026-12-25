import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { DirectPostError, initializePrivatePost } from './tiktok-direct-post';
import { tiktokUploadToken } from './tiktok';
import { TikTokShopError, listShopConnections, postShoppableVideo, shoppableVideoStatus } from './tiktok-shop';
import { shoppablePlan } from './production-scheduler';
import { safeFailCode, sanitizeTikTokPublishUrl } from './connector-resources';
import { readWorkspaceSlotState, tiktokAccountRevoked, tiktokTargetHeldForJob } from './revoked-accounts';
import { OVERDUE_GRACE_MS, PROOF_DEADLINE_MS, isOverdue, proofExpired } from './overdue-skip';
export { OVERDUE_GRACE_MS, PROOF_DEADLINE_MS };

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
    'sent_at INTEGER','handed_at INTEGER','no_tiktok_schedule INTEGER DEFAULT 0','lease_token TEXT','business_profile_id TEXT','ai_label_at INTEGER','content_check_at INTEGER','cover_at INTEGER','schedule_attempts INTEGER DEFAULT 0','verify_attempts INTEGER DEFAULT 0','lease_started_at INTEGER','schedule_revive_release INTEGER DEFAULT 0','tiktok_url TEXT','proof_at INTEGER','product_at INTEGER','caption_at INTEGER','account_at INTEGER','expected_username TEXT','expected_product_id TEXT','expected_product_name TEXT','proof_only INTEGER DEFAULT 0','lease_machine TEXT','last_heartbeat_at INTEGER','cooldown_machine TEXT','cooldown_until INTEGER DEFAULT 0','skipped_at INTEGER']){
    if(columns.has(column.split(' ')[0]))continue;
    // Two processes migrating at once: the loser sees "duplicate column".
    try{db.exec('ALTER TABLE direct_job ADD COLUMN '+column);}
    catch(error){if(!/duplicate column/i.test(String((error as Error)?.message??error)))throw error;}
  }
  // Proof migration (2026-12-20): a status label is not proof. Posts that
  // finished without an opened-video link proof (Jas Hujan scheduled then
  // "posted" by the clock, direct posts with publish_id='browser') become
  // proof_pending: a connector opens the matching TikTok video and reads
  // back account/caption/product/AI label. Never a repost from here.
  if(!columns.has('proof_at')){
    try{db.exec(`UPDATE direct_job SET tiktok_url=publish_id
      WHERE publish_id LIKE 'https://www.tiktok.com/@%/video/%'`);}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET state='proof_pending', proof_only=1, next_check=0, verify_attempts=0
      WHERE state='PUBLISH_COMPLETE' AND proof_at IS NULL`).run();
      db.exec(`INSERT OR REPLACE INTO direct_job_error(id,code,log_id)
        SELECT id,'proof_pending',NULL FROM direct_job WHERE state='proof_pending'`);}catch{/* fresh DB */}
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
  // One-time revive v27 (2026-12-19 midday): Mukena/Jas Hujan hand-overs
  // kept failing schedule_date (the date field was not found after
  // choosing Schedule) and burned their budget/backoff on the old field
  // finder. The fixed connector finds the fields by section position,
  // value shape, learned way, or adapt; give those videos a fresh
  // hand-over budget at once while their time is still schedulable.
  if(!columns.has('schedule_revive_v27')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v27 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable'))`)
      .run(Date.now()+25*60_000);}catch{/* fresh DB */}
  }
  // One-time revive v28 (2026-12-19, tes 12.37): Mukena still failed
  // schedule_date under v27 and Jas Hujan's caption arrived 36/361, while
  // Sepatu sat overdue behind them. The connector now re-clicks a Schedule
  // radio that only looked checked, scrolls its section into view, sees
  // plain-div date/time fields, and re-focuses the caption editor per
  // line. Give those videos a fresh budget at once: future slots keep
  // their native-schedule chance, overdue ones post as soon as claimed.
  if(!columns.has('schedule_revive_v28')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v28 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','caption_not_set','ai_label_not_set','content_check_not_set'))`)
      .run(Date.now()+25*60_000);}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET attempts=0, next_check=0
      WHERE state='scheduled' AND due<=? AND media IS NOT NULL`).run(Date.now());}catch{/* fresh DB */}
  }
  // One-time revive v30 (2026-12-19 night): revive v28 ran at web deploy
  // while the connector was still old, so its fresh budget/backoff was
  // burned again before 2026121907 landed; updating the connector then
  // triggered nothing and Sepatu/schedule_date sat unchanged. Fresh
  // budget once more, overdue posts claimable at once, and review-parked
  // PRE-Post schedule failures back to scheduled (Post/Schedule button
  // was never pressed for schedule_date/time/option, so no double post).
  if(!columns.has('schedule_revive_v30')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v30 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','caption_not_set','ai_label_not_set','content_check_not_set')
        OR code LIKE 'ui_changed_schedule%')`)
      .run(Date.now()+25*60_000);}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET attempts=0, next_check=0
      WHERE state='scheduled' AND due<=? AND media IS NOT NULL`).run(Date.now());}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET state='scheduled', attempts=0, next_check=0, due=CASE WHEN due<? THEN ? ELSE due END
      WHERE state='review' AND media IS NOT NULL
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','caption_not_set','ai_label_not_set','content_check_not_set')
        OR code LIKE 'ui_changed_schedule%')`).run(Date.now(), Date.now());}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET verify_attempts=0, next_check=0
      WHERE state='review' AND media IS NOT NULL AND COALESCE(verify_attempts,0)>=6`).run();}catch{/* fresh DB */}
  }
  // One-time revive v31 (2026-12-19 21.30): schedule_date failed at
  // 21.14 and then sat silent -- the hand-over backoff had grown to
  // 40-60 minutes, so nothing visibly moved. The finder is widened
  // again (empty/cursor-pointer fields, attribute-labelled fields) and
  // the backoff is capped at 5 minutes below; give stuck PRE-Post
  // schedule failures a fresh budget claimable at once. Uncertain
  // outcomes are never revived (anti-double-post unchanged).
  if(!columns.has('schedule_revive_v31')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v31 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','ai_label_not_set','content_check_not_set')
        OR code LIKE 'ui_changed_schedule%')`)
      .run(Date.now()+25*60_000);}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET state='scheduled', attempts=0, next_check=0, due=CASE WHEN due<? THEN ? ELSE due END
      WHERE state='review' AND media IS NOT NULL
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','ai_label_not_set','content_check_not_set')
        OR code LIKE 'ui_changed_schedule%')`).run(Date.now(), Date.now());}catch{/* fresh DB */}
  }
  // One-time revive v32 (2026-12-20 audit): schedule_date stopped at
  // Sat 23.22 because (a) ui_changed_schedule_date was not a known fail
  // code, so it was stored as browser_post_failed and no revive/clamp
  // matched it, and (b) the 8-attempt hand-over budget then parked the
  // video in no_tiktok_schedule until its airtime. Fresh budget at once
  // for future slots, overdue posts claimable now; uncertain outcomes
  // are never revived (anti-double-post unchanged).
  if(!columns.has('schedule_revive_v32')){
    try{db.exec('ALTER TABLE direct_job ADD COLUMN schedule_revive_v32 INTEGER DEFAULT 0');}catch{/* raced */}
    try{db.prepare(`UPDATE direct_job SET no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=0
      WHERE state='scheduled' AND due>?
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','ai_label_not_set','content_check_not_set','browser_post_failed')
        OR code LIKE 'ui_changed_schedule%' OR log_id LIKE 'tahap schedule%')`)
      .run(Date.now()+25*60_000);}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET attempts=0, next_check=0
      WHERE state='scheduled' AND due<=? AND media IS NOT NULL`).run(Date.now());}catch{/* fresh DB */}
    try{db.prepare(`UPDATE direct_job SET state='scheduled', attempts=0, next_check=0, due=CASE WHEN due<? THEN ? ELSE due END
      WHERE state='review' AND media IS NOT NULL
      AND id IN (SELECT id FROM direct_job_error WHERE code IN
        ('schedule_retry','schedule_unavailable','ai_label_not_set','content_check_not_set')
        OR code LIKE 'ui_changed_schedule%' OR log_id LIKE 'tahap schedule%')`).run(Date.now(), Date.now());}catch{/* fresh DB */}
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
  return dbWork(db=>(db.prepare(`SELECT j.id,j.due,j.state,j.publish_id,j.media IS NOT NULL AS has_media,j.account,j.draft_id,j.business_profile_id,j.attempts,j.schedule_attempts,j.verify_attempts,j.next_check,
    e.code AS error_code,e.log_id FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id ORDER BY j.due DESC LIMIT 50`).all() as
    {id:string;due:number;state:string;publish_id:string|null;has_media:number;
      account:string;draft_id:string|null;business_profile_id:string|null;attempts:number|null;schedule_attempts:number|null;verify_attempts:number|null;next_check:number|null;error_code:string|null;log_id:string|null}[])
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
export function insertDirectJobRow(db:DatabaseSync,id:string,account:string,caption:string,due:number,duration:number,video:Buffer,draftId?:string,openId?:string,held?:string,businessProfileId?:string,cover?:Buffer){
  // Cover final brief terkunci (krem arch dari frame hasil video, sama
  // dengan thumbnail 0,1 detik di awal video) ikut tersimpan agar
  // post-cover TikTok memakai gambar yang sama persis.
  const payload=seal(Buffer.from(JSON.stringify({caption,video:video.toString('base64'),
    ...(cover?.length?{cover:cover.toString('base64'),coverSource:'locked-brief'}:{})})));
  const added=db.prepare("INSERT OR IGNORE INTO direct_job(id,account,due,duration,state,media,draft_id,open_id,business_profile_id) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id,account,due,duration,held?'review':'scheduled',payload,draftId??null,openId??null,businessProfileId??null).changes===1;
  if(added&&held)db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id,'qc_failed',held.slice(0,600));
  return added;
}
export function enqueueDirectJob(id:string,account:string,caption:string,due:number,duration:number,video:Buffer,draftId?:string,openId?:string,held?:string,businessProfileId?:string,cover?:Buffer){
  return dbWork(db=>insertDirectJobRow(db,id,account,caption,due,duration,video,draftId,openId,held,businessProfileId,cover));
}
// Cover final tersimpan untuk job ini (brief terkunci), bila ada. Lease dan
// revoked-account check tetap di browserPostDraftId pada route post-cover.
export function directJobCover(id:string){
  const row=dbWork(db=>db.prepare('SELECT media FROM direct_job WHERE id=?').get(id));
  if (!row?.media) return undefined;
  const payload=JSON.parse(unseal(row.media as Uint8Array).toString('utf8'));
  return payload.cover ? { bytes: Buffer.from(payload.cover,'base64'), mime: 'image/jpeg', source: 'locked-brief' as const } : undefined;
}
// "Setujui & posting" for a video held by its quality check: it is posted at its own time, or now when that has passed.
export function approveHeldPost(draftId:string,now=Date.now()){
  return dbWorkTx(db=>{
    const row=db.prepare(`SELECT j.id,j.due,j.account,j.open_id,j.draft_id,j.business_profile_id,e.code AS error_code FROM direct_job j JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=? AND j.state IN ('review','skipped') AND e.code IN ('qc_failed','skipped_overdue')
      AND j.media IS NOT NULL ORDER BY j.due DESC LIMIT 1`).get(draftId) as {id:string;due:number;account:string;open_id:string|null;draft_id:string|null;business_profile_id:string|null;error_code:string}|undefined;
    if(!row||revokedForJob(db,row))return false;
    db.prepare("UPDATE direct_job SET state='scheduled',due=?,attempts=0,next_check=0,skipped_at=NULL WHERE id=? AND state IN ('review','skipped')").run(Math.max(row.due,now),row.id);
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
  try { skipOverdueDirectJobs(); } catch { /* claim guard below */ }
  sweepStuckPosts();
  const queued=dbWork(db=>db.prepare(`UPDATE direct_job SET state='sending', sent_at=? WHERE id=(SELECT id FROM direct_job
    WHERE state='scheduled' AND due<=? AND due>=? AND COALESCE(next_check,0)<=? AND account NOT LIKE 'browser:%' ORDER BY due LIMIT 1) RETURNING *`).get(Date.now(), Date.now(), Date.now() - OVERDUE_GRACE_MS, Date.now()) as Job|undefined);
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
      const changed=db.prepare(`UPDATE direct_job SET state=?, proof_only=CASE WHEN ?='proof_pending' THEN 1 ELSE proof_only END, next_check=CASE WHEN ?='proof_pending' THEN 0 ELSE next_check END WHERE id=? AND state IN ('processing','sending')
        OR (id=? AND state='review' AND NOT EXISTS (SELECT 1 FROM direct_job_error WHERE id=? AND code IN ('account_slot_revoked','tiktok_no_active_slot','tiktok_slot_revoked')))`)
        .run(state,state,state,pending.id,pending.id,pending.id).changes===1;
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
    if(status==='SUCCESS')resolvePending('proof_pending','proof_pending',null);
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
    }else resolvePending('proof_pending','proof_pending',null);
  }
}

// ---- Posting through a connector's Chrome window (accounts in lib/browser-tiktok) ----
// A video for a browser account waits here until its time; the connector serving that account claims it, downloads
// the video, posts it in TikTok Studio and reports back. Nothing is posted twice by itself: a claim that is never
// reported (connector restarted halfway) ends as "review", because TikTok may already have published it.
export const BROWSER_POST_LEASE_MS = 25 * 60_000;
// A heartbeat must not hold an account forever: a hung TikTok Studio
// step (2026-12-19: upload stopped at Add product links) kept extending
// its lease every 30 s, and the per-account busy check then starved
// every later post of that account — Sepatu's retry never even claimed.
// Extensions stop at this cap from the claim; the lease then expires,
// the post goes to review, and TikTok is verified before any repost.
export const BROWSER_POST_LEASE_MAX_MS = 45 * 60_000;
export const VERIFY_LEASE_MAX_MS = 15 * 60_000;
// A claim whose connector stopped heartbeating (restart, self-update,
// hung process) must not hold the account until the lease cap: heartbeat
// every 30 s, so 3 silent minutes = the machine is gone. Expiry goes to
// review + verify (never a blind repost), and that machine is cooled
// down for this job so the other machine gets the verify/retry first
// (2026-12-20 Gamis/Sepatu: Desktop lama memenangkan claim berulang).
export const LEASE_HEARTBEAT_STALE_MS = 3 * 60_000;
export const LEASE_MACHINE_COOLDOWN_MS = 10 * 60_000;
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
// Capped at 5 minutes: a PRE-Post schedule_date failure must visibly
// move again within minutes, not sit silent for 40-60 minutes while
// its slot approaches (21.14 failure, still nothing at 21.30).
export const scheduleRetryDelayMs = (attempt: number) =>
  Math.min(5, 2 + Math.max(0, attempt - 1)) * 60_000;
// AUTO-RETRY (2026-12-19): a finished video must never wait for the owner
// to press "Coba posting lagi"/"Jadwalkan ulang". Failures that certainly
// happened BEFORE Post/Schedule was pressed retry by themselves with
// backoff, however the connector labelled them (product steps used to
// report retry:false and park in review). Outcomes that may already be
// live on TikTok are NOT reposted blind: the connector first checks
// TikTok Studio (verify claim below); only a check that stays inconclusive
// for the whole verify budget escalates to the owner.
export const PRE_POST_AUTO_RETRY_CODES = new Set([
  'product_link_unavailable','product_not_found','product_not_attached','ui_changed_product_next',
  'tiktok_login_required','captcha','caption_not_set','post_button_disabled','browser_step_failed','post_timeout',
  'chrome_unreachable','cdp_unreachable','tiktok_window_missing','video_unavailable',
  'ai_label_not_set','content_check_not_set','cover_not_set']);
export const UNCERTAIN_POST_CODES = new Set([
  'browser_post_interrupted','publication_uncertain','captcha_after_post','rate_limited','post_status_unknown']);
export const VERIFY_ATTEMPTS = 6;
export const verifyRetryDelayMs = (attempt: number) =>
  Math.min(60, 5 * 2 ** Math.max(0, attempt - 1)) * 60_000;
export const postRetryDelayMs = (attempt: number) =>
  Math.min(60, 5 * 2 ** Math.max(0, attempt - 1)) * 60_000;
// Review codes that are a deliberate owner decision, never auto-verified
// or auto-retried: visual QC hold, yellow-cart configuration, revoked or
// deactivated TikTok slot. Everything else parked in review is checked
// against TikTok first (verify), then retried by itself when absent.
export const OWNER_ONLY_POST_CODES = new Set([
  'qc_failed','cart_unavailable','shop_creator_disconnected',
  'account_slot_revoked','tiktok_no_active_slot','tiktok_slot_revoked']);
type BrowserJob = { id: string; account: string; due: number; duration: number; draft_id: string | null; media: Uint8Array; attempts: number };
// TIKTOK SCHEDULES THE POST. A finished video is handed to TikTok Studio's own scheduler as soon as it is ready
// (from SCHEDULE_MIN_LEAD_MS before its time), so the owner sees it in TikTok Studio
// (Postingan > Terjadwal) and TikTok publishes it at that time even when the connector is off. Asiko keeps no copy
// once TikTok has it. TikTok takes times in steps of 5 minutes, at least 15 minutes and at most 10 days ahead.
// A video closer to its time, or one TikTok Studio could not schedule, is posted at its time from the window.
export const SCHEDULE_MIN_LEAD_MS = 15 * 60_000;
// A hand-over is only claimed with this much lead (upload + product +
// labels + the schedule fields must finish inside TikTok's 15-minute
// minimum), so a retry must be due by due-SCHEDULE_CLAIM_LEAD_MS or it
// can never be claimed as a hand-over at all.
// Aligned with the scheduleAt threshold (due-20m): a 25-minute claim
// lead left a dead gap (due-25m..due) where a slot was claimable neither
// as native hand-over nor as post-now (2026-12-20 Gamis 15.00 at 14.41).
export const SCHEDULE_CLAIM_LEAD_MS = SCHEDULE_MIN_LEAD_MS + 5 * 60_000;
export const SCHEDULE_MAX_LEAD_MS = 9 * 86_400_000;
export const TIKTOK_SCHEDULE_STEP_MS = 5 * 60_000;
export const tiktokScheduleTime = (due: number) => Math.ceil(due / TIKTOK_SCHEDULE_STEP_MS) * TIKTOK_SCHEDULE_STEP_MS;
export const tiktokSchedulingOn = () => process.env.ASIKO_TIKTOK_SCHEDULE !== '0';
/**
 * Expires browser-post leases whose connector stopped reporting (restart,
 * self-update, hung Studio step). This MUST run on the server's own clock
 * (scheduler tick, connector report, dashboard read), never only inside
 * claimBrowserPost: the claim that would sweep is exactly the one that
 * cannot happen while the account's only window is held, in maintenance,
 * controlled from Layar, or stuck inside the orphaned post itself — so
 * Mukena sat "Sedang diposting" for an hour, Sepatu/Jas Hujan queued
 * behind the per-account busy check, and no Diana video went out
 * (2026-12-19). The total lease cap is enforced here too, so a heartbeat
 * that kept extending next_check past the cap cannot hold the account.
 * An expired post goes to review as interrupted and is verified against
 * TikTok before any repost (anti-double-post unchanged).
 */
const leaseExpiredSql = (state: string, capMs: number) => `UPDATE direct_job
  SET state='review', lease_token=NULL, next_check=?,
    cooldown_machine=lease_machine,
    cooldown_until=CASE WHEN lease_machine IS NOT NULL THEN ? ELSE COALESCE(cooldown_until,0) END,
    lease_machine=NULL
  WHERE state='${state}' AND account LIKE 'browser:%'
    AND (next_check<=? OR (lease_started_at IS NOT NULL AND lease_started_at+${capMs}<=?)
      OR (last_heartbeat_at IS NOT NULL AND last_heartbeat_at+${LEASE_HEARTBEAT_STALE_MS}<=?))
  RETURNING id`;

/**
 * SKIP OVERDUE (2026-12-20 19.30): a post whose airtime passed by more
 * than the grace is terminal 'skipped' — the system never retries it
 * again; only the owner's manual retry/reschedule revives it (media is
 * kept for that). In-flight leases are not pulled. What may already be
 * live (native-scheduled, proof_pending, uncertain review) is never
 * skipped into a repost: proof/verify keeps resolving read-only until
 * the 24h proof deadline, then terminal proof_unverified /
 * verify_unverified — still never a blind repost.
 */
export function skipOverdueDirectJobs(now = Date.now()): number {
  return dbWorkTx(db => {
    const uncertain = [...UNCERTAIN_POST_CODES, 'browser_post_interrupted', 'ui_changed_post', 'ui_changed_confirm'];
    const rows = db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, lease_token=NULL, next_check=0
      WHERE due<? AND (
        (state IN ('scheduled','FAILED') AND handed_at IS NULL AND COALESCE(publish_id,'')<>'tiktok-schedule')
        OR (state='review' AND handed_at IS NULL AND COALESCE(publish_id,'')<>'tiktok-schedule'
          AND COALESCE(proof_only,0)=0
          AND id NOT IN (SELECT id FROM direct_job_error WHERE code IN (${uncertain.map(() => '?').join(',')})))
      ) RETURNING id`).all(now, now - OVERDUE_GRACE_MS, ...uncertain) as { id: string }[];
    for (const { id } of rows)
      // A QC hold keeps its reason (owner approve/regenerate decides);
      // everything else is labelled skipped_overdue.
      db.prepare(`INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET code='skipped_overdue' WHERE direct_job_error.code<>'qc_failed'`).run(id, 'skipped_overdue', null);
    const proof = db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, lease_token=NULL, next_check=0
      WHERE state='proof_pending' AND due<? RETURNING id`).all(now, now - PROOF_DEADLINE_MS) as { id: string }[];
    for (const { id } of proof)
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_unverified', null);
    const verify = db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, lease_token=NULL, next_check=0
      WHERE state='review' AND due<? AND id IN (SELECT id FROM direct_job_error WHERE code IN (${uncertain.map(() => '?').join(',')}))
      RETURNING id`).all(now, now - PROOF_DEADLINE_MS, ...uncertain) as { id: string }[];
    for (const { id } of verify)
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'verify_unverified', null);
    return rows.length + proof.length + verify.length;
  });
}

export function sweepExpiredBrowserPosts(now = Date.now()): number {
  return dbWorkTx(db => {
    const lost = db.prepare(leaseExpiredSql('posting', BROWSER_POST_LEASE_MAX_MS))
      .all(now + 2 * 60_000, now + LEASE_MACHINE_COOLDOWN_MS, now, now, now) as { id: string }[];
    for (const { id } of lost)
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'browser_post_interrupted', null);
    // An expired VERIFY returns to proof_pending when it was proof-only:
    // review would re-enter the uncertain path and could requeue a live
    // video; proof-only must never repost.
    const verifying = db.prepare(`UPDATE direct_job
      SET state=CASE WHEN COALESCE(proof_only,0)=1 THEN 'proof_pending' ELSE 'review' END,
        lease_token=NULL, next_check=?,
        cooldown_machine=lease_machine,
        cooldown_until=CASE WHEN lease_machine IS NOT NULL THEN ? ELSE COALESCE(cooldown_until,0) END,
        lease_machine=NULL
      WHERE state='verifying' AND account LIKE 'browser:%'
        AND (next_check<=? OR (lease_started_at IS NOT NULL AND lease_started_at+${VERIFY_LEASE_MAX_MS}<=?)
          OR (last_heartbeat_at IS NOT NULL AND last_heartbeat_at+${LEASE_HEARTBEAT_STALE_MS}<=?))
      RETURNING id`).all(now + verifyRetryDelayMs(2), now + LEASE_MACHINE_COOLDOWN_MS, now, now, now) as { id: string }[];
    return lost.length + verifying.length;
  });
}
export function claimBrowserPost(accounts: string[], now = Date.now(), options?: { verify?: boolean; connectorRelease?: number; machine?: string }) {
  const wantedAll = [...new Set(accounts.filter(id => id.startsWith('browser:')))].slice(0, 20);
  try { skipOverdueDirectJobs(now); } catch { /* claim guards below still refuse overdue */ }
  return dbWorkTx(db => {
    // A revoked account is never handed a post, even when the connector
    // still offers its window (the route filters too; this is the lock at
    // the queue itself, for jobs enqueued before the revocation).
    const slotState = readWorkspaceSlotState(db);
    const wanted = slotState
      ? wantedAll.filter(account => !tiktokAccountRevoked(slotState, account))
      : [];
    // Same sweep as sweepExpiredBrowserPosts (inlined: already in a
    // transaction), including heartbeat-stale expiry and machine cooldown.
    const lost = db.prepare(leaseExpiredSql('posting', BROWSER_POST_LEASE_MAX_MS))
      .all(now + 2 * 60_000, now + LEASE_MACHINE_COOLDOWN_MS, now, now, now) as { id: string }[];
    for (const { id } of lost) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'browser_post_interrupted', null);
    db.prepare(`UPDATE direct_job
      SET state=CASE WHEN COALESCE(proof_only,0)=1 THEN 'proof_pending' ELSE 'review' END,
        lease_token=NULL, next_check=?,
        cooldown_machine=lease_machine,
        cooldown_until=CASE WHEN lease_machine IS NOT NULL THEN ? ELSE COALESCE(cooldown_until,0) END,
        lease_machine=NULL
      WHERE state='verifying' AND account LIKE 'browser:%'
        AND (next_check<=? OR (lease_started_at IS NOT NULL AND lease_started_at+${VERIFY_LEASE_MAX_MS}<=?)
          OR (last_heartbeat_at IS NOT NULL AND last_heartbeat_at+${LEASE_HEARTBEAT_STALE_MS}<=?))`)
      .run(now + verifyRetryDelayMs(2), now + LEASE_MACHINE_COOLDOWN_MS, now, now, now);
    // Videos parked in review by an older connector for a PRE-Post failure
    // (product steps, login, captcha, UI change) go back to the queue by
    // themselves: Post was never pressed, so nothing can double, and the
    // owner must not have to press "Coba posting lagi" (2026-12-19).
    if (wantedAll.length) {
      const marksRevive = wantedAll.map(() => '?').join(',');
      const codes = [...PRE_POST_AUTO_RETRY_CODES, 'schedule_retry', 'schedule_unavailable'];
      db.prepare(`UPDATE direct_job SET state='scheduled', attempts=0, next_check=?, due=CASE WHEN due<? THEN ? ELSE due END
        WHERE state='review' AND media IS NOT NULL AND account IN (${marksRevive})
        AND id IN (SELECT id FROM direct_job_error WHERE (code IN (${codes.map(() => '?').join(',')})
          OR (code LIKE 'ui_changed_%' AND code NOT IN ('ui_changed_post','ui_changed_confirm'))))`)
        .run(now, now, now, ...wantedAll, ...codes);
      // Overdue + PRE-Post error: a long backoff (exhausted cycle = 60m)
      // must not strand a video whose time already passed; Post was never
      // pressed, so claiming now cannot double-post.
      db.prepare(`UPDATE direct_job SET next_check=?
        WHERE state='scheduled' AND due<=? AND media IS NOT NULL AND account IN (${marksRevive})
        AND COALESCE(next_check,0)>?
        AND id IN (SELECT id FROM direct_job_error WHERE (code IN (${codes.map(() => '?').join(',')})
          OR (code LIKE 'ui_changed_%' AND code NOT IN ('ui_changed_post','ui_changed_confirm'))))`)
        .run(now, now - 15 * 60_000, now, ...wantedAll, ...codes);
    }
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
    // A future hand-over parked by an old long backoff (schedule_date
    // failed, next try up to an hour away) becomes claimable now: the
    // failure was PRE-Post, the slot is still schedulable, and the
    // hand-over budget still bounds total tries.
    if (wantedAll.length) {
      const marksClamp = wantedAll.map(() => '?').join(',');
      db.prepare(`UPDATE direct_job SET next_check=?
        WHERE state='scheduled' AND media IS NOT NULL AND account IN (${marksClamp})
        AND COALESCE(no_tiktok_schedule,0)=0 AND due>? AND COALESCE(next_check,0)>?
        AND COALESCE(schedule_attempts,0)<?
        AND id IN (SELECT id FROM direct_job_error WHERE code IN ('schedule_retry','schedule_unavailable')
          OR code LIKE 'ui_changed_schedule%')`)
        .run(now, ...wantedAll, now + SCHEDULE_CLAIM_LEAD_MS, now + 5 * 60_000, SCHEDULE_HANDOVER_ATTEMPTS);
    }
    // Revive bound to the connector release that actually claims: a web
    // deploy before the connector update cannot burn the fresh budget,
    // and an old connector never consumes it. Once per release per job.
    const connectorRelease = options?.connectorRelease ?? 0;
    if (wanted.length && connectorRelease >= 2026122001) {
      const marksRelease = wanted.map(() => '?').join(',');
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=0,
        attempts=0, next_check=?, schedule_revive_release=?
        WHERE account IN (${marksRelease}) AND media IS NOT NULL AND state='scheduled'
        AND due>? AND COALESCE(schedule_revive_release,0)<?
        AND id IN (SELECT id FROM direct_job_error WHERE code IN ('schedule_retry','schedule_unavailable')
          OR code LIKE 'ui_changed_schedule%' OR log_id LIKE 'tahap schedule%')`)
        .run(now, connectorRelease, ...wanted, now + SCHEDULE_CLAIM_LEAD_MS, connectorRelease);
    }
    // A TikTok-scheduled post past airtime is NOT posted by the clock: it
    // becomes proof_pending until the public video link is opened and
    // account/caption/product/AI label are read back (2026-12-20).
    if (wanted.length) {
      const marksProof = wanted.map(() => '?').join(',');
      const dueScheduled = db.prepare(`UPDATE direct_job SET state='proof_pending', proof_only=1, verify_attempts=0, next_check=?
        WHERE state='TIKTOK_SCHEDULED' AND account IN (${marksProof}) AND due<=? RETURNING id`)
        .all(now, ...wanted, now - 2 * 60_000) as { id: string }[];
      for (const { id } of dueScheduled)
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_pending', null);
    }
    if (!wanted.length) return undefined;
    const ready = wanted.filter(account => {
      // Every upload counts, a post or a hand-over to TikTok's scheduler: both are an upload in TikTok Studio.
      const recent = db.prepare(`SELECT COUNT(*) AS n, MAX(COALESCE(handed_at, posted_at)) AS last FROM direct_job WHERE account=? AND COALESCE(handed_at, posted_at)>?`).get(account, now - 86_400_000) as { n: number; last: number | null };
      const busy = db.prepare(`SELECT 1 FROM direct_job WHERE account=? AND state IN ('posting','verifying')`).get(account);
      // A finished video is uploaded to TikTok's scheduler immediately,
      // back-to-back with the previous hand-over: no artificial gap waits
      // for the airtime. Daily cap + one-at-a-time lease still apply.
      // The daily cap paces early hand-overs; it must never strand a video
      // whose time has already come (2026-12-18 evening: due, unscheduled,
      // never claimed, no reason shown).
      const overdue = db.prepare(`SELECT 1 FROM direct_job WHERE account=? AND state='scheduled' AND due<=? AND COALESCE(next_check,0)<=?`).get(account, now, now);
      // Proof resolution is not an upload: the daily cap must never block
      // it, and proof_pending has no attempt hard-stop (a live video's
      // link proof retries hourly until it lands, never reposts).
      const verifyWaiting = options?.verify
        ? db.prepare(`SELECT 1 FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id
            WHERE j.account=? AND ((j.state='review' AND j.media IS NOT NULL AND COALESCE(j.verify_attempts,0)<?) OR j.state='proof_pending') AND COALESCE(j.next_check,0)<=?
            AND COALESCE(e.code,'') NOT IN (${[...OWNER_ONLY_POST_CODES].map(() => '?').join(',')})`)
            .get(account, VERIFY_ATTEMPTS, now, ...OWNER_ONLY_POST_CODES)
        : undefined;
      // A hand-over due within the hour also outranks the pacing cap:
      // missing its native-schedule lead strands the slot entirely.
      const handoverSoon = db.prepare(`SELECT 1 FROM direct_job WHERE account=? AND state='scheduled'
        AND COALESCE(no_tiktok_schedule,0)=0 AND due>? AND due<=? AND COALESCE(next_check,0)<=?`)
        .get(account, now, now + 60 * 60_000, now);
      // A hand-over retry after a PRE-Post failure (product search /
      // schedule_date UI change) is not new volume: the daily pacing cap
      // must not strand it unclaimed while the panel promises a retry
      // time (2026-12-25, 8 belum terjadwal tahap schedule_date).
      const retryWaiting = db.prepare(`SELECT 1 FROM direct_job j
        JOIN direct_job_error e ON e.id=j.id
        WHERE j.account=? AND j.state='scheduled' AND COALESCE(j.next_check,0)<=?
        AND j.due>? AND (e.code LIKE 'ui_changed_%' OR e.code IN ('schedule_retry','schedule_unavailable','browser_post_interrupted'))
        AND e.code NOT IN ('ui_changed_post','ui_changed_confirm') LIMIT 1`).get(account, now, now);
      return !busy && (recent.n < browserPostDailyMax() || !!overdue || !!verifyWaiting || !!handoverSoon || !!retryWaiting);
    });
    if (!ready.length) return undefined;
    const marks = ready.map(() => '?').join(',');
    const leaseToken = randomBytes(32).toString('base64url');
    const machine = typeof options?.machine === 'string' && options.machine ? options.machine : null;
    const notCooled = machine
      ? `AND NOT (cooldown_machine=? AND COALESCE(cooldown_until,0)>?)` : '';
    const coolParams = machine ? [machine, now] : [];
    const claimScheduled = (where: string, params: (string | number)[]) => db.prepare(`UPDATE direct_job SET state='posting', next_check=?, lease_token=?, lease_started_at=?, lease_machine=?, last_heartbeat_at=?, attempts=COALESCE(attempts,0)+1, ai_label_at=NULL, content_check_at=NULL, cover_at=NULL, proof_at=NULL, proof_only=0 WHERE id=(SELECT id FROM direct_job
      WHERE state='scheduled' AND account IN (${marks}) AND COALESCE(next_check,0)<=? ${notCooled} AND (${where})
      ORDER BY COALESCE(next_check,0), due LIMIT 1) RETURNING id,account,due,duration,draft_id,media,attempts`)
      .get(now + BROWSER_POST_LEASE_MS, leaseToken, now, machine, now, ...ready, now, ...coolParams, ...params) as BrowserJob | undefined;
    // Verify/proof claim, shared by the proof-first and review passes.
    // Read-only verify ignores the machine cooldown: the machine that
    // restarted mid-post is exactly the one that must check TikTok before
    // any repost, and the panel's next-try time (next_check) must be the
    // time the claim really happens (2026-12-25 Mukena 09.57 lewat).
    // Only a connector that declares verify capability is handed this; an
    // old connector would download and post it again blind. Proof jobs
    // additionally require a proof-capable release (>=2026122002): an old
    // connector cannot open-verify the link and would only burn attempts.
    const proofReleaseOk = (options?.connectorRelease ?? 0) >= 2026122002;
    const claimVerify = (proofPass: boolean) => {
      if (!options?.verify) return undefined;
      if (proofPass && !proofReleaseOk) return undefined;
      const candidate = db.prepare(`SELECT j.id,j.account,j.open_id,j.draft_id,j.business_profile_id,j.state,j.proof_only,
          j.expected_username,j.expected_product_id,j.expected_product_name
        FROM direct_job j LEFT JOIN direct_job_error e ON e.id=j.id
        WHERE ${proofPass
          ? `j.state='proof_pending'`
          : `(j.state='review' AND j.media IS NOT NULL AND COALESCE(j.verify_attempts,0)<${VERIFY_ATTEMPTS})`}
        AND j.account IN (${marks})
        AND COALESCE(j.next_check,0)<=?
        AND COALESCE(e.code,'') NOT IN (${[...OWNER_ONLY_POST_CODES].map(() => '?').join(',')})
        ORDER BY j.due LIMIT 1`).get(...ready, now, ...OWNER_ONLY_POST_CODES) as
        { id: string; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null;
          state: string; proof_only: number | null; expected_username: string | null; expected_product_id: string | null; expected_product_name: string | null } | undefined;
      if (!candidate || heldReasonForJob(db, candidate)) return undefined;
      const verifyJob = db.prepare(`UPDATE direct_job SET state='verifying', next_check=?, lease_token=?, lease_started_at=?,
        lease_machine=?, last_heartbeat_at=?,
        verify_attempts=COALESCE(verify_attempts,0)+1 WHERE id=? AND state IN ('review','proof_pending')
        RETURNING id,account,due,duration,draft_id,media,verify_attempts`)
        .get(now + BROWSER_POST_LEASE_MS, leaseToken, now, machine, now, candidate.id) as
        (BrowserJob & { verify_attempts: number }) | undefined;
      if (!verifyJob) return undefined;
      const payload = verifyJob.media ? JSON.parse(unseal(verifyJob.media).toString('utf8')) as { caption: string; video: string } : { caption: '' };
      return { id: verifyJob.id, account: verifyJob.account, due: verifyJob.due, duration: verifyJob.duration,
        draftId: verifyJob.draft_id, caption: payload.caption, attempt: verifyJob.verify_attempts, leaseToken,
        bytes: 0, verify: true as const, proofOnly: !!candidate.proof_only || candidate.state === 'proof_pending',
        expectedUsername: candidate.expected_username ?? undefined,
        expectedProduct: candidate.expected_product_id || candidate.expected_product_name
          ? { id: candidate.expected_product_id ?? undefined, name: candidate.expected_product_name ?? undefined } : undefined,
        scheduleAt: undefined };
    };
    // A video whose time has come first (a missed Sepatu posts as soon as
    // its backoff ends, never waits for a reschedule click).
    let job = claimScheduled('due<=? AND due>=?', [now, now - OVERDUE_GRACE_MS]);
    // Oldest held job first: a review/proof job whose slot is earlier
    // than every claimable future hand-over must not starve behind the
    // hand-over backlog. Live 2026-12-25: Mukena verify sat at 0/6 for
    // hours while claim kept picking future schedule_date hand-overs
    // that failed at the same product step, so the self-healing post
    // that would fix the panel never ran on the held job. A hand-over
    // due sooner than the held job still wins (its lead time ticks).
    if (!job && options?.verify) {
      const held = db.prepare(`SELECT MIN(j.due) AS due FROM direct_job j
        LEFT JOIN direct_job_error e ON e.id=j.id
        WHERE j.account IN (${marks}) AND COALESCE(j.next_check,0)<=?
        AND ((j.state='proof_pending')
          OR (j.state='review' AND j.media IS NOT NULL AND COALESCE(j.verify_attempts,0)<${VERIFY_ATTEMPTS}))
        AND COALESCE(e.code,'') NOT IN (${[...OWNER_ONLY_POST_CODES].map(() => '?').join(',')})`)
        .get(...ready, now, ...OWNER_ONLY_POST_CODES) as { due: number | null };
      const handover = tiktokSchedulingOn() ? db.prepare(`SELECT MIN(due) AS due FROM direct_job
        WHERE state='scheduled' AND account IN (${marks}) AND COALESCE(next_check,0)<=?
        AND COALESCE(no_tiktok_schedule,0)=0 AND due>=? AND due<=?`)
        .get(...ready, now, now + SCHEDULE_CLAIM_LEAD_MS, now + SCHEDULE_MAX_LEAD_MS) as { due: number | null }
        : { due: null };
      if (held.due != null && (handover.due == null || held.due <= handover.due)) {
        const proof = claimVerify(true); if (proof) return proof;
        const verify = claimVerify(false); if (verify) return verify;
      }
    }
    // Then, earliest first, the videos TikTok can schedule ahead.
    if (!job && tiktokSchedulingOn())
      job = claimScheduled('COALESCE(no_tiktok_schedule,0)=0 AND due>=? AND due<=?',
        [now + SCHEDULE_CLAIM_LEAD_MS, now + SCHEDULE_MAX_LEAD_MS]);
    if (!job) { const proof = claimVerify(true); if (proof) return proof; }
    if (!job) { const verify = claimVerify(false); if (verify) return verify; }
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
    const row = db.prepare(`SELECT account,open_id,draft_id,business_profile_id,state,lease_started_at FROM direct_job
      WHERE id=? AND state IN ('posting','verifying') AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`)
      .get(id, leaseToken, now) as { account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null; state: string; lease_started_at: number | null } | undefined;
    if (!row) return false;
    // Total lease cap (see BROWSER_POST_LEASE_MAX_MS): a legacy claim
    // without a start stamp starts its cap at the first extension.
    const startedAt = row.lease_started_at ?? now;
    const deadline = startedAt + (row.state === 'verifying' ? VERIFY_LEASE_MAX_MS : BROWSER_POST_LEASE_MAX_MS);
    if (now >= deadline) return false;
    // Deactivated/revoked mid-flight (or workspace unreadable): the lease
    // is not extended and the post parks in review, so its late finish
    // is refused instead of counted posted.
    const held = revokedForJob(db, row);
    if (held) {
      db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL WHERE id=? AND state IN ('posting','verifying')`).run(id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, held, null);
      return false;
    }
    return db.prepare(`UPDATE direct_job SET next_check=?, last_heartbeat_at=?, lease_started_at=COALESCE(lease_started_at,?)
      WHERE id=? AND state IN ('posting','verifying') AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`)
      .run(Math.min(now + BROWSER_POST_LEASE_MS, deadline), now, startedAt, id, leaseToken, now).changes === 1;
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
// Cover final brief terkunci hanya untuk connector pemilik lease posting
// ini (gerbang yang sama dengan browserPostDraftId: state posting, akun
// browser, lease cocok, akun tidak revoked).
export function browserPostCover(id: string, leaseToken?: string | null, now = Date.now()) {
  return browserPostDraftId(id, leaseToken, now) ? directJobCover(id) : undefined;
}
// Only the connector that claimed the post, presenting its lease token
// before the lease runs out, may finish it. A finish without a token (an
// older connector), with a previous owner's token, or after expiry is
// refused and changes nothing: the claim sweep then puts the post in
// review instead of the result being taken from whoever asks first. The
// job is taken atomically (posting -> review under the token, token
// cleared) before the outcome below is written, so no second finish can
// also land.
export function finishBrowserPost(id: string, result: { ok: true; url?: string; scheduled?: boolean; aiLabel?: boolean; contentCheck?: boolean; coverVerified?: boolean; productVerified?: boolean; proof?: PostProof } | { ok: false; code: string; retry?: boolean; step?: string; detail?: string; aiLabel?: boolean; contentCheck?: boolean; coverVerified?: boolean; productVerified?: boolean; proof?: PostProof }, now = Date.now(), leaseToken?: string | null) {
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
      RETURNING attempts, due, schedule_attempts, expected_username, expected_product_id, expected_product_name`).get(id, leaseToken, now) as { attempts: number | null; due: number; schedule_attempts: number | null; expected_username: string | null; expected_product_id: string | null; expected_product_name: string | null } | undefined;
    if (!job) return false;
    // Proof is kept on failure too (switches verified ON before a later
    // step failed); the dashboard shows it instead of claiming nothing.
    if (!result.ok && result.proof) storeProof(db, id, result.proof, now);
    if (!result.ok && (result.aiLabel || result.contentCheck || result.coverVerified))
      db.prepare(`UPDATE direct_job SET ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END,
        content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END,
        cover_at=CASE WHEN ? THEN ? ELSE cover_at END WHERE id=?`)
        .run(result.aiLabel ? 1 : 0, now, result.contentCheck ? 1 : 0, now, result.coverVerified ? 1 : 0, now, id);
    // Scheduled in TikTok Studio: TikTok publishes it at that time. The
    // media copy is KEPT until the opened-video link proof lands after
    // airtime (proof_pending claim), so an absent proof can be decided
    // safely and the caption expectation survives.
    if (result.ok && result.scheduled) {
      if (result.proof) storeProof(db, id, result.proof, now);
      db.prepare(`UPDATE direct_job SET state='TIKTOK_SCHEDULED', handed_at=?, due=?, publish_id='tiktok-schedule',
        ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END, content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END, cover_at=CASE WHEN ? THEN ? ELSE cover_at END,
        product_at=CASE WHEN ? THEN ? ELSE product_at END WHERE id=?`)
        .run(now, tiktokScheduleTime(job.due), result.aiLabel ? 1 : 0, now, result.contentCheck ? 1 : 0, now, result.coverVerified ? 1 : 0, now,
          result.productVerified || result.proof?.productVerified ? 1 : 0, now, id);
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
      if (attempts < SCHEDULE_HANDOVER_ATTEMPTS && job.due > now + SCHEDULE_CLAIM_LEAD_MS) {
        const retryAt = Math.min(now + scheduleRetryDelayMs(attempts), job.due - SCHEDULE_CLAIM_LEAD_MS - 5 * 60_000);
        db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=?, attempts=0, next_check=? WHERE id=?`).run(attempts, Math.min(Math.max(retryAt, now + 30_000), job.due - SCHEDULE_CLAIM_LEAD_MS), id);
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'schedule_retry', step);
        return true;
      }
      // Budget exhausted but lead time remains: do NOT park silently
      // until airtime (schedule_date sat 23.22 -> 08.31). Start a fresh
      // cycle after a longer pause; the finder/adapt may have learned
      // by then, and the dashboard timestamp keeps moving honestly.
      if (job.due > now + SCHEDULE_CLAIM_LEAD_MS + 15 * 60_000) {
        db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=? WHERE id=?`)
          .run(Math.min(now + 15 * 60_000, job.due - SCHEDULE_CLAIM_LEAD_MS), id);
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'schedule_retry', step);
        return true;
      }
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, schedule_attempts=?, attempts=0, next_check=0 WHERE id=?`).run(attempts, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'schedule_unavailable', step);
      return true;
    }
    if (result.ok) {
      // Posted is only complete with opened-video proof: link on the
      // expected account, caption/product/AI label read back. Without it
      // (old connector, proof step unreadable) the job is proof_pending —
      // a connector opens the video and proves it; never a repost.
      const proof = { ...result.proof, url: result.proof?.url ?? result.url,
        productVerified: result.proof?.productVerified ?? result.productVerified };
      const url = storeProof(db, id, proof, now);
      const expected = { username: job.expected_username ?? (claimed.account.startsWith('browser:') ? claimed.account.slice(8) : null),
        productId: job.expected_product_id, productName: job.expected_product_name };
      if (!result.aiLabel || !result.contentCheck || !postProofComplete(proof, expected)) {
        db.prepare(`UPDATE direct_job SET state='proof_pending', proof_only=1, posted_at=COALESCE(posted_at,?), publish_id=COALESCE(?,publish_id),
          verify_attempts=0, next_check=?,
          ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END, content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END, cover_at=CASE WHEN ? THEN ? ELSE cover_at END WHERE id=?`)
          .run(now, url ?? null, now + 2 * 60_000, result.aiLabel ? 1 : 0, now, result.contentCheck ? 1 : 0, now, result.coverVerified ? 1 : 0, now, id);
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_pending', null);
        return true;
      }
      db.prepare(`UPDATE direct_job SET state='PUBLISH_COMPLETE', posted_at=?, publish_id=?, tiktok_url=?, proof_at=?, proof_only=0,
        ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END, content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END, cover_at=CASE WHEN ? THEN ? ELSE cover_at END WHERE id=?`)
        .run(now, url!, url!, now, result.aiLabel ? 1 : 0, now, result.contentCheck ? 1 : 0, now, result.coverVerified ? 1 : 0, now, id);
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
      : typeof result.detail === 'string' && /^tahap [a-z0-9_]{1,40}: [^\n]{0,560}tampilan terlihat — [^\n]{0,560}$/.test(result.detail)
        // Visible UI words only (masked in-page and again in the worker);
        // mask once more server-side before it is stored/shown.
        ? result.detail.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]').replace(/\d{9,}/g, '[angka]').slice(0, 640)
        : result.step && /^[a-z0-9_]{1,40}$/.test(result.step) ? `tahap ${result.step}` : null;
    db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
      .run(id, safeFailCode(result.code, 'browser_post_failed'), detail);
    // Pre-Post failures retry by themselves even when an older connector
    // labelled them retry:false (product steps did): Post was never
    // pressed, so a retry cannot double-post.
    // ui_changed at the Post/confirm step and a browser failure there may
    // already have published: those verify in Studio, never retry blind.
    const postStep = result.step === 'post' || result.step === 'confirm'
      || result.code === 'ui_changed_post' || result.code === 'ui_changed_confirm';
    const effectiveRetry = !postStep && (!!result.retry || PRE_POST_AUTO_RETRY_CODES.has(result.code)
      || result.code.startsWith('ui_changed_'));
    // A hand-over that fails before the Schedule step (label AI, product,
    // processing) keeps its native-schedule chance while lead time and
    // hand-over budget remain; only then is it posted at its time instead.
    if (effectiveRetry && job.due > now + SCHEDULE_CLAIM_LEAD_MS) {
      // Only a failure AT the schedule step burns the native-schedule
      // budget; caption/product/label failures retry without disabling it.
      // A UI change anywhere in the hand-over also burns budget: the page
      // itself moved, so retrying the hand-over forever would loop; after
      // the budget it posts at its time. Caption/product/label codes do not.
      const atSchedule = (result.step ?? '').startsWith('schedule') || result.code.startsWith('ui_changed_');
      const attempts = atSchedule ? (job.schedule_attempts ?? 0) + 1 : (job.schedule_attempts ?? 0);
      if (attempts < SCHEDULE_HANDOVER_ATTEMPTS) {
        const retryAt = Math.min(now + scheduleRetryDelayMs(attempts), job.due - SCHEDULE_CLAIM_LEAD_MS - 5 * 60_000);
        db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=?, attempts=0, next_check=? WHERE id=?`)
          .run(attempts, Math.min(Math.max(retryAt, now + 30_000), job.due - SCHEDULE_CLAIM_LEAD_MS), id);
        return true;
      }
      if (job.due > now + SCHEDULE_CLAIM_LEAD_MS + 15 * 60_000) {
        db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=0, schedule_attempts=0, attempts=0, next_check=? WHERE id=?`)
          .run(Math.min(now + 15 * 60_000, job.due - SCHEDULE_CLAIM_LEAD_MS), id);
        return true;
      }
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, schedule_attempts=?, attempts=0, next_check=0 WHERE id=?`).run(attempts, id);
      return true;
    }
    if (effectiveRetry && job.due > now && (job.attempts ?? 1) >= BROWSER_POST_ATTEMPTS) {
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=0, next_check=0 WHERE id=?`).run(id);
      return true;
    }
    // A pre-Post failure never shifts the airtime and never parks in
    // review: nothing was published, so retrying is safe. Due stays put,
    // next try in 5 minutes (15 after the attempt budget, forever, with
    // the error row naming the step) — a 20.00 slot must not drift to
    // 20.40 then die in review (2026-12-18).
    if (effectiveRetry && isOverdue(job.due, now)) {
      // Terlewat: di-skip, bukan retry selamanya. Hanya retry manual
      // owner yang menghidupkan lagi (media dipertahankan).
      db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, next_check=0 WHERE id=?`).run(now, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'skipped_overdue', detail);
    }
    else if (effectiveRetry) {
      // Inside the grace: bounded tries with backoff; the sweep above
      // terminals it once the grace passes.
      const exhausted = (job.attempts ?? 1) >= BROWSER_POST_ATTEMPTS;
      db.prepare(`UPDATE direct_job SET state='scheduled', no_tiktok_schedule=1, attempts=?, next_check=? WHERE id=?`)
        .run(exhausted ? 0 : job.attempts ?? 1,
          now + (exhausted ? 60 * 60_000 : postRetryDelayMs(job.attempts ?? 1)), id);
    }
    else {
      // Uncertain (or unknown) outcome: park briefly, then the connector
      // verifies against TikTok Studio before any repost (verify claim).
      // Only an inconclusive verify budget escalates to the owner.
      db.prepare(`UPDATE direct_job SET state='review', verify_attempts=0, next_check=? WHERE id=?`)
        .run(now + 2 * 60_000, id);
    }
    return true;
  });
}
export type PostProof = { url?: string; accountVerified?: boolean; captionVerified?: boolean;
  productVerified?: boolean; aiLabelVerified?: boolean; contentCheckVerified?: boolean };
/** Server-side proof gate: opened-video link on the expected account with
 * caption, product/yellow basket (when expected) and AI label read back. */
export function postProofComplete(proof: PostProof | undefined, expected: { username?: string | null; productId?: string | null; productName?: string | null }) {
  const url = sanitizeTikTokPublishUrl(proof?.url);
  if (!url || !proof?.accountVerified || !proof.captionVerified || !proof.aiLabelVerified) return false;
  const account = /^https:\/\/www\.tiktok\.com\/@([\w.]+)\/video\/\d+$/.exec(url)?.[1];
  if (!account) return false;
  if (expected.username && account.toLowerCase() !== expected.username.toLowerCase()) return false;
  if ((expected.productId || expected.productName) && !proof.productVerified) return false;
  return true;
}
/** Snapshot what this post must prove, recorded at claim time from the
 * posting plan (account + yellow-cart product), so proof is judged against
 * what was actually posted, not a later workspace edit. */
export function recordPostExpectation(id: string, expected: { username?: string; productId?: string; productName?: string }) {
  return dbWork(db => db.prepare(`UPDATE direct_job SET expected_username=COALESCE(?,expected_username),
    expected_product_id=COALESCE(?,expected_product_id), expected_product_name=COALESCE(?,expected_product_name)
    WHERE id=?`).run(expected.username ?? null, expected.productId ?? null, expected.productName ?? null, id).changes === 1);
}
function storeProof(db: DatabaseSync, id: string, proof: PostProof | undefined, now: number) {
  const url = sanitizeTikTokPublishUrl(proof?.url);
  // Proof read back from the opened video also stamps the AI-label and
  // content-check columns: legacy proof_pending rows had them NULL, and
  // the finish gate required them, so even perfect proof could never
  // complete (Sepatu/Jas Hujan, 2026-12-20).
  db.prepare(`UPDATE direct_job SET tiktok_url=COALESCE(?,tiktok_url),
    account_at=CASE WHEN ? THEN ? ELSE account_at END,
    caption_at=CASE WHEN ? THEN ? ELSE caption_at END,
    product_at=CASE WHEN ? THEN ? ELSE product_at END,
    ai_label_at=CASE WHEN ? THEN ? ELSE ai_label_at END,
    content_check_at=CASE WHEN ? THEN ? ELSE content_check_at END WHERE id=?`)
    .run(url ?? null, proof?.accountVerified ? 1 : 0, now, proof?.captionVerified ? 1 : 0, now,
      proof?.productVerified ? 1 : 0, now, proof?.aiLabelVerified ? 1 : 0, now,
      proof?.contentCheckVerified ? 1 : 0, now, id);
  return url;
}
/**
 * The connector checked TikTok Studio for a post whose outcome was
 * uncertain (anti-double-post): found_posted / found_scheduled settle it
 * without a repost, absent requeues it by itself, unknown backs off and
 * checks again. Only the lease owner inside its lease may report.
 */
export type VerifyOutcome = 'found_posted' | 'found_scheduled' | 'absent' | 'unknown';
export function finishBrowserVerify(id: string, outcome: VerifyOutcome, url?: string, now = Date.now(), leaseToken?: string | null, proof?: PostProof) {
  if (typeof leaseToken !== 'string' || !leaseToken) return false;
  return dbWorkTx(db => {
    const claimed = db.prepare(`SELECT account,open_id,draft_id,business_profile_id FROM direct_job
      WHERE id=? AND state='verifying' AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?`)
      .get(id, leaseToken, now) as { account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null } | undefined;
    if (!claimed) return false;
    const held = revokedForJob(db, claimed);
    if (held) {
      db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL WHERE id=? AND state='verifying'`).run(id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, held, null);
      return false;
    }
    const job = db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL
      WHERE id=? AND state='verifying' AND account LIKE 'browser:%'
        AND lease_token IS NOT NULL AND lease_token=? AND next_check>?
      RETURNING due, verify_attempts, proof_only, expected_username, expected_product_id, expected_product_name, ai_label_at, content_check_at`).get(id, leaseToken, now) as
      { due: number; verify_attempts: number | null; proof_only: number | null; expected_username: string | null; expected_product_id: string | null; expected_product_name: string | null; ai_label_at: number | null; content_check_at: number | null } | undefined;
    if (!job) return false;
    const proofOnly = !!job.proof_only;
    if (proof) storeProof(db, id, { ...proof, url: proof.url ?? url }, now);
    if (outcome === 'found_posted') {
      const fullProof = { ...proof, url: proof?.url ?? url };
      const expected = { username: job.expected_username ?? (claimed.account.startsWith('browser:') ? claimed.account.slice(8) : null),
        productId: job.expected_product_id, productName: job.expected_product_name };
      // AI label may be proven by the opened page itself. Content check
      // is an upload-time gate (the poster refuses Post/Schedule until
      // the switch reads ON); it cannot be re-read from a live video, so
      // for an already-live proof-only job the recorded stamp OR a
      // Studio read-back counts — requiring the column alone made legacy
      // proof impossible. New posts keep the strict finishBrowserPost
      // gate (aiLabel + contentCheck + proof) unchanged.
      const aiOk = !!job.ai_label_at || !!fullProof.aiLabelVerified;
      const checkOk = !!job.content_check_at || !!fullProof.contentCheckVerified || proofOnly;
      if (!aiOk || !checkOk || !postProofComplete(fullProof, expected)) {
        // Found in a list is not proof: keep resolving the opened link,
        // never repost and never call it complete. Partial proof is
        // progress: reset the attempt counter so proof never hard-stops.
        db.prepare(`UPDATE direct_job SET state='proof_pending', proof_only=1, verify_attempts=0, next_check=? WHERE id=?`)
          .run(now + verifyRetryDelayMs(job.verify_attempts ?? 1), id);
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_pending', null);
        return true;
      }
      const clean = sanitizeTikTokPublishUrl(fullProof.url)!;
      db.prepare(`UPDATE direct_job SET state='PUBLISH_COMPLETE', posted_at=COALESCE(posted_at,?), publish_id=?, tiktok_url=?, proof_at=?, proof_only=0 WHERE id=?`)
        .run(now, clean, clean, now, id);
      db.prepare('DELETE FROM direct_job_error WHERE id=?').run(id);
      return true;
    }
    if (outcome === 'found_scheduled') {
      if (proofOnly) {
        db.prepare(`UPDATE direct_job SET state='proof_pending', verify_attempts=0, next_check=? WHERE id=?`)
          .run(now + verifyRetryDelayMs(job.verify_attempts ?? 1), id);
        db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_pending', null);
        return true;
      }
      db.prepare(`UPDATE direct_job SET state='TIKTOK_SCHEDULED', handed_at=?, publish_id='tiktok-schedule' WHERE id=?`)
        .run(now, id);
      db.prepare('DELETE FROM direct_job_error WHERE id=?').run(id);
      return true;
    }
    if (outcome === 'absent' && proofOnly && proofExpired(job.due, now)) {
      db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, next_check=0 WHERE id=?`).run(now, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_unverified', null);
      return true;
    }
    if (outcome === 'absent' && proofOnly) {
      // A proof-only job may already be live (media may be gone): absent
      // from one list read never authorizes a repost.
      db.prepare(`UPDATE direct_job SET state='proof_pending', verify_attempts=0, next_check=? WHERE id=?`)
        .run(now + 60 * 60_000, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_missing', null);
      return true;
    }
    if (outcome === 'absent' && isOverdue(job.due, now)) {
      // Proven not on TikTok but the slot is missed: skip, do not repost.
      // Manual owner retry revives it.
      db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, next_check=0 WHERE id=?`).run(now, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'skipped_overdue', null);
      return true;
    }
    if (outcome === 'absent') {
      // Proven not on TikTok: post it again by itself. A future slot keeps
      // its native-schedule chance; a slot inside grace posts at once.
      const future = job.due > now + SCHEDULE_MIN_LEAD_MS + 5 * 60_000;
      db.prepare(`UPDATE direct_job SET state='scheduled', attempts=0, verify_attempts=0,
        no_tiktok_schedule=?, due=?, next_check=? WHERE id=?`)
        .run(future ? 0 : 1, future ? job.due : now, now + 60_000, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
        .run(id, 'verify_absent_retry', null);
      return true;
    }
    // Unknown: back off (5/10/20/40/60 minutes) and check again; after
    // VERIFY_ATTEMPTS inconclusive checks the job stays in review and the
    // dashboard escalates it to the owner — the only owner escalation.
    const attempts = job.verify_attempts ?? 1;
    if (proofOnly && proofExpired(job.due, now)) {
      db.prepare(`UPDATE direct_job SET state='skipped', skipped_at=?, next_check=0 WHERE id=?`).run(now, id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_unverified', null);
      return true;
    }
    if (proofOnly) {
      db.prepare(`UPDATE direct_job SET state='proof_pending', verify_attempts=CASE WHEN ? THEN 0 ELSE verify_attempts END, next_check=? WHERE id=?`)
        .run(attempts >= VERIFY_ATTEMPTS ? 1 : 0, now + (attempts >= VERIFY_ATTEMPTS ? 60 * 60_000 : verifyRetryDelayMs(attempts)), id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id, 'proof_pending', null);
      return true;
    }
    db.prepare(`UPDATE direct_job SET state='review', next_check=? WHERE id=?`)
      .run(now + verifyRetryDelayMs(attempts), id);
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
      LEFT JOIN direct_job_error e ON e.id=j.id WHERE j.draft_id=? AND j.state IN ('review','FAILED','skipped') AND j.media IS NOT NULL
      ORDER BY j.due DESC LIMIT 1`).get(draftId) as { id: string; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null; error_code: string | null } | undefined;
    if (!row || revokedForJob(db, row)) return false;
    const browser = row.account.startsWith('browser:');
    // Manual retry of an unverified/uncertain skip verifies TikTok first:
    // found -> complete with link, absent -> only then post. Never blind.
    if (browser && (row.error_code === 'proof_unverified' || row.error_code === 'verify_unverified')) {
      db.prepare(`UPDATE direct_job SET state='proof_pending', proof_only=1, skipped_at=NULL, verify_attempts=0, next_check=0 WHERE id=?`).run(row.id);
      db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(row.id, 'proof_pending', null);
      return true;
    }
    // An API post starts from scratch: the earlier publish id belongs to the attempt that stopped.
    db.prepare(`UPDATE direct_job SET state='scheduled', due=?, attempts=0, next_check=0, skipped_at=NULL${browser ? '' : ', publish_id=NULL, sent_at=NULL'} WHERE id=? AND state IN ('review','FAILED','skipped')`).run(now, row.id);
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
      AND j.state IN ('review','FAILED','scheduled','skipped') AND j.media IS NOT NULL AND COALESCE(e.code,'') NOT IN ('qc_failed','proof_unverified','verify_unverified') ORDER BY j.due DESC LIMIT 1`).get(draftId) as { id: string; account: string; open_id: string | null; draft_id: string | null; business_profile_id: string | null; error_code: string | null } | undefined;
    if (!row || revokedForJob(db, row)) return false;
    const browser = row.account.startsWith('browser:');
    db.prepare(`UPDATE direct_job SET state='scheduled', due=?, attempts=0, next_check=0, skipped_at=NULL${browser ? '' : ', publish_id=NULL, sent_at=NULL'} WHERE id=? AND state IN ('review','FAILED','scheduled','skipped')`).run(due, row.id);
    db.prepare('DELETE FROM direct_job_error WHERE id=?').run(row.id);
    return true;
  });
}
// Drafts whose video is finished but not posted (stopped, or still waiting after its time), however old.
export function unpostedDraftIds(now = Date.now()) {
  try {
    return new Set(dbWork(db => (db.prepare(`SELECT draft_id FROM direct_job WHERE draft_id IS NOT NULL
      AND ((media IS NOT NULL AND (state IN ('review','FAILED') OR (state='scheduled' AND due < ?)))
        OR state='proof_pending' OR (state='verifying' AND COALESCE(proof_only,0)=1) OR (state='TIKTOK_SCHEDULED' AND due < ?)
        OR (state='PUBLISH_COMPLETE' AND proof_at IS NOT NULL))`).all(now, now) as { draft_id: string }[]).map(row => row.draft_id)));
  } catch { return new Set<string>(); }
}
