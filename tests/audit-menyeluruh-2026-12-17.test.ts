import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planAutopilot } from '../src/lib/autopilot';
import { connectorFiles } from '../src/lib/connector-bundle';
import { workspaceSchema, type WorkspaceData } from '../src/lib/workspace-data';

const NOW = Date.parse('2026-12-04T10:00:00+07:00');
const product = (id: string, profileId: string) => ({ id, persona: 'AFFILIATOR' as const, category: 'Fashion',
  name: 'Produk ' + profileId, knowledge: 'Bagus.', target: 'https://vt.tokopedia.com/t/x/', shopId: '', weight: 1, profileId });

test('Autopilot slots are per TikTok account: two profiles may post at the same minute', () => {
  const data = workspaceSchema.parse({
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' },
    drafts: [], plan: 'BUSINESS', activeProfileId: 'diana',
    profiles: [
      { id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', tiktokAccountId: 'tt-diana', tiktokUsername: 'diana.livina' },
      { id: 'asiko', name: 'ASIKO', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', tiktokAccountId: 'tt-asiko', tiktokUsername: 'lamonganasli' },
    ],
    products: [product('11111111-1111-4111-8111-111111111111', 'diana'), product('22222222-2222-4222-8222-222222222222', 'asiko')],
    productionProfiles: [
      { accountId: 'tt-diana', tiktokUsername: 'diana.livina', businessProfileId: 'diana', videosPerDay: 1, duration: '15', resolution: '720p', recommendedTimes: ['19:00'], enabled: true, autopilot: true },
      { accountId: 'tt-asiko', tiktokUsername: 'lamonganasli', businessProfileId: 'asiko', videosPerDay: 1, duration: '15', resolution: '720p', recommendedTimes: ['19:00'], enabled: true, autopilot: true },
    ],
  }) as WorkspaceData;
  const { slots } = planAutopilot(data, NOW, 10);
  const today = slots.filter(slot => slot.scheduledAt === '2026-12-04T12:00:00.000Z');
  assert.equal(today.length, 2, 'both accounts get the 19.00 WIB slot');
  assert.deepEqual(today.map(slot => slot.accountId).sort(), ['tt-asiko', 'tt-diana']);
});

test('connector bundle is an allowlist: token/profile json never rides along', t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'connector.mjs'), 'x');
  writeFileSync(join(dir, 'VERSION'), '1');
  writeFileSync(join(dir, 'package.json'), '{}');
  writeFileSync(join(dir, 'worker.json'), '{"password":"secret"}');
  writeFileSync(join(dir, 'profiles.json'), '{}');
  mkdirSync(join(dir, 'tools'));
  writeFileSync(join(dir, 'tools', 'start-connector.ps1'), 'x');
  const paths = connectorFiles(dir).map(file => file.path).sort();
  assert.deepEqual(paths, ['VERSION', 'connector.mjs', 'package.json', 'tools/start-connector.ps1']);
});

test('owner writes that spend credits or purge require the dashboard origin', () => {
  for (const route of ['src/app/api/production/storyboard/route.ts', 'src/app/api/integrations/browser-session/route.ts']) {
    assert.match(readFileSync(route, 'utf8'), /sameOriginWrite\(request\)/, route);
  }
});

test('browser-session legacy cannot store or read cookies again', () => {
  const lib = readFileSync('src/lib/browser-session.ts', 'utf8');
  assert.doesNotMatch(lib, /storeBrowserSession|readBrowserSession|decryptSession|adoptExtensionTikTok/);
  assert.match(lib, /purgeBrowserSessions/);
});

test('.env.example names the important variables with empty values and flag off', () => {
  const env = readFileSync('.env.example', 'utf8');
  for (const name of ['GOOGLE_CLIENT_ID', 'ASIKO_SUPER_ADMIN_EMAILS', 'ASIKO_ACCOUNT_SLOTS=off', 'TIKTOK_SHOP_APP_KEY']) {
    assert.ok(env.includes(name), name);
  }
  assert.doesNotMatch(env, /(SECRET|KEY|PASSWORD)=[^\s]/);
});
