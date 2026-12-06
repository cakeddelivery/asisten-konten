import {accessMode,authorizedHeaders,denied,privateHeaders} from '@/lib/private-access';
import {deviceName,notifyPush,pushDevices,pushPublicKey,pushSubscriptionCount,removePushSubscription,savePushSubscription} from '@/lib/push-notifications';

// Devices that receive Asiko's push notifications (the installed app on a phone, a PC browser).
function gate(r:Request){if(accessMode()!=='private')return denied(503);if(!authorizedHeaders(r.headers))return denied(401);}
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:privateHeaders});
const validEndpoint=(value:unknown)=>typeof value==='string'&&value.length<=1000&&/^https:\/\//.test(value);
export async function GET(r:Request){const x=gate(r);if(x)return x;
  // ?endpoint=… marks this device in the list.
  const endpoint=new URL(r.url).searchParams.get('endpoint')??undefined;
  try{return reply({publicKey:pushPublicKey(),devices:pushSubscriptionCount(),list:pushDevices(endpoint)});}catch{return reply({publicKey:null,devices:0,list:[]});}}
export async function POST(r:Request){const x=gate(r);if(x)return x; if(r.headers.get('origin')!==process.env.ASKO_PRIVATE_ORIGIN)return Response.json(null,{status:403});
  const b=await r.json().catch(()=>null);
  // "Kirim tes": one notification to every subscribed device, so the owner sees that it arrives.
  // With `endpoint`, only to the device that pressed the button, so the result is about that device.
  if(b?.test===true){const only=validEndpoint(b.endpoint)?b.endpoint as string:undefined;
    const result=await notifyPush('Tes notifikasi Asiko','Notifikasi sudah aktif. Video yang ditahan dan posting yang gagal akan dikabarkan di sini.','asko-test','/dashboard?pc=1',only);
    return reply(result,result.sent?200:409);}
  if(!validEndpoint(b?.endpoint)||typeof b.keys?.p256dh!=='string'||typeof b.keys?.auth!=='string'||b.keys.p256dh.length>200||b.keys.auth.length>100)return reply({code:'invalid_subscription'},400);
  savePushSubscription({endpoint:b.endpoint,keys:{p256dh:b.keys.p256dh,auth:b.keys.auth}},deviceName(r.headers.get('user-agent')??'')); return reply({ok:true});}
export async function DELETE(r:Request){const x=gate(r);if(x)return x; if(r.headers.get('origin')!==process.env.ASKO_PRIVATE_ORIGIN)return Response.json(null,{status:403});
  const b=await r.json().catch(()=>null);if(typeof b?.endpoint!=='string')return reply({code:'invalid_subscription'},400);removePushSubscription(b.endpoint);return reply({ok:true});}
