import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getConnectorJob, listConnectorJobs, regenerateHeldConnectorJob } from '../src/lib/connector-jobs';
import { approveHeldPost, enqueueDirectJob, listDirectJobs } from '../src/lib/tiktok-direct-queue';
import { buildScenes } from '../connector/flow-prompt.mjs';

test('regenerate supersedes QC-held post once and carries QC reason to repair prompt', t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-regen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'db.sqlite');
  process.env.ASKO_STORAGE_KEY = '0'.repeat(64);
  const draftId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const heldId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const reason = 'Produk di video beda dengan foto produk. Klip 1: tas jadi lebih besar dari foto';
  enqueueDirectJob(heldId, 'browser:diana.livina', 'Caption', Date.now() + 3600_000, 15,
    Buffer.from('video'), draftId, undefined, reason, 'diana');

  const regenerated = regenerateHeldConnectorJob(draftId, 15, '720p', Date.now() + 3600_000)!;
  assert.ok(regenerated.id);
  assert.equal(regenerated.repairNote, reason);
  assert.equal(getConnectorJob(regenerated.id)?.repairNote, reason);
  assert.equal(listConnectorJobs(10).filter(job => job.draftId === draftId && job.state === 'queued').length, 1);

  // Old held video can no longer be approved, and a second regenerate
  // click cannot queue another paid render.
  assert.equal(approveHeldPost(draftId), false);
  assert.equal(regenerateHeldConnectorJob(draftId, 15, '720p', Date.now() + 3600_000), undefined);
  const old = listDirectJobs().find(job => job.id === heldId)!;
  assert.equal(old.state, 'superseded');
  assert.equal(old.has_media, 0);
  assert.equal(old.error_code, 'qc_regenerated');

  const planned = buildScenes({
    title: 'Tas Tote Bag Wanita', persona: 'SELLER', duration: '15',
    product: { name: 'Tas Tote Bag Wanita', knowledge: 'tas tote suede' },
  }, { duration: 15, resolution: '720p', repairNote: reason });
  assert.ok(planned.scenes.length > 0);
  assert.match(planned.scenes[0].prompt, /REPAIR REGENERATION/);
  assert.match(planned.scenes[0].prompt, /tas jadi lebih besar dari foto/);
  assert.match(planned.scenes[0].prompt, /hook close-up/i);
});
