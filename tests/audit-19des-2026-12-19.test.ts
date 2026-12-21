import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('credit parsing never glues refresh time onto the balance (50933)', () => {
  const flow = read('connector/flow-accounts.mjs');
  assert.ok(!flow.includes("link.innerText.replace(/[^0-9]/g, '')"), 'no strip-all-digits parse');
  assert.match(flow, /creditMatch/, 'number beside credits/kredit only');
  assert.ok(!/credits\?\\s\*\[\\\\s\*\(\?:/.test(flow), 'no loose page-wide credits match');
});

test('product dialog Next is found tag-agnostically and progress verified', () => {
  const poster = read('connector/tiktok-poster.mjs');
  assert.match(poster, /PRODUCT_NEXT/, 'dialog Next finder exists');
  assert.match(poster, /add product links/, 'scoped to the Add product links dialog');
  assert.match(poster, /PRODUCT_NEXT\}\(true\)/, 'DOM-click fallback when coordinate click stalls');
  assert.match(poster, /next\.checked === 0/, 're-ticks radio when none selected');
});

test('schedule fields fall back to value-shaped finder (schedule_date)', () => {
  const poster = read('connector/tiktok-poster.mjs');
  assert.match(poster, /SCHEDULE_FIELD/, 'generic schedule field finder');
  assert.match(poster, /SCHEDULE_FIELD\}\('\$\{kind\}'\)/, 'value-shaped fallback before schedule_date failure');
  assert.match(poster, /SCHEDULE_FIELDS/, 'section-position fallback before schedule_date failure');
});

test('connector release bumped for audit fixes', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});
