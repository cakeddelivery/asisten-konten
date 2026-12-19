import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildScenes, flowCredits, maxClipsPerVideo, videoDurations } from "./flow-prompt.mjs";
import { buildFoodReview, isFoodReview } from "./food-review.mjs";

// Renders a job's clip in Google Flow by driving the proven Flow pilot over its MCP SDK, the same way
// scripts/flow-rani-pilot.mjs does. Credits are never spent blindly: the session's balance is read first and
// Flow's own quote is checked against max_credits by the pilot before anything is generated.
// A culinary review is filmed as nine shots, one Flow clip each.
export const maxFoodClips = 9;
export const renderDefaults = { pilot: "", output: "", character: "", waitSeconds: 20, attempts: 24 };

function fail(code, extra = {}) { return Object.assign(new Error(code), { fail: true, ...extra }); }

// A prompt Flow refused on policy grounds is retried once in a calmer wording. Google does not say which phrase
// tripped its filter, so the retry removes the wording most often flagged in a close-up of a person (the slap/clap
// "so the sound hits first", pores and imperfections, the "real voice and the real sound of the action") while
// keeping the same action, line and timing. Nothing else about the scene changes.
function calmPrompt(prompt) {
  return prompt
    .replace(/,? right up close to the lens, so the sound hits first/g, ', close to the lens')
    .replace(/,? hard enough to make the frame shake/g, '')
    .replace(/hard enough to make the frame shake,?/g, '')
    .replace(/true-to-life skin with visible pores and small imperfections, /g, 'natural skin, ')
    .replace(/realistic hands with five fingers, /g, 'natural hands, ')
    .replace(/her real voice and the real sound of the action \(the slap, the click, the pour\)/g, 'her own voice')
    .replace(/his real voice and the real sound of the action \(the slap, the click, the pour\)/g, 'his own voice')
    .replace(/slams /g, 'sets ')
    .replace(/with a satisfying slap/g, 'gently')
    .replace(/\s+/g, ' ')
    .trim();
}

// Lazily imports the pilot's MCP client from the pilot's own node_modules and attaches to the connector's Chrome.
async function clientFor(settings, profile) {
  if (!settings.pilot) throw fail("pilot_not_configured");
  const require = createRequire(join(settings.pilot, "package.json"));
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "asko-local-connector", version: "1" });
  // The pilot attaches to an already-running Chrome over FLOW_MCP_CDP_PORT. The connector launched that Chrome
  // (its own profile directory and CDP port), so only the port is passed: FLOW_MCP_HOME is left alone, because
  // it tells the pilot where to launch a *new* Chrome and would otherwise open a second browser on the same profile.
  if (!Number.isInteger(profile?.cdpPort)) throw fail("profile_port_missing");
  const env = { FLOW_MCP_OUTPUT: settings.output, FLOW_MCP_CDP_PORT: String(profile.cdpPort) };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(settings.pilot, "dist", "index.js")], cwd: settings.pilot, env }));
  return client;
}

export function createRenderer(options = {}) {
  const settings = { ...renderDefaults, ...options };
  // A test supplies its own MCP client factory; production uses the pilot's SDK (clientFor below).
  const connect = options.connect ?? clientFor;
  // `characterAsset: false` (production): the Flow character asset is not referenced, because Flow's asset picker is
  // not reliable in every project and a picker timeout would block a whole scheduled video. The presenter is then
  // described in words, and only the photos on this machine (the product, the active background) are references.
  const characterAsset = options.characterAsset !== false;

  async function callTool(client, name, args = {}) {
    const response = await client.callTool({ name, arguments: args });
    if (response.isError) throw fail(String(response.content[0]?.text ?? name).slice(0, 120));
    return JSON.parse(response.content[0].text);
  }

  // Attaches to the profile's Chrome and reads Flow's state, before anything is generated. Whatever goes wrong here
  // (the pilot cannot attach over CDP, Chrome does not answer, the MCP server crashes) has cost no credits: it is
  // reported as flow_unreachable, which the server retries by itself, instead of a raw error the server must treat
  // as a render that may have been paid for.
  const knownBeforeSpend = new Set(["flow_not_ready", "insufficient_credits", "flow_balance_wait", "pilot_not_configured", "profile_port_missing"]);
  async function openFlow(profile, needed) {
    let client;
    try {
      client = await connect(settings, profile);
      const { flow } = await callTool(client, "flow_status");
      if (!flow?.signedIn || !flow?.inProject) throw fail("flow_not_ready", { signedIn: !!flow?.signedIn, inProject: !!flow?.inProject });
      // An unreadable balance is not a proven-insufficient one: it parks
      // as flow_balance_wait (retry after the next scan) instead of the
      // permanent-looking insufficient_credits failure.
      if (needed !== undefined && !Number.isFinite(flow.credits_remaining))
        throw fail("flow_balance_wait", { wait: true, charged: 0 });
      if (needed !== undefined && flow.credits_remaining < needed) throw fail("insufficient_credits");
      return { client, flow };
    } catch (error) {
      await client?.close().catch(() => {});
      if (error?.fail && knownBeforeSpend.has(error.message)) throw error;
      throw fail("flow_unreachable", { detail: String(error?.message ?? error).slice(0, 200) });
    }
  }

  // The scenes of a job, as render and retake both need them (the same plan, so a retaken shot matches its slot).
  function planFor(job) {
    if (!job?.brief) throw fail("brief_missing");
    const duration = Number(job.duration);
    // A culinary review (Review kuliner) has its own fixed nine shots, each as long as its sentence.
    const food = isFoodReview(job.brief);
    // Only the lengths the server offers: anything else could not be planned into whole clips.
    if (!food && !videoDurations.includes(duration)) throw fail("invalid_duration");
    const resolution = job.resolution === "720p" ? "720p" : "360p";
    // WHO speaks comes from the account's profile (job.brief.voice), so the voice follows the character chosen
    // there. settings.character may still name the Flow character to use; it cannot change the gender.
    const voice = job.brief.voice === "male" ? "male" : "female";
    // The character named in Karakter (on the dashboard) wins over the connector's own setting.
    const character = typeof job.brief.character === "string" && job.brief.character.trim() ? job.brief.character.trim().slice(0, 60) : settings.character;
    // The look written for a character made in Asiko keeps the same face in every scene without a Flow asset.
    const look = typeof job.brief.characterLook === "string" ? job.brief.characterLook.trim().slice(0, 500) : "";
    const setting = typeof job.brief.settingLook === "string" ? job.brief.settingLook.trim().slice(0, 500) : "";
    const planned = food ? buildFoodReview(job.brief, { resolution, voice, character, look, setting, dialect: job.brief.dialect, characterAsset })
      : buildScenes({ ...job.brief, cta: job.brief.cta ?? "" }, { duration, resolution, voice, character, look, setting, characterAsset, repairNote: job.repairNote });
    if (planned.error || !planned.scenes?.length) throw fail("invalid_duration");
    const { scenes } = planned;
    const sceneCredits = scene => flowCredits(scene.duration, resolution);
    const needed = scenes.reduce((sum, scene) => sum + sceneCredits(scene), 0);
    if (scenes.length > (food ? maxFoodClips : maxClipsPerVideo)) throw fail("too_many_scenes");
    return { food, resolution, planned, scenes, sceneCredits, needed };
  }

  const sceneJob = (scene, resolution, prompt, maxCredits) => ({
    type: "video", model: scene.model, aspect_ratio: scene.aspect_ratio, resolution,
    duration: scene.duration, variants: 1, max_credits: maxCredits, retries: 0,
    ...(scene.reference_images?.length ? { reference_images: scene.reference_images } : {}),
    technique: scene.technique, on_screen_text: false, prompt,
  });

  // RETAKE of shots a visual check rejected (Review kuliner): only those shots, once, in the same Flow project, with
  // the reason added to their prompt. Returns the new clips by shot index; a shot that fails again is left out (the
  // caller keeps the first take). Every credit Flow charged is in `billing`.
  async function retake(job, profile, shots) {
    const { resolution, scenes, sceneCredits } = planFor(job);
    const wanted = (Array.isArray(shots) ? shots : []).filter(shot => Number.isInteger(shot?.index) && scenes[shot.index]).slice(0, 4);
    if (!wanted.length) return { clips: [], billing: { scenes: [], estimated: 0, charged: 0 } };
    const needed = wanted.reduce((sum, shot) => sum + sceneCredits(scenes[shot.index]), 0);
    const { client } = await openFlow(profile, needed);
    try {
      const reason = shot => (Array.isArray(shot.problems) && shot.problems.length ? shot.problems.join("; ") : "the presenter did not match the reference").slice(0, 200);
      const queued = await callTool(client, "flow_generate", { project: "AsKO-" + job.id.slice(0, 8), scenes: wanted.map(shot => {
        const scene = scenes[shot.index];
        return sceneJob(scene, resolution, scene.prompt + " RETAKE: the previous take was rejected because: " + reason(shot)
          + ". Fix exactly that and keep everything else as described.", sceneCredits(scene));
      }) });
      const ids = (queued?.jobs ?? []).map(item => item.id).filter(Boolean);
      if (ids.length !== wanted.length) throw fail("flow_queue_failed");
      let state;
      for (let attempt = 0; attempt < settings.attempts; attempt++) {
        state = await callTool(client, "flow_wait", { job_ids: ids, timeout_seconds: settings.waitSeconds });
        if (state?.finished) break;
      }
      const byId = new Map((Array.isArray(state?.jobs) ? state.jobs : []).filter(item => item?.id).map(item => [item.id, item]));
      const clips = [];
      const billing = [];
      for (const [n, shot] of wanted.entries()) {
        const item = byId.get(ids[n]);
        const scene = scenes[shot.index];
        billing.push({ scene: shot.index + 1, seconds: scene.duration, estimated: sceneCredits(scene),
          charged: Number.isFinite(item?.credits) ? item.credits : null, retake: true, status: item?.status ?? "missing" });
        const file = item?.status === "done" ? (item.files ?? []).find(name => /\.(mp4|mov)$/i.test(name)) : undefined;
        const bytes = file ? new Uint8Array(await readFile(file).catch(() => Buffer.alloc(0))) : undefined;
        if (bytes?.length) clips.push({ index: shot.index, bytes, duration: scene.duration, finalDuration: scene.finalDuration ?? scene.duration, file });
      }
      return { clips, billing: { scenes: billing, estimated: needed, charged: billing.reduce((sum, item) => sum + (item.charged ?? 0), 0) } };
    } finally { await client.close().catch(() => {}); }
  }

  // The pilot failed while setting up the first generation (for example Flow changed its page and a button the
  // pilot clicks is gone). When the balance is still exactly what it was before, nothing was generated: the failure
  // is reported as flow_ui_changed, which the server retries later by itself, instead of a raw error it must treat
  // as a render that may have been paid for. Any other case keeps the original error.
  async function unspent(client, flow, error) {
    if (!error?.fail || !Number.isFinite(flow?.credits_remaining)) throw error;
    const now = await callTool(client, "flow_status").then(r => r?.flow?.credits_remaining, () => undefined);
    if (now === flow.credits_remaining) throw fail("flow_ui_changed", { detail: error.message });
    throw error;
  }

  async function render(job, profile) {
    const first = planFor(job);
    const { food, resolution, planned, sceneCredits, needed } = first;
    let { scenes } = first;
    // Read the balance first: a job must not start if the account cannot pay for the whole video.
    const { client, flow } = await openFlow(profile, needed);
    try {

      const project = "AsKO-" + job.id.slice(0, 8);
      // One call for the whole video: the pilot runs the scenes one at a time, each capped by its own quote.
      const generate = list => callTool(client, "flow_generate", { project, scenes: list.map(scene => ({
        type: "video", model: scene.model, aspect_ratio: scene.aspect_ratio, resolution,
        duration: scene.duration, variants: 1, max_credits: sceneCredits(scene), retries: 0,
        ...(scene.reference_images?.length ? { reference_images: scene.reference_images } : {}),
        technique: scene.technique, on_screen_text: false, prompt: scene.prompt,
      })) });
      // The character's, the product's and the active background's photos are references (files on this machine).
      // A pilot that cannot take them, before any credit is spent, renders again without the background photo, then
      // without the character photo, then without any photo. The scenes are planned again each time, so the prompt
      // never speaks of an image Flow did not get, and what a dropped photo showed is written out in words again.
      // The video is still checked against the product photo afterwards (held, never posted, if the product differs).
      const brief = job.brief;
      const fallbacks = [];
      let dropped = {};
      for (const key of ["backgroundReference", "characterReference", "productReference", "firstFrameReference"]) {
        if (!brief[key]) continue;
        dropped = { ...dropped, [key]: undefined };
        fallbacks.push(dropped);
      }
      const usedOf = value => ({ character: !!value.characterReference, product: !!value.productReference, background: !!value.backgroundReference });
      let used = usedOf(brief);
      const attempt = async (step, error) => {
        const drop = fallbacks[step];
        if (!drop) return unspent(client, flow, error);
        const now = await callTool(client, "flow_status").then(r => r?.flow?.credits_remaining, () => undefined);
        if (!Number.isFinite(flow?.credits_remaining) || now !== flow.credits_remaining) throw error;
        const lighter = { ...brief, ...drop };
        scenes = planFor({ ...job, brief: lighter }).scenes;
        used = usedOf(lighter);
        return generate(scenes).catch(again => attempt(step + 1, again));
      };
      const queued = await generate(scenes).catch(error => attempt(0, error));
      const ids = (queued?.jobs ?? []).map(item => item.id).filter(Boolean);
      if (ids.length !== scenes.length) throw fail("flow_queue_failed");

      // flow_wait returns within ~40 s even while running; keep asking until every scene is finished.
      let state;
      for (let attempt = 0; attempt < settings.attempts; attempt++) {
        state = await callTool(client, "flow_wait", { job_ids: ids, timeout_seconds: settings.waitSeconds });
        if (state?.finished) break;
      }
      // Results come back per job and are matched to scenes by id. A multi-scene video must not be assembled from
      // guessed positions (scenes could come back out of order), so a missing id is an error there; a single scene
      // has only one possible match and takes the first result.
      const answered = Array.isArray(state?.jobs) ? state.jobs : [];
      const byId = new Map(answered.filter(item => item?.id).map(item => [item.id, item]));
      const results = ids.map((id, index) => byId.get(id) ?? (ids.length === 1 ? answered[index] : undefined));
      if (results.some(item => !item)) throw fail("flow_result_mismatch", { billing: {
        scenes: results.map((item, index) => ({ scene: index + 1, seconds: scenes[index].duration,
          estimated: sceneCredits(scenes[index]), charged: Number.isFinite(item?.credits) ? item.credits : null,
          status: item?.status ?? "missing" })),
        estimated: needed,
        charged: results.reduce((sum, item) => sum + (Number.isFinite(item?.credits) ? item.credits : 0), 0),
        balanceBefore: flow?.credits_remaining } });
      // What Flow charged for the scenes it DID finish is reported even when the video as a whole fails, so the
      // credits that left the account are never lost from the record.
      const spent = results.reduce((sum, item) => sum + (Number.isFinite(item?.credits) ? item.credits : 0), 0);
      const partialBilling = (extra = {}) => ({ scenes: results.map((item, index) => ({ scene: index + 1,
        seconds: scenes[index].duration, estimated: sceneCredits(scenes[index]), charged: Number.isFinite(item?.credits) ? item.credits : null,
        status: item?.status ?? 'missing' })), estimated: needed, charged: spent, balanceBefore: flow?.credits_remaining, ...extra });
      const refused = results.filter(item => item?.status === "failed" && /polic/i.test(String(item?.error ?? "")));
      // One retry at most: a second refusal means the brief itself needs other wording, not a third attempt.
      if (refused.length) {
        // Retry only the refused scenes, in a calmer wording; the finished ones are kept as they are.
        const keep = results.map((item, index) => item?.status === "done" && item.files?.length ? { item, index } : null);
        const retryScenes = scenes.filter((_, index) => !(keep[index]?.item));
        const retryIds = ids.filter((_, index) => !(keep[index]?.item));
        const again = await callTool(client, "flow_generate", { project, scenes: retryScenes.map(scene => ({
          type: "video", model: scene.model, aspect_ratio: scene.aspect_ratio, resolution,
          duration: scene.duration, variants: 1, max_credits: sceneCredits(scene), retries: 0,
          ...(scene.reference_images?.length ? { reference_images: scene.reference_images } : {}),
          technique: scene.technique, on_screen_text: false, prompt: calmPrompt(scene.prompt),
        })) }).catch(() => undefined);
        const retryJobIds = (again?.jobs ?? []).map(item => item.id).filter(Boolean);
        if (retryJobIds.length === retryScenes.length) {
          let retryState;
          for (let attempt = 0; attempt < settings.attempts; attempt++) {
            retryState = await callTool(client, "flow_wait", { job_ids: retryJobIds, timeout_seconds: settings.waitSeconds });
            if (retryState?.finished) break;
          }
          const retryById = new Map((Array.isArray(retryState?.jobs) ? retryState.jobs : []).filter(item => item?.id).map(item => [item.id, item]));
          let retryIndex = 0;
          const merged = results.map((item, index) => keep[index]?.item ? item : (retryById.get(retryJobIds[retryIndex++]) ?? item));
          const stillRefused = merged.some(item => item?.status !== "done" || !item?.files?.length);
          if (!stillRefused) {
            const final = merged;
            const clips = [];
            const billing = [];
            for (const [index, item] of final.entries()) {
              const file = item.files.find(name => /\.(mp4|mov)$/i.test(name));
              if (!file) throw fail("flow_file_missing", { billing: partialBilling() });
              const bytes = new Uint8Array(await readFile(file));
              if (!bytes.length) throw fail("flow_file_empty", { billing: partialBilling() });
              clips.push({ bytes, duration: scenes[index].duration, finalDuration: scenes[index].finalDuration ?? scenes[index].duration, file });
              billing.push({ scene: index + 1, seconds: scenes[index].duration, estimated: sceneCredits(scenes[index]),
                charged: Number.isFinite(item.credits) ? item.credits : null, retried: !keep[index]?.item });
            }
            // Every clip Flow ever finished is paid for: the ones kept from the first pass and the retried ones.
            const totalCharged = billing.reduce((sum, item) => sum + (item.charged ?? 0), 0)
              + refused.reduce((sum, item) => sum + (Number.isFinite(item?.credits) ? item.credits : 0), 0);
            const after = await callTool(client, "flow_status").then(r => r?.flow?.credits_remaining, () => undefined);
            return { clips, character: planned.character, voice: planned.voice, plan: planned.plan, hookLine: planned.hookLine, references: used,
              billing: { scenes: billing, estimated: needed, charged: totalCharged, balanceBefore: flow?.credits_remaining, balanceAfter: after, retried: true },
              credits: totalCharged, files: clips.map(clip => clip.file) };
          }
        }
      }
      const broken = results.find(item => item?.status !== "done" || !item?.files?.length);
      if (!state?.finished || broken) {
        // A job that is still queued/running when the wait ran out is reported as a timeout, not by its raw status.
        const reason = broken?.error ?? (broken && broken.status !== 'done' && broken.status !== 'failed' ? 'flow_render_timeout'
          : broken?.status === 'failed' ? 'flow_render_failed' : broken?.status ?? 'flow_render_failed');
        // Google's limit on how much this account may generate: nothing was charged, so another account is tried.
        if (spent === 0 && /usage limit|reached your (daily )?limit/i.test(String(reason))) throw fail("flow_usage_limit", { billing: partialBilling(), detail: String(reason).slice(0, 300) });
        throw fail(/polic/i.test(String(reason)) ? "flow_policy_refused" : String(reason).slice(0, 120), { billing: partialBilling() });
      }
      // Job.files are plain paths under FLOW_MCP_OUTPUT (e.g. <output>/<project>/scene-01.mp4).
      const clips = [];
      const billing = [];
      for (const [index, item] of results.entries()) {
        const file = item.files.find(name => /\.(mp4|mov)$/i.test(name));
        if (!file) throw fail("flow_file_missing", { billing: partialBilling() });
        const bytes = new Uint8Array(await readFile(file).catch(() => Buffer.alloc(0)));
        if (!bytes.length) throw fail("flow_file_empty", { billing: partialBilling() });
        clips.push({ bytes, duration: scenes[index].duration, finalDuration: scenes[index].finalDuration ?? scenes[index].duration, file });
        // THE REAL CHARGE, per scene, exactly as Flow reported it. Never recomputed from a formula.
        billing.push({ scene: index + 1, seconds: scenes[index].duration, estimated: sceneCredits(scenes[index]),
          charged: Number.isFinite(item.credits) ? item.credits : null });
      }
      const charged = billing.reduce((sum, item) => sum + (item.charged ?? 0), 0);
      // Balance after the render, read from Flow again, so the charge can be reconciled with the account.
      const after = await callTool(client, "flow_status").then(r => r?.flow?.credits_remaining, () => undefined);
      return { clips, character: planned.character, voice: planned.voice, plan: planned.plan, hookLine: planned.hookLine, references: used,
        billing: { scenes: billing, estimated: needed, charged, balanceBefore: flow?.credits_remaining, balanceAfter: after },
        credits: charged, files: clips.map(clip => clip.file) };
    } finally { await client.close().catch(() => {}); }
  }

  // One portrait for the Karakter page, drawn by Flow's image model. Flow charges 0 credits for images; max_credits 0
  // makes the pilot skip the picture (nothing spent) should Flow ever quote a price for it.
  async function renderImage(prompt, profile, options = {}) {
    if (typeof prompt !== "string" || prompt.trim().length < 10) throw fail("prompt_missing");
    const { client } = await openFlow(profile);
    try {
      const queued = await callTool(client, "flow_generate", { project: options.project ?? "AsKO-karakter", scenes: [{
        type: "image", aspect_ratio: options.aspectRatio ?? "3:4", variants: 1, max_credits: 0, retries: 0,
        ...(options.referenceImages?.length ? { reference_images: options.referenceImages } : {}),
        prompt: prompt.slice(0, 1500) }] });
      const ids = (queued?.jobs ?? []).map(item => item.id).filter(Boolean);
      if (ids.length !== 1) throw fail("flow_queue_failed");
      let state;
      for (let attempt = 0; attempt < settings.attempts; attempt++) {
        state = await callTool(client, "flow_wait", { job_ids: ids, timeout_seconds: settings.waitSeconds });
        if (state?.finished) break;
      }
      const item = (Array.isArray(state?.jobs) ? state.jobs : [])[0];
      if (!state?.finished || item?.status !== "done") {
        const reason = item?.error ?? (item?.status === "failed" ? "flow_render_failed" : "flow_render_timeout");
        throw fail(/polic/i.test(String(reason)) ? "flow_policy_refused" : String(reason).slice(0, 120));
      }
      const file = (item.files ?? []).find(name => /\.(png|jpe?g|webp)$/i.test(name));
      if (!file) throw fail("flow_file_missing");
      const bytes = await readFile(file);
      if (!bytes.length) throw fail("flow_file_empty");
      return { bytes, file, credits: Number.isFinite(item.credits) ? item.credits : 0 };
    } finally { await client.close().catch(() => {}); }
  }

  // The balance of the account the window shows now, as the pilot reads it (nothing is generated, nothing spent).
  // Newer Flow pages have no "Account details" panel, so the connector's own reader often cannot see the balance.
  // Undefined when it cannot be read.
  async function balance(profile) {
    let client;
    try {
      client = await connect(settings, profile);
      const { flow } = await callTool(client, "flow_status");
      return Number.isFinite(flow?.credits_remaining) ? flow.credits_remaining : undefined;
    } catch { return undefined; } finally { await client?.close().catch(() => {}); }
  }
  // Maintenance: can this window's Flow be driven right now? Reads Flow's state only (free): { ok: true, credits }
  // or { ok: false, code } (flow_not_ready, flow_unreachable, pilot_not_configured...).
  async function check(profile) {
    try {
      const { client, flow } = await openFlow(profile);
      await client.close().catch(() => {});
      return { ok: true, credits: Number.isFinite(flow?.credits_remaining) ? flow.credits_remaining : undefined };
    } catch (error) {
      return { ok: false, code: String(error?.message ?? "flow_unreachable").slice(0, 60),
        ...(typeof error?.signedIn === "boolean" ? { signedIn: error.signedIn, inProject: error.inProject } : {}) };
    }
  }
  function configure(values) { Object.assign(settings, values); }
  return { render, retake, renderImage, balance, check, configure, settings };
}

export async function readRenderSettings(file) {
  try {
    const value = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    return { pilot: typeof value.pilot === "string" ? value.pilot : "", output: typeof value.output === "string" ? value.output : "",
      character: typeof value.character === "string" ? value.character : "" };
  } catch { return { pilot: "", output: "" }; }
}
