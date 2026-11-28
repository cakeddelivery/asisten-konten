// Renders one video through the real Flow pilot using the production prompt builder, then reports what Flow
// actually charged and what it produced. Costs real credits: 15 s at 720p is about 45.
// Usage: node scripts/flow-live-test.mjs <pilotDir> <outputDir> [duration] [resolution]
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { buildScenes } from '../connector/flow-prompt.mjs';

const [pilot, output, durationArg = '15', resolutionArg = '720p'] = process.argv.slice(2);
if (!pilot || !output) throw new Error('usage: flow-live-test.mjs <pilotDir> <outputDir> [duration] [resolution]');
const duration = Number(durationArg);
const resolution = resolutionArg === '360p' ? '360p' : '720p';
// With --check nothing is generated and no credit is spent: it only reports the session and the planned clips.
const checkOnly = process.argv.includes('--check');
const requirePilot = createRequire(join(pilot, 'package.json'));
const { Client } = requirePilot('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = requirePilot('@modelcontextprotocol/sdk/client/stdio.js');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const brief = { title: 'Kopi Susu Aren', goal: 'Memperkenalkan rasa kopi susu aren yang lembut', audience: 'Pekerja kantoran',
  tone: 'Tenang', persona: 'SELLER', restrictions: '', cta: 'Keranjang kuning', duration: String(duration) };
const character = process.env.ASKO_FLOW_CHARACTER ?? 'AsKO Pilot Rani';
const project = 'AsKO-LiveTest-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const call = async (client, name, args = {}) => {
  const response = await client.callTool({ name, arguments: args });
  if (response.isError) throw new Error(response.content[0]?.text ?? name);
  return JSON.parse(response.content[0].text);
};

const client = new Client({ name: 'asko-flow-live-test', version: '1' });
const report = { project, duration, resolution, character };
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(pilot, 'dist', 'index.js')], cwd: pilot,
    env: { FLOW_MCP_OUTPUT: output, FLOW_MCP_CDP_PORT: process.env.FLOW_MCP_CDP_PORT ?? '9333' } }));
  const { flow } = await call(client, 'flow_status');
  report.before = flow;
  if (!flow?.signedIn || !flow?.inProject) throw new Error('flow_not_ready');

  const plan = buildScenes(brief, { duration, resolution, voice: 'female', character });
  if (plan.error) throw new Error('plan_error: ' + plan.error);
  report.plan = { clips: plan.scenes.map(scene => scene.duration), estimatedCredits: plan.estimatedCredits, plan: plan.plan };
  if (flow.credits_remaining < plan.estimatedCredits) throw new Error('insufficient_credits');
  if (checkOnly) { console.log(JSON.stringify(report, null, 2)); await client.close().catch(() => {}); process.exit(0); }
  mkdirSync(output, { recursive: true });
  // The full prompt of every clip is saved, so it can be compared with what Flow produced.
  writeFileSync(join(output, project + '-prompts.json'), JSON.stringify(plan.scenes.map(scene => ({ duration: scene.duration, technique: scene.technique, prompt: scene.prompt })), null, 2));

  const credits = scene => plan.estimatedCredits * scene.duration / duration;
  const queued = await call(client, 'flow_generate', { project, scenes: plan.scenes.map(scene => ({
    type: 'video', model: scene.model, aspect_ratio: scene.aspect_ratio, resolution,
    duration: scene.duration, variants: 1, max_credits: credits(scene), retries: 0,
    reference_images: scene.reference_images, technique: scene.technique, on_screen_text: false, prompt: scene.prompt,
  })) });
  const ids = (queued?.jobs ?? []).map(job => job.id).filter(Boolean);
  if (ids.length !== plan.scenes.length) throw new Error('queue_failed');

  let state;
  for (let attempt = 0; attempt < 18; attempt++) {
    state = await call(client, 'flow_wait', { job_ids: ids, timeout_seconds: 25 });
    if (state?.finished) break;
  }
  report.results = (state?.jobs ?? []).map(job => ({ id: job.id, status: job.status, error: job.error ?? null, credits: job.credits ?? null, files: job.files ?? [] }));
  for (const job of report.results) for (const file of job.files ?? []) { try { job.bytes = statSync(file).size; } catch { /* reported as is */ } }
  report.after = (await call(client, 'flow_status').then(r => r?.flow, () => null));
  report.charged = report.results.reduce((sum, job) => sum + (Number.isFinite(job.credits) ? job.credits : 0), 0);
} catch (error) {
  report.error = String(error?.message ?? error).slice(0, 300);
} finally {
  await client.close().catch(() => {});
}
writeFileSync(join(output, project + '-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
