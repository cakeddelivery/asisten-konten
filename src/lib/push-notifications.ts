import * as webpush from 'web-push';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seal, unseal } from './gemini';

// PUSH NOTIFICATIONS to the owner's phone and PC (the installed Asiko app or the browser). The keys that sign them
// (VAPID) come from the environment when set there; otherwise the server makes a pair once and keeps it, sealed
// with the storage key, so push works after a deploy without any extra setting.
type Subscription = {endpoint:string; keys:{p256dh:string; auth:string}};
function db<T>(work:(d:DatabaseSync)=>T):T {
  const path=process.env.ASKO_DB_PATH; if(!path||!isAbsolute(path)) throw Error('Absolute database path required');
  const d=new DatabaseSync(path);
  try {
    d.exec(`PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS push_subscription(endpoint TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS push_key(id INTEGER PRIMARY KEY CHECK(id=1), public_key TEXT NOT NULL, private_key BLOB NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS push_notified(key TEXT PRIMARY KEY, sent_at INTEGER NOT NULL, count INTEGER NOT NULL)`);
    return work(d);
  } finally { d.close(); }
}
function keys(): { publicKey: string; privateKey: string } | undefined {
  const pub = process.env.ASKO_VAPID_PUBLIC_KEY, priv = process.env.ASKO_VAPID_PRIVATE_KEY;
  if (pub && priv) return { publicKey: pub, privateKey: priv };
  if (!process.env.ASKO_STORAGE_KEY) return undefined;
  return db(d => {
    const row = d.prepare('SELECT public_key, private_key FROM push_key WHERE id=1').get() as { public_key: string; private_key: Uint8Array } | undefined;
    if (row) return { publicKey: row.public_key, privateKey: unseal(row.private_key).toString('utf8') };
    const made = webpush.generateVAPIDKeys();
    d.prepare('INSERT OR IGNORE INTO push_key VALUES(1,?,?,?)').run(made.publicKey, seal(Buffer.from(made.privateKey, 'utf8')), Date.now());
    const kept = d.prepare('SELECT public_key, private_key FROM push_key WHERE id=1').get() as { public_key: string; private_key: Uint8Array };
    return { publicKey: kept.public_key, privateKey: unseal(kept.private_key).toString('utf8') };
  });
}
function configured() {
  const pair = keys();
  // The sender's contact: an https origin is valid for VAPID (a mailto: address is not needed).
  // (On a local http test server the origin is not valid, so a placeholder address is used there.)
  const origin = process.env.ASKO_PRIVATE_ORIGIN ?? '';
  const subject = process.env.ASKO_VAPID_SUBJECT || (origin.startsWith('https://') ? origin : 'mailto:asiko@localhost');
  if (!pair) return false;
  webpush.setVapidDetails(subject, pair.publicKey, pair.privateKey);
  return true;
}
export function pushPublicKey(){ try { return keys()?.publicKey ?? null; } catch { return null; } }
export function savePushSubscription(value:Subscription){ db(d=>d.prepare('INSERT OR REPLACE INTO push_subscription VALUES(?,?,?)').run(value.endpoint,JSON.stringify(value),Date.now())); }
export function removePushSubscription(endpoint:string){ db(d=>d.prepare('DELETE FROM push_subscription WHERE endpoint=?').run(endpoint)); }
export function pushSubscriptionCount(){ return db(d=>(d.prepare('SELECT COUNT(*) AS n FROM push_subscription').get() as {n:number}).n); }
// `url`: the page the notification opens when tapped (the dashboard by default).
export async function notifyPush(title:string,body:string,tag='asko',url='/dashboard'){
  if(!configured()) return {sent:0,configured:false};
  const rows=db(d=>d.prepare('SELECT endpoint,payload FROM push_subscription').all() as {endpoint:string;payload:string}[]); let sent=0;
  for(const row of rows){ try { await webpush.sendNotification(JSON.parse(row.payload),JSON.stringify({title,body,tag,url}),{TTL:24*3600}); sent++; } catch(error) { if((error as {statusCode?:number}).statusCode===404||(error as {statusCode?:number}).statusCode===410) removePushSubscription(row.endpoint); } }
  return {sent,configured:true};
}
// When a notification about one thing (a key) was last sent, so a check that runs every minute does not repeat it.
export function lastNotified(key:string){ return db(d=>d.prepare('SELECT sent_at,count FROM push_notified WHERE key=?').get(key) as {sent_at:number;count:number}|undefined); }
export function markNotified(key:string,now=Date.now()){ db(d=>d.prepare('INSERT INTO push_notified VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET sent_at=excluded.sent_at, count=count+1').run(key,now)); }
export function forgetNotified(keep:string[]){ db(d=>{ const rows=d.prepare('SELECT key FROM push_notified').all() as {key:string}[]; for(const row of rows) if(!keep.includes(row.key)) d.prepare('DELETE FROM push_notified WHERE key=?').run(row.key); }); }
