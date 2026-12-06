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
    // Per device: a readable name ("HP Android · Chrome") and how the last notification went.
    const columns = (d.prepare('PRAGMA table_info(push_subscription)').all() as { name: string }[]).map(row => row.name);
    if (!columns.includes('device')) d.exec("ALTER TABLE push_subscription ADD COLUMN device TEXT NOT NULL DEFAULT ''");
    if (!columns.includes('last_status')) d.exec("ALTER TABLE push_subscription ADD COLUMN last_status TEXT NOT NULL DEFAULT ''");
    if (!columns.includes('last_at')) d.exec('ALTER TABLE push_subscription ADD COLUMN last_at INTEGER NOT NULL DEFAULT 0');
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
// A short, readable name for a device from its browser's user agent, so the owner can tell the phone from the PC.
export function deviceName(userAgent:string){
  const ua=userAgent||'';
  const system=/iphone/i.test(ua)?'iPhone':/ipad/i.test(ua)?'iPad':/android/i.test(ua)?(/mobile/i.test(ua)?'HP Android':'Tablet Android'):/windows/i.test(ua)?'PC Windows':/mac os/i.test(ua)?'Mac':/linux/i.test(ua)?'PC Linux':'Perangkat';
  const browser=/edg\//i.test(ua)?'Edge':/samsungbrowser/i.test(ua)?'Samsung Internet':/opr\//i.test(ua)?'Opera':/firefox|fxios/i.test(ua)?'Firefox':/crios|chrome/i.test(ua)?'Chrome':/safari/i.test(ua)?'Safari':'Browser';
  return `${system} · ${browser}`;
}
export function savePushSubscription(value:Subscription,device=''){ db(d=>d.prepare('INSERT INTO push_subscription(endpoint,payload,created_at,device) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET payload=excluded.payload, device=CASE WHEN excluded.device<>\'\' THEN excluded.device ELSE device END').run(value.endpoint,JSON.stringify(value),Date.now(),device.slice(0,60))); }
export type PushDevice={name:string;status:string;at:number;mine:boolean};
// The devices that receive notifications, with how the last one went ('ok', 'gone', or the push service's code).
export function pushDevices(endpoint?:string):PushDevice[]{ return db(d=>(d.prepare('SELECT endpoint,device,last_status,last_at FROM push_subscription ORDER BY created_at').all() as {endpoint:string;device:string;last_status:string;last_at:number}[])
  .map(row=>({name:row.device||'Perangkat',status:row.last_status,at:Number(row.last_at),mine:!!endpoint&&row.endpoint===endpoint}))); }
export function removePushSubscription(endpoint:string){ db(d=>d.prepare('DELETE FROM push_subscription WHERE endpoint=?').run(endpoint)); }
export function pushSubscriptionCount(){ return db(d=>(d.prepare('SELECT COUNT(*) AS n FROM push_subscription').get() as {n:number}).n); }
// `url`: the page the notification opens when tapped (the dashboard by default).
// Sent with high urgency: Android otherwise holds normal notifications back while the phone saves battery.
// `only`: one device (the test from that device). Each device's result is kept for the dashboard.
export async function notifyPush(title:string,body:string,tag='asko',url='/dashboard',only?:string){
  if(!configured()) return {sent:0,failed:0,configured:false,devices:[] as {name:string;status:string}[]};
  const rows=db(d=>d.prepare('SELECT endpoint,payload,device FROM push_subscription').all() as {endpoint:string;payload:string;device:string}[]).filter(row=>!only||row.endpoint===only);
  let sent=0; const devices:{name:string;status:string}[]=[];
  for(const row of rows){
    let status='ok';
    try { await webpush.sendNotification(JSON.parse(row.payload),JSON.stringify({title,body,tag,url}),{TTL:24*3600,urgency:'high',timeout:15_000}); sent++; }
    catch(error) {
      const code=(error as {statusCode?:number}).statusCode;
      // 404/410: the device unsubscribed. 401/403: it was subscribed with other keys. Either way the subscription
      // cannot receive any more: it is removed, and the device subscribes again the next time Asiko is opened there.
      status=code?String(code):'network';
      if(code===404||code===410||code===401||code===403){ removePushSubscription(row.endpoint); status='gone'; }
    }
    devices.push({name:row.device||'Perangkat',status});
    if(status!=='gone') db(d=>d.prepare('UPDATE push_subscription SET last_status=?, last_at=? WHERE endpoint=?').run(status,Date.now(),row.endpoint));
  }
  return {sent,failed:rows.length-sent,configured:true,devices};
}
// When a notification about one thing (a key) was last sent, so a check that runs every minute does not repeat it.
export function lastNotified(key:string){ return db(d=>d.prepare('SELECT sent_at,count FROM push_notified WHERE key=?').get(key) as {sent_at:number;count:number}|undefined); }
export function markNotified(key:string,now=Date.now()){ db(d=>d.prepare('INSERT INTO push_notified VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET sent_at=excluded.sent_at, count=count+1').run(key,now)); }
export function forgetNotified(keep:string[]){ db(d=>{ const rows=d.prepare('SELECT key FROM push_notified').all() as {key:string}[]; for(const row of rows) if(!keep.includes(row.key)) d.prepare('DELETE FROM push_notified WHERE key=?').run(row.key); }); }
