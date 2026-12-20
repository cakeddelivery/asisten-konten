import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {connectTikTok,tiktokConfig} from '../src/lib/tiktok';
import {enqueueDirectJob,listDirectJobs,runDirectWorker} from '../src/lib/tiktok-direct-queue';
import {seedWorkspaceRow} from './seed-workspace';

test('scheduled Direct Post waits, claims once, and records TikTok completion',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'asko-direct-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const origin='https://asko.example';
  Object.assign(process.env,{ASKO_PRIVATE_ORIGIN:origin,ASKO_DB_PATH:join(dir,'test.sqlite'),ASKO_STORAGE_KEY:'0'.repeat(64),
    TIKTOK_CLIENT_KEY:'key',TIKTOK_CLIENT_SECRET:'secret',TIKTOK_REDIRECT_URI:origin+'/api/integrations/tiktok/callback',
    TIKTOK_DIRECT_POST:'true'});
  seedWorkspaceRow();
  let initialized=0, uploaded=0;
  t.mock.method(globalThis,'fetch',async (input:URL|string,options:RequestInit)=>{
    const url=String(input);
    if(url.endsWith('/oauth/token/'))return Response.json({open_id:'account',access_token:'token',refresh_token:'refresh',
      expires_in:3600,refresh_expires_in:3600,scope:'user.info.basic,video.publish'});
    if(url.includes('/user/info/'))return Response.json({data:{user:{open_id:'account',display_name:'Creator'}}});
    if(url.endsWith('/creator_info/query/'))return Response.json({error:{code:'ok'},
      data:{privacy_level_options:['SELF_ONLY'],max_video_post_duration_sec:60}});
    if(url.endsWith('/video/init/')){
      initialized++;
      assert.equal(JSON.parse(String(options.body)).post_info.privacy_level,'SELF_ONLY');
      return Response.json({error:{code:'ok'},data:{publish_id:'private-test',upload_url:'https://open-upload.tiktokapis.com/file'}});
    }
    if(url.endsWith('/file')){uploaded++;return new Response(null,{status:201});}
    if(url.endsWith('/status/fetch/'))return Response.json({error:{code:'ok'},data:{status:'PUBLISH_COMPLETE'}});
    throw Error(url);
  });
  await connectTikTok('code',tiktokConfig()!);
  const video=Buffer.alloc(12);
  assert.ok(enqueueDirectJob('future','account','caption',Date.now()+60_000,4,video));
  await runDirectWorker();
  assert.equal(initialized,0);
  assert.ok(enqueueDirectJob('due','account','caption',Date.now()-1,4,video));
  assert.equal(enqueueDirectJob('due','account','caption',Date.now()-1,4,video),false);
  await Promise.all([runDirectWorker(),runDirectWorker()]);
  assert.equal(initialized,1);
  assert.equal(uploaded,1);
  assert.equal(listDirectJobs().find(job=>job.id==='due')?.state,'proof_pending'); // API complete tanpa bukti link dibuka
  assert.equal(listDirectJobs().find(job=>job.id==='due')?.has_media,1);
});
