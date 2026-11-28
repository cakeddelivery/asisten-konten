import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../src/app/api/integrations/tiktok/connect/route';
import { tiktokConfigurationStatus } from '../src/lib/tiktok';
import { GET as tiktokCallback } from '../src/app/api/integrations/tiktok/callback/route';
import { NextRequest } from 'next/server';

test('TikTok connect supplies a navigation URL and sets matching callback state', async () => {
  const origin = 'https://asko.example';
  const callback = '/api/integrations/tiktok/callback';
  const password = 'a'.repeat(32);
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: origin,
    ASKO_PRIVATE_PASSWORD: password,
    ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_DB_PATH: '/unused.sqlite',
    TIKTOK_CLIENT_KEY: 'test-key',
    TIKTOK_CLIENT_SECRET: 'test-secret',
    TIKTOK_REDIRECT_URI: origin + callback,
  });
  const request = (site: string) => new Request(origin + '/api/integrations/tiktok/connect', {
    method: 'POST',
    headers: { origin: site, authorization: 'Basic ' + Buffer.from('owner:' + password).toString('base64') },
  });
  assert.equal((await POST(request('https://elsewhere.example'))).status, 403);
  const response = await POST(request(origin));
  assert.equal(response.status, 200);
  const url = new URL((await response.json()).authorizationUrl);
  assert.equal(url.origin, 'https://www.tiktok.com');
  assert.equal(url.searchParams.get('scope'), 'user.info.basic,user.info.profile,video.upload');
  assert.equal(url.searchParams.get('redirect_uri'), origin + callback);
  const state = url.searchParams.get('state');
  assert.match(state ?? '', /^[a-f0-9]{64}$/);
  const cookie = response.headers.get('set-cookie') ?? '';
  assert.ok(cookie.includes('__Secure-asko-tiktok-state=' + state));
  assert.ok(cookie.includes('Path=' + callback));
});

test('TikTok setup explains missing credentials and rejects HTTP localhost as Login Kit callback origin', async () => {
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN:'http://127.0.0.1:3000',
    TIKTOK_CLIENT_KEY:'', TIKTOK_CLIENT_SECRET:'', TIKTOK_REDIRECT_URI:'',
  });
  const status=tiktokConfigurationStatus();
  assert.equal(status.configured,false);
  assert.deepEqual(status.missing,['TIKTOK_CLIENT_KEY','TIKTOK_CLIENT_SECRET','TIKTOK_REDIRECT_URI']);
  assert.equal(status.redirectIssue,'origin_must_be_https');
  assert.equal(status.expectedRedirect,undefined);
});

test('TikTok callback accepts the configured HTTPS origin forwarded by a trusted local tunnel without Basic Auth', async () => {
  const origin='https://sandbox.example';
  Object.assign(process.env,{
    ASKO_PRIVATE_ORIGIN:origin,ASKO_PRIVATE_PASSWORD:'b'.repeat(40),ASKO_STORAGE_KEY:'1'.repeat(64),
    ASKO_DB_PATH:'/tmp/asko-callback-test.sqlite',TIKTOK_CLIENT_KEY:'test-key',
    TIKTOK_CLIENT_SECRET:'test-secret',TIKTOK_REDIRECT_URI:origin+'/api/integrations/tiktok/callback',
  });
  const request=new NextRequest('http://127.0.0.1:3000/api/integrations/tiktok/callback?state=invalid',{
    headers:{'x-forwarded-host':'sandbox.example','x-forwarded-proto':'https'},
  });
  const response=await tiktokCallback(request);
  assert.equal(response.status,303);
  assert.equal(new URL(response.headers.get('location')!).searchParams.get('tiktok'),'invalid');
});

test('TikTok callback refuses a forwarded origin that differs from the registered callback origin', async () => {
  const origin='https://sandbox.example';
  Object.assign(process.env,{
    ASKO_PRIVATE_ORIGIN:origin,ASKO_PRIVATE_PASSWORD:'b'.repeat(40),ASKO_STORAGE_KEY:'1'.repeat(64),
    ASKO_DB_PATH:'/tmp/asko-callback-test.sqlite',TIKTOK_CLIENT_KEY:'test-key',
    TIKTOK_CLIENT_SECRET:'test-secret',TIKTOK_REDIRECT_URI:origin+'/api/integrations/tiktok/callback',
  });
  const request=new NextRequest('http://127.0.0.1:3000/api/integrations/tiktok/callback?state=invalid',{
    headers:{'x-forwarded-host':'attacker.example','x-forwarded-proto':'https'},
  });
  assert.equal((await tiktokCallback(request)).status,403);
});
