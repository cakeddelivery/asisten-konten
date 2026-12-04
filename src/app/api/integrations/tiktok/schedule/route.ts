import {accessMode, authorizedHeaders, denied, privateHeaders} from '@/lib/private-access';
import {directPostCreator} from '@/lib/tiktok-direct-post';
import {directDraftVideo,directJobVideo,enqueueDirectJob,listDirectJobs} from '@/lib/tiktok-direct-queue';
import {videoThumbnail} from '@/lib/video-thumb';
import {maxTikTokVideoBytes} from '@/lib/tiktok-video';
import {browserAccount,browserUsername,isBrowserAccount} from '@/lib/browser-tiktok';
import {activeTikTokAccountId} from '@/lib/tiktok';

// The active account when it is signed in to a connector's Chrome window: a video scheduled here is posted by the
// connector through TikTok Studio, privately ("Only you"), which makes it the quickest end-to-end test of posting.
function browserTarget(){const id=activeTikTokAccountId();return isBrowserAccount(id)&&browserAccount(id)?id:undefined;}

function reply(data:unknown,status=200){return Response.json(data,{status,headers:privateHeaders});}
function gate(request:Request){
  if(accessMode()!=='private'||(process.env.TIKTOK_SCHEDULE_WORKER!=='true'&&!browserTarget()))return denied(503);
  if(!authorizedHeaders(request.headers))return denied(401);
}
export async function GET(request:Request){
  const rejected=gate(request);if(rejected)return rejected;
  const params=new URL(request.url).searchParams;
  const thumb=params.get('thumb');
  if(thumb){
    // A still from the finished video, for the cards in Produksi, Draft and Jadwal.
    if(!/^[a-f0-9-]{36}$/i.test(thumb))return reply({},400);
    try{
      const jpeg=await videoThumbnail(thumb,()=>directDraftVideo(thumb)??directJobVideo(thumb));
      if(!jpeg)return reply({},404);
      return new Response(new Uint8Array(jpeg),{headers:{...privateHeaders,'Content-Type':'image/jpeg','Cache-Control':'private, max-age=600'}});
    }catch{return reply({},503);}
  }
  const preview=params.get('preview');
  if(preview){
    try{
      // The dashboard asks by draft id; an id of the direct job itself still works.
      const video=directDraftVideo(preview)??directJobVideo(preview);
      if(!video?.length)return reply({},404);
      const headers={...privateHeaders,'Content-Type':'video/mp4','Accept-Ranges':'bytes'};
      const range=request.headers.get('range');
      if(!range)return new Response(new Uint8Array(video),{headers:{...headers,'Content-Length':String(video.length)}});
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      const start=match?.[1] ? Number(match[1]) : Math.max(0,video.length-Number(match?.[2]));
      const end=match?.[1] && match[2] ? Math.min(Number(match[2]),video.length-1) : video.length-1;
      if(!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start>end || start>=video.length){
        return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${video.length}`}});
      }
      return new Response(new Uint8Array(video.subarray(start,end+1)),{status:206,headers:{
        ...headers,'Content-Length':String(end-start+1),'Content-Range':`bytes ${start}-${end}/${video.length}`,
      }});
    }catch{return reply({},503);}
  }
  const jobs=listDirectJobs();
  const browser=browserTarget();
  if(browser)return reply({jobs,username:browserUsername(browser),allowPrivate:true,maxDuration:600,browser:true});
  try{
    const creator=await directPostCreator();
    return reply({jobs,username:creator.username,allowPrivate:creator.allowPrivate,maxDuration:creator.maxDuration});
  }catch{return reply({jobs,allowPrivate:false});}
}
export async function POST(request:Request){
  const rejected=gate(request);if(rejected)return rejected;
  if(request.headers.get('origin')!==process.env.ASKO_PRIVATE_ORIGIN)return reply({},403);
  const h=request.headers;
  const id=h.get('x-asko-job')??'',due=Number(h.get('x-asko-due')),duration=Number(h.get('x-asko-duration'));
  const draftId=h.get('x-asko-draft')??'';
  if(!/^[a-f0-9-]{36}$/.test(id)||!Number.isSafeInteger(due)||due<Date.now()||due>Date.now()+30*86400000||
     !Number.isFinite(duration)||duration<=0||h.get('x-asko-consent')!=='SELF_ONLY'||!request.body||
     h.get('content-type')!=='video/mp4'||!/^([a-f0-9-]{36})?$/i.test(draftId))return reply({code:'invalid_schedule'},400);
  try{
    const browser=browserTarget();
    if(browser){
      if(browserUsername(browser)!==h.get('x-asko-creator')||duration>600)return reply({code:'creator_unavailable'},409);
      const caption=decodeURIComponent(h.get('x-asko-caption')??'');
      if(!caption.trim()||caption.length>2200)return reply({code:'invalid_caption'},400);
      const chunks:Uint8Array[]=[];const reader=request.body.getReader();let size=0;
      for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>maxTikTokVideoBytes){await reader.cancel();return reply({code:'too_large'},413);}chunks.push(value);}
      const video=Buffer.concat(chunks,size);
      if(video.length<12||video.toString('ascii',4,8)!=='ftyp')return reply({code:'invalid_video'},415);
      // No draft: posted privately (lib/production-scheduler browserPostPlan).
      enqueueDirectJob(id,browser,caption,due,duration,video,undefined,browser);
      return reply({id},202);
    }
    const creator=await directPostCreator();
    if(!creator.username||creator.username!==h.get('x-asko-creator')||!creator.allowPrivate||duration>creator.maxDuration)
      return reply({code:'creator_unavailable'},409);
    const caption=decodeURIComponent(h.get('x-asko-caption')??'');
    if(!caption.trim()||caption.length>2200)return reply({code:'invalid_caption'},400);
    const chunks:Uint8Array[]=[];
    const reader=request.body.getReader();
    let size=0;
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      size+=value.length;
      if(size>maxTikTokVideoBytes){await reader.cancel();return reply({code:'too_large'},413);}
      chunks.push(value);
    }
    const video=Buffer.concat(chunks,size);
    if(size<12||video.toString('ascii',4,8)!=='ftyp')return reply({code:'invalid_video'},415);
    enqueueDirectJob(id,creator.account.accountId,caption,due,duration,video,h.get('x-asko-draft')??undefined);
    return reply({id},202);
  }catch{return reply({code:'schedule_unavailable'},503);}
}
