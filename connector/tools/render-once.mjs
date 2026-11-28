// Manual end-to-end test of the Flow renderer, without the AsKO server, a scheduled draft or TikTok.
// It uses the same renderer.json, profiles.json and renderer code as the worker.
//
//   node tools/render-once.mjs                 check only: plan + Flow balance, spends nothing
//   node tools/render-once.mjs --yes           really render (spends Flow credits)
//
// Options: --profile <id>  --duration 10|15|20|25|30 (default 10)  --resolution 360p|720p (default 360p)
//          --brief <file.json> (fields: title, persona, goal, audience, tone, restrictions, cta, voice)
// Stop the connector (Ctrl+C) before running this: its account check opens a panel in the same Flow tab
// and would interrupt the render. The Chrome windows it opened keep running.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRenderer, readRenderSettings } from "../flow-renderer.mjs";
import { buildScenes, flowCredits, videoDurations } from "../flow-prompt.mjs";

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : undefined; };
const confirmed = args.includes("--yes");
const die = message => { console.error("GAGAL: " + message); process.exit(1); };

const root = process.env.ASKO_CONNECTOR_HOME || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "AsKO", "connector");
const settings = await readRenderSettings(join(root, "renderer.json"));
if (!settings.pilot) die(`renderer.json belum ada atau tanpa "pilot" (${join(root, "renderer.json")})`);
if (!settings.output) die('renderer.json belum berisi "output"');

const profiles = await readFile(join(root, "profiles.json"), "utf8").then(JSON.parse, () => []);
const wanted = option("profile");
const profile = wanted ? profiles.find(p => p.id === wanted) : profiles.find(p => Number.isInteger(p.cdpPort));
if (!profile) die(wanted ? `profil "${wanted}" tidak ada di profiles.json` : "belum ada profil dengan cdpPort; buka profil sekali lewat connector");
if (!Number.isInteger(profile.cdpPort)) die(`profil "${profile.id}" belum punya cdpPort; buka sekali lewat connector`);

const duration = Number(option("duration") ?? 10);
if (!videoDurations.includes(duration)) die(`durasi harus salah satu dari ${videoDurations.join(", ")}`);
const resolution = option("resolution") === "720p" ? "720p" : "360p";
const brief = option("brief") ? JSON.parse(await readFile(option("brief"), "utf8")) : {
  title: "Botol minum stainless 600 ml", persona: "SELLER", goal: "Tunjukkan botol tetap dingin seharian",
  audience: "Pekerja kantoran dan anak kuliah", tone: "Santai dan hangat", restrictions: "Tanpa klaim medis",
  cta: "Keranjang kuning", voice: "female",
};

const plan = buildScenes(brief, { duration, resolution, voice: brief.voice === "male" ? "male" : "female", character: settings.character });
if (plan.error || !plan.scenes?.length) die("brief tidak bisa direncanakan: " + (plan.error ?? "tanpa adegan"));
const needed = plan.scenes.reduce((sum, scene) => sum + flowCredits(scene.duration, resolution), 0);
console.log(`Profil ${profile.id} (CDP ${profile.cdpPort}) · ${duration} dtk ${resolution} · ${plan.scenes.length} klip · perkiraan ${needed} kredit`);

if (!confirmed) {
  // Free check: ask the pilot for the Flow tab's state, exactly like the renderer does before spending anything.
  const require = createRequire(join(settings.pilot, "package.json"));
  let Client, StdioClientTransport;
  try {
    ({ Client } = require("@modelcontextprotocol/sdk/client/index.js"));
    ({ StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js"));
  } catch { die(`"pilot" (${settings.pilot}) bukan folder pilot Flow: @modelcontextprotocol/sdk tidak ditemukan. Jalankan npm install di folder itu atau perbaiki path-nya`); }
  const client = new Client({ name: "asko-render-once", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(settings.pilot, "dist", "index.js")],
    cwd: settings.pilot, env: { FLOW_MCP_OUTPUT: settings.output, FLOW_MCP_CDP_PORT: String(profile.cdpPort) } }));
  try {
    const response = await client.callTool({ name: "flow_status", arguments: {} });
    if (response.isError) die("flow_status: " + String(response.content?.[0]?.text ?? "").slice(0, 300));
    const { flow } = JSON.parse(response.content[0].text);
    console.log(`Flow: login=${!!flow?.signedIn} proyek=${!!flow?.inProject} kredit=${flow?.credits_remaining}`);
    if (!flow?.signedIn || !flow?.inProject) die("Flow belum siap: login dan buka sebuah proyek di jendela Chrome profil ini");
    if (!(flow.credits_remaining >= needed)) die(`kredit kurang (${flow.credits_remaining} < ${needed})`);
    console.log("Siap. Jalankan lagi dengan --yes untuk render sungguhan (memakai kredit).");
  } finally { await client.close().catch(() => {}); }
  process.exit(0);
}

const renderer = createRenderer({ ...settings, includeReferences: false });
const job = { id: "test" + Date.now().toString(36), brief, duration, resolution };
console.log(`Render dimulai (proyek Flow AsKO-${job.id.slice(0, 8)}). Ini bisa makan beberapa menit...`);
try {
  const result = await renderer.render(job, profile);
  console.log("BERHASIL");
  for (const clip of result.clips) console.log(`  ${clip.file} (${clip.duration} dtk, ${clip.bytes.length} byte)`);
  console.log(`Kredit: perkiraan ${result.billing.estimated}, ditagih Flow ${result.billing.charged}, saldo ${result.billing.balanceBefore} -> ${result.billing.balanceAfter}`);
} catch (error) {
  console.error("GAGAL: " + error.message);
  if (error.billing) console.error("Kredit yang sudah terpakai: " + JSON.stringify(error.billing));
  process.exit(1);
}
