import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { saveErrorMessage, validateBrief } from '../src/lib/domain';
import { workspaceSchema } from '../src/lib/workspace-data';

const draft = (id: string, profileId: string, account: string) => ({
  id, profileId, tiktokAccountId: account, caption: 'Caption',
  scheduledAt: '2026-12-18T02:00:00.000Z',
  brief: { title: 'Jas hujan gamis', persona: 'AFFILIATOR', goal: 'Tidak basah', audience: 'Muslimah',
    tone: 'Santai', duration: '15', resolution: '720p', restrictions: 'Tidak ada', cadence: 'Slot berikutnya', cta: 'Keranjang kuning' },
});
const base = { profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' }, plan: 'BUSINESS' };

test('same posting minute on different profiles/accounts is not a duplicate slot', () => {
  const data = { ...base, drafts: [
    draft('11111111-1111-4111-8111-111111111111', 'diana', 'browser:diana.livina'),
    draft('22222222-2222-4222-8222-222222222222', 'asiko', 'browser:lamonganasli'),
  ] };
  assert.equal(workspaceSchema.safeParse(data).success, true);
});

test('same account at the same minute is still rejected', () => {
  const data = { ...base, drafts: [
    draft('11111111-1111-4111-8111-111111111111', 'diana', 'browser:diana.livina'),
    draft('22222222-2222-4222-8222-222222222222', 'diana', 'browser:diana.livina'),
  ] };
  assert.equal(workspaceSchema.safeParse(data).success, false);
});

test('save failures are specific and human', () => {
  assert.match(saveErrorMessage(422, 'quota'), /Kuota video paket sudah penuh/);
  assert.match(saveErrorMessage(422, 'invalid_workspace', 'drafts.0.brief.title'), /tidak valid.*drafts\.0/);
  assert.match(saveErrorMessage(413, 'too_large'), /terlalu besar/);
  assert.match(saveErrorMessage(401), /Sesi login berakhir/);
  assert.match(saveErrorMessage(503), /Server sedang tidak bisa menyimpan/);
});

test('overlong brief field names the field and limit', () => {
  const brief = { title: 'x'.repeat(101), persona: 'AFFILIATOR', goal: 'g', audience: 'a', tone: 't',
    duration: '15', restrictions: 'r', cadence: 'c', cta: 'Keranjang kuning' };
  assert.match(validateBrief(brief, 0, 100) ?? '', /Topik terlalu panjang \(101 dari maksimal 100/);
});

test('brief retry reuses draft id and submit is disabled while saving', () => {
  const ui = readFileSync(new URL('../src/components/workspace.tsx', import.meta.url), 'utf8');
  assert.match(ui, /pendingBrief\.current\?\.fingerprint!==fingerprint/);
  assert.match(ui, /drafts:\[next,\.\.\.demo\.drafts\.filter\(item=>item\.id!==next\.id\)\]/);
  assert.match(ui, /type="submit" disabled=\{busy\}/);
  assert.match(ui, /saveErrorMessage\(response\.status/);
});

test('Tinjau opens preview popup; approval only inside it', () => {
  const pc = readFileSync(new URL('../src/components/pc-status.tsx', import.meta.url), 'utf8');
  assert.match(pc, />Tinjau<\/button>/);
  assert.match(pc, /<Modal title=\{title\} wide/);
  assert.match(pc, /<Storyboard draftId=\{draftId\}/);
  assert.doesNotMatch(pc, /Setujui storyboard & render/);
  const board = readFileSync(new URL('../src/components/storyboard.tsx', import.meta.url), 'utf8');
  assert.match(board, /Setujui storyboard &amp; render/);
  assert.match(board, />Regenerate<\/SubmitButton>/);
});

test('Flow accounts auto-scan every 5 minutes per machine with guards', () => {
  const connector = readFileSync(new URL('../connector/connector.mjs', import.meta.url), 'utf8');
  const schedule = readFileSync(new URL('../connector/flow-scan-schedule.mjs', import.meta.url), 'utf8');
  assert.match(schedule, /FLOW_SCAN_EVERY_MS = 300_000/);
  assert.match(connector, /flowScanEveryMs\(\)/);
  assert.match(connector, /SCAN_STAGGER_MS = flowScanStaggerMs/);
  assert.match(connector, /lastAutoScanAt/);
  assert.match(schedule, /rendering.*posting.*controlling|rendering: isRendering/);
});
