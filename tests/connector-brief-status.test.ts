import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CONNECTOR_BRIEF_RELEASE, CONNECTOR_BRIEF_VERSION, briefStateOf } from '../src/lib/connector-brief';
import { claimConnectorJobById, createConnectorJob, getConnectorJob, readConnectorStatus, recordConnectorStatus } from '../src/lib/connector-jobs';
import { connectorFiles, connectorRelease, connectorVersion } from '../src/lib/connector-bundle';
import { machineVersionText, renderProvenanceText } from '../src/components/pc-status';

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-brief-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'db.sqlite');
}

test('connector VERSION was bumped so auto-update can take the brief bundle', () => {
  const version = Number(readFileSync(join(process.cwd(), 'connector/VERSION'), 'utf8').trim());
  assert.equal(version, CONNECTOR_BRIEF_RELEASE);
  assert.ok(version > 2026121603);
  const files = connectorFiles(join(process.cwd(), 'connector'));
  assert.equal(connectorRelease(files), CONNECTOR_BRIEF_RELEASE);
  assert.match(connectorVersion(files), /^[0-9a-f]{16}$/);
  assert.ok(files.some(file => file.path === 'brief-version.mjs'));
  const brief = files.find(file => file.path === 'brief-version.mjs')!.bytes.toString('utf8');
  assert.match(brief, new RegExp(CONNECTOR_BRIEF_VERSION));
});

test('machine status carries version, hash and brief state per machine', t => {
  setup(t);
  recordConnectorStatus({ machine: 'DESKTOP-PC', version: '0123456789abcdef', release: CONNECTOR_BRIEF_RELEASE,
    briefVersion: CONNECTOR_BRIEF_VERSION, profiles: [], worker: { running: true, configured: true, renderer: true, busy: false } });
  recordConnectorStatus({ machine: 'VM-OLD', version: 'aaaaaaaaaaaaaaaa', release: 2026121603,
    profiles: [], worker: { running: true, configured: true, renderer: true, busy: false } });
  const status = readConnectorStatus()!.status as { machines: { machine: string; version?: string; release?: number; briefVersion?: string }[] };
  const pc = status.machines.find(item => item.machine === 'DESKTOP-PC')!;
  const vps = status.machines.find(item => item.machine === 'VM-OLD')!;
  assert.equal(pc.briefVersion, CONNECTOR_BRIEF_VERSION);
  assert.match(machineVersionText(pc), /brief terbaru aktif/);
  assert.match(machineVersionText(vps), /brief terbaru belum aktif/);
  assert.equal(briefStateOf({}), 'unknown');
});

test('claim records render provenance and legacy renders stay unknown', t => {
  setup(t);
  const draftId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const { id } = createConnectorJob(draftId, 15, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(id, Date.now(), 'DESKTOP-PC', {
    machine: 'DESKTOP-PC', release: CONNECTOR_BRIEF_RELEASE,
    hash: '0123456789abcdef', briefVersion: CONNECTOR_BRIEF_VERSION,
  })!;
  assert.equal(claimed.renderMachine, 'DESKTOP-PC');
  assert.equal(getConnectorJob(id)?.renderBrief, CONNECTOR_BRIEF_VERSION);
  assert.match(renderProvenanceText({ draftId, scheduledAt: new Date().toISOString(), state: 'post_failed', reason: 'qc_failed',
    render: { renderedAt: Date.now(), machine: 'DESKTOP-PC', release: CONNECTOR_BRIEF_RELEASE,
      hash: '0123456789abcdef', briefVersion: CONNECTOR_BRIEF_VERSION } }), /brief terbaru aktif/);
  assert.match(renderProvenanceText({ draftId, scheduledAt: new Date().toISOString(), state: 'post_failed', reason: 'qc_failed' }),
    /tidak bisa diklaim memakai brief terbaru/);
});

test('status panel CSS contains the overlay horizontally', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
  assert.match(css, /\.pc-pop\{width:min\(420px,calc\(100dvw - 24px\)\);max-width:calc\(100dvw - 24px\);overflow-x:hidden\}/);
  assert.match(css, /\.pc-menu \.status-chip\{max-width:min\(220px,42vw\);overflow:hidden\}/);
  assert.match(css, /\.pc-pop \.account-close\{position:sticky/);
});
