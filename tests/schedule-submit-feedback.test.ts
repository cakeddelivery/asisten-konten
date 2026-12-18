import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { queueIconOf, queueLabel, statusIconOf } from '../src/components/pc-status';
import { failName } from '../src/lib/fail-code';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('qc_regenerated and schedule retry are human and automatic, never raw codes', () => {
  const item = { draftId: 'x', scheduledAt: new Date(Date.now() + 3600_000).toISOString(), state: 'ready' as const, reason: 'qc_regenerated' };
  assert.match(queueLabel(item, 'ok')!.text, /QC sistem membuat ulang/);
  assert.doesNotMatch(queueLabel(item, 'ok')!.text, /qc_regenerated/);
  assert.match(failName('qc_regenerated'), /otomatis/);
  const retry = queueLabel({ ...item, reason: 'schedule_retry', detail: 'tahap schedule_option' }, 'ok')!;
  assert.match(retry.text, /dicoba lagi otomatis/);
});

test('status icon matches the real state and machine', () => {
  const base = { queue: [], machines: [], worker: { running: true, configured: true, renderer: true, busy: false, lastError: null }, profiles: [] };
  assert.equal(statusIconOf({ ...base, worker: { ...base.worker, busy: true, posting: true } } as never), 'posting');
  assert.equal(statusIconOf({ ...base, queue: [{ draftId: 'x', scheduledAt: '', state: 'rendering', reason: null }] } as never), 'rendering');
  assert.equal(statusIconOf({ ...base, queue: [{ draftId: 'x', scheduledAt: '', state: 'queued', reason: 'storyboard_qc_fix' }] } as never), 'storyboard');
  assert.equal(statusIconOf({ ...base, machines: [{ machine: 'VM-18-187-ubuntu', profiles: 1, renderer: true, busy: true }] } as never), 'vps');
  assert.equal(statusIconOf({ ...base, machines: [{ machine: 'DESKTOP-TU2JAL8', profiles: 1, renderer: true, busy: true }] } as never), 'pc');
  assert.equal(queueIconOf({ draftId: 'x', scheduledAt: '', state: 'post_failed', reason: 'x' }), 'failed');
  assert.doesNotMatch(read('src/components/studio-media.tsx'), /Merender di PC/);
});

test('every main submit shows animated feedback by the button, closes on success, marks the bad field', () => {
  const feedback = read('src/components/submit-feedback.tsx');
  assert.match(feedback, /LoaderCircle/); assert.match(feedback, /CheckCircle2/); assert.match(feedback, /focusField/);
  const css = read('src/app/globals.css');
  assert.match(css, /submit-feedback\[data-kind="busy"\]/); assert.match(css, /field-invalid/); assert.match(css, /prefers-reduced-motion/);
  const catalog = read('src/components/catalog.tsx');
  assert.match(catalog, /<SubmitFeedback feedback=\{feedback\}\/>/);
  assert.match(catalog, /setTimeout\(\(\)=>\{form\.reset\(\);closeEditor\(\);\},900\)/);
  assert.match(catalog, /focusField\(form,field\)/);
  const workspace = read('src/components/workspace.tsx');
  for (const name of ['briefFeedback', 'profileFeedback', 'draftFeedback', 'qualityFeedback']) assert.match(workspace, new RegExp(name));
  assert.match(workspace, /setShowBriefForm\(false\);router\.push/);
});
