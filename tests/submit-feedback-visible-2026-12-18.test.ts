import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('SubmitButton visibly works: spinner, busy label, disabled, aria-busy', () => {
  const feedback = read('src/components/submit-feedback.tsx');
  assert.match(feedback, /export function SubmitButton/);
  assert.match(feedback, /aria-busy=\{busy/);
  assert.match(feedback, /disabled=\{busy \|\| props\.disabled\}/);
  assert.match(feedback, /submit-spin/);
  const css = read('src/app/globals.css');
  assert.match(css, /\.submit-spin\{animation:status-spin/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{[^}]*\.submit-spin/);
});

test('Render sekarang shows progress, checks the response, and closes the popup on success', () => {
  const storyboard = read('src/components/storyboard.tsx');
  // Busy label on the button itself + feedback right beside the actions.
  assert.match(storyboard, /busy=\{busy === 'render_now'\} busyLabel="Memasukkan ke antrean…"/);
  assert.match(storyboard, /<SubmitFeedback feedback=\{feedback\}\/>/);
  assert.match(storyboard, /busyFeedback\(action === 'render_now' \? 'Memasukkan render ke antrean…'/);
  // The API result is read, not ignored: 409/gate detail becomes the error.
  assert.match(storyboard, /response\?\.ok && value\?\.ok !== false/);
  assert.match(storyboard, /value\?\.gate\?\.detail/);
  assert.match(storyboard, /Render masuk antrean — video dibuat otomatis/);
  // Success closes the popup after showing the ok message; regenerate stays.
  assert.match(storyboard, /action !== 'regenerate_blocking' && onDone\) setTimeout\(onDone, 1200\)/);
  // Double-click cannot double-submit.
  assert.match(storyboard, /if \(busy\) return;/);
  // Both popup hosts close on done.
  assert.match(read('src/components/workspace.tsx'), /<Storyboard onDone=\{\(\)=>\{setActiveDraft\(undefined\)/);
  assert.match(read('src/components/pc-status.tsx'), /onDone=\{\(\) => setOpen\(false\)\}/);
  // Per-scene approve/regenerate get the same treatment.
  assert.match(storyboard, /busy === scene\.id \+ ':approve'/);
  assert.match(storyboard, /busy === scene\.id \+ ':regenerate'/);
});

test('draft popup submits report beside their own button, not at the modal bottom', () => {
  const workspace = read('src/components/workspace.tsx');
  for (const name of ['captionFeedback', 'productFeedback']) assert.match(workspace, new RegExp(name));
  assert.match(workspace, /busyLabel="Menyimpan…">Simpan produk<\/SubmitButton>\s*<SubmitFeedback feedback=\{productFeedback\}\/>/);
  assert.match(workspace, /<SubmitFeedback feedback=\{captionFeedback\}\/>/);
  assert.match(workspace, /busyLabel="Menyimpan jadwal…">Simpan jadwal<\/SubmitButton>\s*<SubmitFeedback feedback=\{draftFeedback\}\/>/);
  // Brief/profile/quality/catalog submits spin too.
  assert.match(workspace, /busyLabel="Menyimpan…"><Sparkles size=\{16\}\/> Mulai produksi<\/SubmitButton>/);
  assert.match(read('src/components/catalog.tsx'), /busy=\{submitting\} busyLabel="Menyimpan…">Simpan produk<\/SubmitButton>/);
});

test('panel action buttons spin while working (retry, reschedule, rescan, fix, cleanup)', () => {
  const pc = read('src/components/pc-status.tsx');
  assert.match(pc, /busy=\{state === 'busy'\} busyLabel="Memproses…"/);
  assert.match(pc, /busy=\{state === 'sending'\} busyLabel="Mengirim…"/);
  assert.match(pc, /busy=\{busy\} busyLabel="Memperbaiki…"/);
  const cleanup = read('src/components/error-cleanup.tsx');
  assert.match(cleanup, /busy=\{busy\} busyLabel="Membersihkan…"/);
  assert.match(cleanup, /<SubmitFeedback feedback=\{message\}\/>/);
});
