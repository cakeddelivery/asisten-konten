import { homedir } from 'node:os';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const [pilot, output, project] = process.argv.slice(2);
const requirePilot = createRequire(join(pilot, 'package.json'));
const { Client } = requirePilot('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = requirePilot('@modelcontextprotocol/sdk/client/stdio.js');
const multi = process.env.ASKO_FLOW_MULTI_PILOT === 'true';
const sessions = [
  {label: 'A', home: process.env.ASKO_FLOW_SESSION_A ?? join(homedir(), '.flow-mcp'), port: '9333', studio: '8787'},
  ...(multi ? [{label: 'B', home: process.env.ASKO_FLOW_SESSION_B ?? join(process.env.LOCALAPPDATA, 'AsKO', 'flow-session-b'), port: '9334', studio: '8788'}] : []),
];
const reference = process.env.ASKO_FLOW_REFERENCE ?? join(homedir(), 'flow-mcp-out', 'AsKO-character-pilot', 'scene-01.jpeg');
if (multi) await access(reference);
const clients = [];

async function call(client, name, args = {}) {
  const response = await client.callTool({name, arguments: args});
  if (response.isError) throw new Error(response.content[0]?.text ?? name);
  return JSON.parse(response.content[0].text);
}

try {
  const ready = [];
  for (const session of sessions) {
    const client = new Client({ name: 'asko-rani-pilot', version: '1' });
    clients.push(client);
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [join(pilot, 'dist', 'index.js')], cwd: pilot,
        env: { FLOW_MCP_OUTPUT: output, ...(multi ? { FLOW_MCP_HOME: session.home, FLOW_MCP_CDP_PORT: session.port, FLOW_MCP_PORT: session.studio } : {}) },
      }));
      const {flow} = await call(client, 'flow_status');
      if (flow.signedIn && flow.inProject && Number.isFinite(flow.credits_remaining) && flow.credits_remaining >= 12) {
        ready.push({client, label: session.label, credits: flow.credits_remaining});
      }
    } catch { /* An unavailable session is skipped before any paid operation. */ }
  }
  ready.sort((a, b) => b.credits - a.credits);
  const selected = ready[0];
  if (!selected) throw new Error('No Flow session can fund this clip');
  const {client} = selected;
  const name = 'AsKO Pilot Rani';
  if (!multi) {
    const cast = await call(client, 'flow_characters');
    if (!JSON.stringify(cast).includes(name)) throw new Error('Rani missing from Flow project');
  }
  if (process.env.ASKO_FLOW_CHECK_ONLY === 'true') {
    console.log(JSON.stringify({selected: selected.label, credits: selected.credits}));
  } else {
  const queued = await call(client, 'flow_generate', {project, scenes: [{
    type: 'video', model: 'Omni 1.2 Flash', aspect_ratio: '9:16', resolution: '720p',
    duration: 4, variants: 1, max_credits: 12, retries: 0,
    reference_images: [multi ? reference : 'asset:' + name],
    prompt: 'Rekaman live-action vertikal. Gunakan karakter referensi Rani sebagai subjek utama dan pertahankan wajah serta rambutnya. Rani tersenyum singkat sambil berdiri di dekat jendela, cahaya pagi alami, kamera diam setinggi mata, fokus pada wajah, tanpa teks, dengan suara ruangan alami.',
  }]});
  const id = queued.jobs[0].id;
  for (let attempt = 0; attempt < 6; attempt++) {
    const state = await call(client, 'flow_wait', {job_ids: [id], timeout_seconds: 20});
    if (!state.finished) continue;
    if (state.jobs[0]?.status !== 'done' || !state.jobs[0]?.files?.length) {
      throw new Error(state.jobs[0]?.error ?? 'Flow job failed');
    }
    console.log(JSON.stringify({id, credits: state.jobs[0].credits, files: state.jobs[0].files}));
    break;
  }
  }
} finally {
  await Promise.allSettled(clients.map(client => client.close()));
}
