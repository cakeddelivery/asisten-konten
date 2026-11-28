import * as webpush from 'web-push';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type Subscription = {endpoint:string; keys:{p256dh:string; auth:string}};
function db<T>(work:(d:DatabaseSync)=>T):T {
  const path=process.env.ASKO_DB_PATH; if(!path||!isAbsolute(path)) throw Error('Absolute database path required');
  const d=new DatabaseSync(path); try { d.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS push_subscription(endpoint TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at INTEGER NOT NULL)'); return work(d); } finally { d.close(); }
}
function configured(){ const pub=process.env.ASKO_VAPID_PUBLIC_KEY, priv=process.env.ASKO_VAPID_PRIVATE_KEY, subject=process.env.ASKO_VAPID_SUBJECT; if(!pub||!priv||!subject)return false; webpush.setVapidDetails(subject,pub,priv); return true; }
export function pushPublicKey(){ return process.env.ASKO_VAPID_PUBLIC_KEY ?? null; }
export function savePushSubscription(value:Subscription){ db(d=>d.prepare('INSERT OR REPLACE INTO push_subscription VALUES(?,?,?)').run(value.endpoint,JSON.stringify(value),Date.now())); }
export function removePushSubscription(endpoint:string){ db(d=>d.prepare('DELETE FROM push_subscription WHERE endpoint=?').run(endpoint)); }
export async function notifyPush(title:string,body:string,tag='asko'){
  if(!configured()) return {sent:0,configured:false};
  const rows=db(d=>d.prepare('SELECT endpoint,payload FROM push_subscription').all() as {endpoint:string;payload:string}[]); let sent=0;
  for(const row of rows){ try { await webpush.sendNotification(JSON.parse(row.payload),JSON.stringify({title,body,tag})); sent++; } catch(error) { if((error as {statusCode?:number}).statusCode===404||(error as {statusCode?:number}).statusCode===410) removePushSubscription(row.endpoint); } }
  return {sent,configured:true};
}