// Diagnostic: asks the Flow pilot for its own view of the tab (the same way the connector's renderer does).
// Usage: node scripts/probe-flow-status.mjs [cdpPort]
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = Number(process.argv[2] ?? 9333);
const settings = JSON.parse(await readFile(join(process.env.LOCALAPPDATA, 'AsKO', 'connector', 'renderer.json'), 'utf8'));
const require = createRequire(join(settings.pilot, 'package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const client = new Client({ name: 'asko-probe', version: '1' });
await client.connect(new StdioClientTransport({
  command: process.execPath, args: [join(settings.pilot, 'dist', 'index.js')], cwd: settings.pilot,
  env: { FLOW_MCP_OUTPUT: settings.output, FLOW_MCP_CDP_PORT: String(port) },
}));
try {
  for (const [name, args] of [['flow_status', { detailed: true }], ['flow_assets', {}]]) {
    try {
      const response = await client.callTool({ name, arguments: args });
      console.log(`\n=== ${name} (isError=${!!response.isError}) ===`);
      console.log(String(response.content?.[0]?.text ?? '').slice(0, 1500));
    } catch (error) { console.log(`\n=== ${name} THREW: ${error.message}`); }
  }
} finally { await client.close(); }