import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../src/app/api/integrations/tiktok/connect/route';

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
  assert.equal(url.searchParams.get('redirect_uri'), origin + callback);
  const state = url.searchParams.get('state');
  assert.match(state ?? '', /^[a-f0-9]{64}$/);
  const cookie = response.headers.get('set-cookie') ?? '';
  assert.ok(cookie.includes('__Secure-asko-tiktok-state=' + state));
  assert.ok(cookie.includes('Path=' + callback));
});
