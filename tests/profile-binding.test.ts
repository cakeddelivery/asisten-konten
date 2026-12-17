import assert from 'node:assert/strict';
import test from 'node:test';
import { planAutopilot } from '../src/lib/autopilot';
import { bindingOf, linkTikTok, profilesOf, summaries, syncTikTokBindings } from '../src/lib/profiles';
import { productionBlockers } from '../src/lib/production-health';
import { workspaceSchema, type WorkspaceData } from '../src/lib/workspace-data';

const NOW = Date.parse('2026-12-17T10:30:00+07:00');
const product = { id: '11111111-1111-4111-8111-111111111111', persona: 'AFFILIATOR' as const, category: 'Fashion', name: 'Gamis Diana',
  knowledge: 'Gamis adem.', target: '', shopId: '', weight: 1, profileId: 'diana' };
function data(change: Partial<WorkspaceData> = {}): WorkspaceData {
  return workspaceSchema.parse({
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' }, plan: 'BUSINESS',
    profiles: [
      { id: 'asiko', name: 'ASIKO', persona: 'SERVICE', category: 'Jasa', address: '', hours: '', tiktokAccountId: 'browser:lamonganasli', tiktokUsername: 'lamonganasli' },
      // Diana's link was lost; only her drafts still name the account (the reported state).
      { id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' },
    ], activeProfileId: 'diana', products: [product],
    drafts: [{ id: '22222222-2222-4222-8222-222222222222', caption: 'lama', profileId: 'diana', tiktokAccountId: 'browser:diana.livina',
      brief: { title: 'Gamis', persona: 'AFFILIATOR', goal: 'Jual', audience: 'Bunda', tone: 'Ramah', duration: '15', restrictions: 'Tidak ada', cadence: 'Harian', cta: 'Keranjang kuning' } }],
    productionProfiles: [{ accountId: 'browser:diana.livina', videosPerDay: 3, duration: '15', resolution: '720p',
      recommendedTimes: ['15:00', '20:00'], enabled: true, autopilot: true }],
    ...change,
  });
}

test('legacy lost link heals from draft evidence and Autopilot uses Diana, not ASIKO', () => {
  const workspace = data();
  const { slots, problems, diagnostics } = planAutopilot(workspace, NOW, 10);
  assert.deepEqual(problems, {});
  assert.deepEqual(diagnostics, {});
  assert.ok(slots.length > 0 && slots.every(slot => slot.profile.id === 'diana'));
  const diana = profilesOf(workspace).find(item => item.id === 'diana')!;
  assert.equal(diana.tiktokUsername, 'diana.livina');
  assert.equal(workspace.productionProfiles![0].businessProfileId, 'diana');
  assert.equal(bindingOf(workspace, diana), 'locked');
  assert.equal(summaries(workspace).find(item => item.id === 'asiko')!.tiktokUsername, 'lamonganasli');
});

test('explicit link locks username + production to the chosen profile only', () => {
  const linked = linkTikTok(data({ drafts: [] }), 'oauth-open-id-1', '@Diana.Livina', 'diana');
  const diana = profilesOf(linked).find(item => item.id === 'diana')!;
  const asiko = profilesOf(linked).find(item => item.id === 'asiko')!;
  assert.equal(diana.tiktokUsername, 'diana.livina');
  assert.equal(asiko.tiktokAccountId, 'browser:lamonganasli');
  // Production stored as browser:<username> follows the same canonical account.
  assert.equal(linked.productionProfiles![0].businessProfileId, 'diana');
  assert.equal(linked.productionProfiles![0].tiktokUsername, 'diana.livina');
  const { problems } = planAutopilot(linked, NOW, 10);
  assert.deepEqual(problems, {});
});

test('foreign account is never guessed into a profile', () => {
  const workspace = data({ drafts: [], productionProfiles: [{ accountId: 'browser:versho_7', videosPerDay: 3, duration: '15',
    resolution: '720p', recommendedTimes: ['15:00'], enabled: true, autopilot: true }] });
  assert.equal(syncTikTokBindings(workspace), false);
  assert.equal(workspace.productionProfiles![0].businessProfileId, undefined);
  const { problems, diagnostics } = planAutopilot(workspace, NOW, 10);
  assert.equal(problems['browser:versho_7'], 'no_business_profile');
  assert.equal(diagnostics['browser:versho_7'].profileName, undefined);
  const blockers = productionBlockers({ queue: [], autopilotProblems: problems, autopilotDiagnostics: diagnostics } as never);
  const autopilot = blockers.find(item => item.key.startsWith('autopilot:'))!;
  assert.ok(!autopilot.title.includes('Profil ASIKO'), autopilot.title);
  assert.ok(autopilot.title.includes('@versho_7'), autopilot.title);
});
