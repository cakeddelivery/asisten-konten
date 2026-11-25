import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBrief, validateSchedule, eligibleCommission } from '../src/lib/domain';
import { plans } from '../src/lib/plans';

const brief = { title: 'Kopi pagi', persona: 'SELLER', goal: 'Penjualan produk', audience: 'Pekerja usia 25–35', tone: 'Santai', duration: '30', restrictions: 'Tidak membuat klaim kesehatan', cadence: 'Harian', cta: 'Keranjang kuning' };
test('rejects CTA from another persona', () => {
  assert.match(validateBrief({...brief, cta: 'WhatsApp'}, 0, 3) ?? '', /CTA/);
});
test('rejects exhausted quota', () => assert.match(validateBrief(brief, 3, 3) ?? '', /Kuota/));
test('rejects blank briefing fields', () => assert.ok(validateBrief({...brief, audience: ' '}, 0, 3)));
test('accepts complete briefing with matching CTA', () => assert.equal(validateBrief(brief, 0, 3), null));
test('rejects a past schedule', () => assert.ok(validateSchedule('2026-01-01T00:00:00Z', [], Date.parse('2026-11-24T00:00:00Z'))));
test('rejects duplicate content schedules', () => assert.ok(validateSchedule('2026-12-01T00:00:00Z', ['content-1'], Date.parse('2026-11-24T00:00:00Z'), 'content-1')));
test('accepts a future schedule', () => assert.equal(validateSchedule('2026-12-01T00:00:00Z', [], Date.parse('2026-11-24T00:00:00Z')), null));
test('plans exactly match PRD prices and quotas', () => {
  assert.deepEqual(plans.map(p=>p.price), [0,99000,199000,499000]);
  assert.deepEqual(plans.map(p=>p.videos), [3,30,100,400]);
  assert.deepEqual(plans.map(p=>p.profiles), [1,2,5,15]);
});
test('commission excludes renewals and self referrals', () => {
  assert.equal(eligibleCommission({isFirstPayment:false, plan:'PRO', affiliateUserId:'a', userId:'b'}), false);
  assert.equal(eligibleCommission({isFirstPayment:true, plan:'PRO', affiliateUserId:'a', userId:'a'}), false);
  assert.equal(eligibleCommission({isFirstPayment:true, plan:'FREE', affiliateUserId:'a', userId:'b'}), false);
  assert.equal(eligibleCommission({isFirstPayment:true, plan:'BASIC', affiliateUserId:'a', userId:'b'}), true);
});
