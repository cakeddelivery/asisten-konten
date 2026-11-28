import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readWorkerSettings } from '../connector/connector-worker.mjs';
import { readRenderSettings } from '../connector/flow-renderer.mjs';

// Windows PowerShell 5 (`Set-Content -Encoding utf8`) writes a byte order mark; the settings must still be read.
test('connector settings files are read with or without a UTF-8 BOM', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const bom of ['', '\uFEFF']) {
    writeFileSync(join(dir, 'worker.json'), bom + JSON.stringify({ server: 'http://127.0.0.1:3000', askoPassword: 'secret' }));
    writeFileSync(join(dir, 'renderer.json'), bom + JSON.stringify({ pilot: 'C:\\pilot', output: 'C:\\out', character: '' }));
    assert.deepEqual(await readWorkerSettings(join(dir, 'worker.json')), { server: 'http://127.0.0.1:3000', password: 'secret' });
    assert.deepEqual(await readRenderSettings(join(dir, 'renderer.json')), { pilot: 'C:\\pilot', output: 'C:\\out', character: '' });
  }
});
