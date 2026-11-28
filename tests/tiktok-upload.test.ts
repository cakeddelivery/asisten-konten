import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GET, POST } from '../src/app/api/integrations/tiktok/upload/route';
import { connectTikTok, tiktokAccount, tiktokConfig } from '../src/lib/tiktok';

test('TikTok upload uses the authorized account and sends the MP4 to the inbox', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-tiktok-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://asko.example';
  const password = 'a'.repeat(32);
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: origin,
    ASKO_PRIVATE_PASSWORD: password,
    ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_DB_PATH: join(dir, 'asko.sqlite'),
    TIKTOK_CLIENT_KEY: 'test-key',
    TIKTOK_CLIENT_SECRET: 'test-secret',
    TIKTOK_REDIRECT_URI: origin + '/api/integrations/tiktok/callback',
  });

  const uploadUrl = 'https://open-upload.tiktokapis.com/upload/';
  const video = Uint8Array.from([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109]);
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL | string, options: RequestInit) => {
    const url = String(input);
    urls.push(url);
    const headers = new Headers(options.headers);
    if (url.endsWith('/oauth/token/')) {
      const params = options.body as URLSearchParams;
      const refresh = params.get('grant_type') === 'refresh_token';
      if (refresh) assert.equal(params.get('refresh_token'), 'refresh-token');
      return Response.json({
        open_id: 'account-1', access_token: refresh ? 'new-token' : 'old-token', refresh_token: 'refresh-token',
        expires_in: refresh ? 3600 : 30, refresh_expires_in: 86400, scope: 'user.info.basic,user.info.profile,video.upload',
      });
    }
    if (url.includes('/user/info/')) {
      assert.match(url, /username/);
      return Response.json({ data: { user: { open_id: 'account-1', display_name: 'Display Name', username: '@creator' } } });
    }
    if (url.endsWith('/inbox/video/init/')) {
      assert.equal(headers.get('authorization'), 'Bearer new-token');
      assert.deepEqual(JSON.parse(String(options.body)).source_info, {
        source: 'FILE_UPLOAD', video_size: 12, chunk_size: 12, total_chunk_count: 1,
      });
      return Response.json({ data: { upload_url: uploadUrl, publish_id: 'inbox-test' }, error: { code: 'ok' } });
    }
    if (url.endsWith('/post/publish/status/fetch/')) {
      assert.equal(headers.get('authorization'), 'Bearer new-token');
      assert.deepEqual(JSON.parse(String(options.body)), { publish_id: 'inbox-test' });
      return Response.json({ data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok', log_id: 'support-test' } });
    }
    assert.equal(url, uploadUrl);
    assert.equal(options.method, 'PUT');
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('content-range'), 'bytes 0-11/12');
    assert.deepEqual(options.body, video);
    return new Response(null, { status: 201 });
  });

  const request = (site: string, authorization = '', bytes = video) =>
    new Request(origin + '/api/integrations/tiktok/upload', {
      method: 'POST', headers: { origin: site, authorization, 'content-type': 'video/mp4', 'x-asko-file-name': 'Video%20uji.mp4' },
      body: new Uint8Array(bytes),
    });
  const auth = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
  assert.equal((await POST(request(origin))).status, 401);
  assert.equal((await POST(request('https://elsewhere.example', auth))).status, 403);
  assert.equal((await POST(request(origin, auth, new Uint8Array(4)))).status, 415);
  assert.equal((await POST(request(origin, auth))).status, 409);
  assert.deepEqual(urls, []);

  await connectTikTok('test-code', tiktokConfig()!);
  assert.deepEqual(await tiktokAccount(), { displayName: 'Display Name', username: 'creator', canUpload: true, openId: 'account-1' });
  const sent = await POST(request(origin, auth));
  assert.equal(sent.status, 200);
  assert.deepEqual(await sent.json(), { code: 'uploaded', publishId: 'inbox-test' });
  assert.equal(urls.length, 5);
  const status = await POST(new Request(origin + '/api/integrations/tiktok/upload', {
    method: 'POST', headers: { origin, authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify({ publishId: 'inbox-test' }),
  }));
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { status: 'SEND_TO_USER_INBOX', logId: 'support-test' });
  const historyUrl = origin + '/api/integrations/tiktok/upload';
  assert.equal((await GET(new Request(historyUrl))).status, 401);
  const history = await GET(new Request(historyUrl, { headers: { authorization: auth } }));
  assert.equal(history.status, 200);
  const [record] = await history.json();
  assert.equal(record.fileName, 'Video uji.mp4');
  assert.equal(record.account, '@creator');
  assert.equal(record.publishId, 'inbox-test');
  assert.equal(record.status, 'SEND_TO_USER_INBOX');
  assert.equal(record.logId, 'support-test');
  assert.equal('accountId' in record, false);
});
