import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('scan creates a free project so credits can be read per account', () => {
  const flow = read('connector/flow-accounts.mjs');
  assert.match(flow, /openFirstProject\(port, authUser, \{ create: allowProjectCreate, deadline, expectedAccount: state\.account \}\)/);
  assert.doesNotMatch(flow, /create: false/);
  // Newer Flow home hides New project behind the Projects tab.
  assert.match(flow, /PROJECTS_TAB/);
  assert.match(flow, /buat\|tambah/);
  // Deadline while opening a project is a failure, not a truthy object.
  assert.match(flow, /timeout membuka proyek/);
});

test('waiting reason has a direct action and approval kicks the queue', () => {
  const pc = read('src/components/pc-status.tsx');
  assert.match(pc, /StoryboardActionButton/);
  assert.match(pc, />Tinjau<\/button>/);
  assert.match(pc, /waitingDraftId/);
  const route = read('src/app/api/production/storyboard/route.ts');
  assert.match(route, /approve_all/);
  assert.match(route, /regenerate_blocking/);
  assert.match(route, /render_now/);
  assert.match(route, /autoEnqueueScheduledDrafts\(\)/);
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /approveStoryboardDraft/);
  assert.match(store, /regenerateBlockingStoryboardScenes/);
});

test('storyboard buttons: Regenerate label only, one row with Setujui', () => {
  const board = read('src/components/storyboard.tsx');
  assert.match(board, />Regenerate<\/SubmitButton>/);
  assert.doesNotMatch(board, />Regenerate scene<\/button>/);
  assert.match(board, /Setujui storyboard &amp; render/);
  assert.match(board, /Render sekarang/);
});
