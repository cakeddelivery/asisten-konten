// Fetches clips that already exist in the open Flow project. Spends no credits.
// Usage: node scripts/flow-fetch-existing.mjs <pilotDir> <outputDir> <request.json>
// The request file holds { project, titles: string[] }; without titles it only lists the project's videos.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const [pilot, output, requestFile] = process.argv.slice(2);
if (!pilot || !output) throw new Error('usage: flow-fetch-existing.mjs <pilotDir> <outputDir> <request.json>');
const { project = '', titles = [] } = requestFile ? JSON.parse(readFileSync(requestFile, 'utf8').replace(/^\uFEFF/, '')) : {};
const requirePilot = createRequire(join(pilot, 'package.json'));
const { Client } = requirePilot('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = requirePilot('@modelcontextprotocol/sdk/client/stdio.js');
const call = async (client, name, args = {}) => {
  const response = await client.callTool({ name, arguments: args });
  if (response.isError) throw new Error(response.content[0]?.text ?? name);
  return JSON.parse(response.content[0].text);
};
const strip = text => String(text).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 300);
const report = { project, titles, fetched: [], errors: [] };
const client = new Client({ name: 'asko-flow-fetch', version: '1' });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(pilot, 'dist', 'index.js')], cwd: pilot,
    env: { FLOW_MCP_OUTPUT: output, FLOW_MCP_CDP_PORT: process.env.FLOW_MCP_CDP_PORT ?? '9333' } }));
  report.creditsBefore = (await call(client, 'flow_status'))?.flow?.credits_remaining ?? null;
  if (!titles.length) report.media = await call(client, 'flow_assets', { kind: 'video' });
  mkdirSync(output, { recursive: true });
  for (const title of titles) {
    try { report.fetched.push({ title, ...(await call(client, 'flow_download', { project, assets: [title] })) }); }
    catch (error) { report.errors.push({ title, error: strip(error?.message ?? error) }); }
  }
} catch (error) { report.errors.push({ error: strip(error?.message ?? error) }); }
finally { await client.close().catch(() => {}); }
writeFileSync(join(output, 'fetch-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
