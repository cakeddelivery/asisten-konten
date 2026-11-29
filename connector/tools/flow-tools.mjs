// Prints what the Flow pilot (the MCP server in renderer.json "pilot") offers: its tools and the exact fields of
// flow_generate, including whether it can make images. Spends nothing and does not touch Chrome.
//
//   node tools/flow-tools.mjs
//
// Send the output to whoever maintains Asiko: character images through Flow are built on exactly these fields.
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { readRenderSettings } from "../flow-renderer.mjs";

const root = process.env.ASKO_CONNECTOR_HOME || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "AsKO", "connector");
const settings = await readRenderSettings(join(root, "renderer.json"));
if (!settings.pilot) { console.error("GAGAL: renderer.json belum ada atau tanpa \"pilot\""); process.exit(1); }
const requirePilot = createRequire(join(settings.pilot, "package.json"));
const { Client } = requirePilot("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = requirePilot("@modelcontextprotocol/sdk/client/stdio.js");
const client = new Client({ name: "asiko-flow-tools", version: "1" });
// A port nobody listens on: listing tools never needs Chrome, and the pilot must not launch a browser for this.
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(settings.pilot, "dist", "index.js")], cwd: settings.pilot,
  env: { ...process.env, FLOW_MCP_OUTPUT: settings.output || join(homedir(), "flow-mcp-out"), FLOW_MCP_CDP_PORT: "9" } }));
try {
  const { tools } = await client.listTools();
  console.log("TOOLS: " + tools.map(tool => tool.name).join(", "));
  for (const name of ["flow_generate", "flow_wait", "flow_status"]) {
    const tool = tools.find(item => item.name === name);
    if (!tool) { console.log(`\n${name}: (tidak ada)`); continue; }
    console.log(`\n=== ${name} ===\n${tool.description ?? ""}\n${JSON.stringify(tool.inputSchema, null, 1)}`);
  }
} finally { await client.close().catch(() => {}); }
