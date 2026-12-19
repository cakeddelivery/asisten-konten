import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowCreditEstimate, nextRecommendedSlot, validateBrief, validateSchedule, eligibleCommission } from '../src/lib/domain';
import { plans } from '../src/lib/plans';

const brief = { title: 'Kopi pagi', persona: 'SELLER', goal: 'Penjualan produk', audience: 'Pekerja usia 25–35', tone: 'Santai', duration: '30', restrictions: 'Tidak membuat klaim kesehatan', cadence: 'Harian', cta: 'Keranjang kuning' };
test('rejects CTA from another persona', () => {
  assert.match(validateBrief({...brief, cta: 'WhatsApp'}, 0, 3) ?? '', /CTA/);
});
test('rejects exhausted quota', () => assert.match(validateBrief(brief, 3, 3) ?? '', /Kuota/));
test('rejects blank briefing fields', () => assert.ok(validateBrief({...brief, audience: ' '}, 0, 3)));
test('accepts 8, 10, 15, 20, 25 and 30 second videos and refuses every other length', () => {
  for (const duration of ['8', '10', '15', '20', '25', '30']) assert.equal(validateBrief({...brief, duration}, 0, 3), null);
  for (const duration of ['6', '7', '9', '12', '60']) assert.match(validateBrief({...brief, duration}, 0, 3) ?? '', /durasi/, 'duration ' + duration);
});
test('the credit estimate is what the renderer will spend: locked 8/10 s = 5 scenes x 4 s generate', async () => {
  for (const duration of ['8', '10', '15', '20', '25', '30']) {
    const generated = Number(duration) <= 10 ? 20 : Number(duration);
    assert.equal(flowCreditEstimate(duration, '720p'), generated * 3, duration + ' s at 720p');
    assert.equal(flowCreditEstimate(duration, '360p'), generated, duration + ' s at 360p');
  }
  // The server's estimate must match the sum the renderer checks against the balance, whatever clips the planner
  // cuts the video into (a 20 s video at 360p was quoted 30 while the renderer needed 20).
  const { buildScenes, flowCredits } = await import('../connector/flow-prompt.mjs');
  const brief = { title: 'Kopi pagi', persona: 'SELLER', goal: 'Penjualan', audience: 'Pekerja', tone: 'Santai', cta: 'Keranjang kuning' };
  for (const resolution of ['360p', '720p'] as const) for (const duration of ['8', '10', '15', '20', '25', '30']) {
    const plan = buildScenes(brief, { duration: Number(duration), resolution });
    const renderer = plan.scenes.reduce((sum, scene) => sum + flowCredits(scene.duration, resolution), 0);
    assert.equal(flowCreditEstimate(duration, resolution), renderer, `${duration} s at ${resolution}: ${plan.scenes.map(scene => scene.duration).join('+')}`);
  }
  // A length that is not on offer has no price, so it is never shown as something that can be rendered.
  for (const duration of ['7', '12', '60', '']) assert.equal(flowCreditEstimate(duration, '720p'), 0, 'duration ' + duration);
});
test('rejects a past schedule', () => assert.ok(validateSchedule('2026-01-01T00:00:00Z', [], Date.parse('2026-11-24T00:00:00Z'))));
test('recommends the next future WIB slot and skips a slot already booked',()=>{
  const now=Date.parse('2026-11-27T08:00:00Z'); // Friday 15:00 WIB
  assert.equal(nextRecommendedSlot(now,['09:00','19:00']), '2026-11-27T12:00:00.000Z');
  assert.equal(nextRecommendedSlot(now,['09:00','19:00'],['2026-11-27T12:00:00.000Z']), '2026-11-28T02:00:00.000Z');
});
test('rejects duplicate content schedules', () => assert.ok(validateSchedule('2026-12-01T00:00:00Z', ['content-1'], Date.parse('2026-11-24T00:00:00Z'), 'content-1')));
test('accepts a future schedule', () => assert.equal(validateSchedule('2026-12-01T00:00:00Z', [], Date.parse('2026-11-24T00:00:00Z')), null));
test('plans exactly match PRD prices and quotas', () => {
  assert.deepEqual(plans.map(p=>p.price), [0,99000,199000,499000]);
  assert.deepEqual(plans.map(p=>p.videos), [3,30,100,400]);
  assert.deepEqual(plans.map(p=>p.profiles), [1,2,5,15]);
  assert.deepEqual(plans.map(p=>p.flow), [1,1,3,null]);
});
test('commission excludes renewals and self referrals', () => {
  assert.equal(eligibleCommission({isFirstPayment:false, plan:'PRO', affiliateUserId:'a', userId:'b'}), false);
  assert.equal(eligibleCommission({isFirstPayment:true, plan:'PRO', affiliateUserId:'a', userId:'a'}), false);
  assert.equal(eligibleCommission({isFirstPayment:true, plan:'FREE', affiliateUserId:'a', userId:'b'}), false);
  assert.equal(eligibleCommission({isFirstPayment:true, plan:'BASIC', affiliateUserId:'a', userId:'b'}), true);
});
