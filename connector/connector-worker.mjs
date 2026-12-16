import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Job loop for the AsKO server: claim -> pick a Flow profile -> render -> keep the claim alive -> deliver.
// The render step is pluggable. Until a renderer is configured a job fails with a clear code instead of
// spinning or uploading a placeholder video, which would publish something that was never really rendered.
export const workerDefaults = { pollMs: 15_000, heartbeatMs: 30_000 };

// While a job is being rendered the pilot is driving the Flow page, so the account panel must stay closed:
// opening it mid-generation would interrupt a render that has already spent credits.
let rendering = 0;
export const enterRender = () => { rendering++; };
export const exitRender = () => { rendering = Math.max(0, rendering - 1); };
export const isRendering = () => rendering > 0;
// While a video is being posted in TikTok Studio the Chrome window is in use too: no render, no account check.
let posting = 0;
export const isPosting = () => posting > 0;
// Other uses of the window's TikTok tab (reading which account is signed in) hold it the same way.
export const enterPost = () => { posting++; };
export const exitPost = () => { posting = Math.max(0, posting - 1); };

export function createWorker(options = {}) {
  const config = { ...workerDefaults, ...options };
  const state = { running: false, busy: false, lastError: null, handled: 0, failed: 0, posted: 0, stopAt: null };
  // `limit` stops the worker by itself once that many videos were delivered (e.g. 1 for a test that must not
  // spend more credits than one video). 0 or absent means no limit.
  const limitFrom = value => (Number.isInteger(Number(value)) && Number(value) > 0 ? state.handled + Number(value) : null);
  let timer = null;
  let settings = { server: "", password: "" };
  let rendering = options.render ?? (async () => { throw Object.assign(new Error("render_not_configured"), { fail: true }); });

  // A connector token (made by the dashboard's installer) is sent as it is; an owner password as Basic credentials.
  const basic = () => settings.password.startsWith("asikoc_") ? "Bearer " + settings.password
    : "Basic " + Buffer.from("owner:" + settings.password).toString("base64");
  const base = () => settings.server.replace(/\/$/, "");

  async function call(path, body) {
    if (!settings.server) throw Object.assign(new Error("server_not_configured"), { fatal: true });
    const text = body ? JSON.stringify(body) : undefined;
    const response = await fetch(base() + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", authorization: basic() },
      body: text,
      // A character picture can be several MB: give its upload more time than a status call.
      signal: AbortSignal.timeout(text && text.length > 1_000_000 ? 180_000 : 20_000),
      redirect: "error",
    });
    return response.json();
  }

  // Keeps the server-side claim alive while the render runs, so the job is not handed to another connector.
  // Tells the server how the connector is doing (Flow windows, balances, worker state), so a dashboard on another
  // machine can show it. Best effort: a server that does not know the action, or is down, changes nothing here.
  const report = () => config.report
    ? call("/api/connector/jobs", { action: "report", status: config.report() }).catch(() => {})
    : Promise.resolve();

  function keepAlive(id) {
    const interval = setInterval(() => {
      call("/api/connector/jobs", { action: "heartbeat", id }).catch(() => {});
      report();
    }, config.heartbeatMs);
    interval.unref();
    return () => clearInterval(interval);
  }

  // One character picture for the Karakter page, if one is waiting. Pictures cost 0 Flow credits, so they are drawn
  // whenever no video can be worked on: none queued, or the queued one cannot be paid for yet.
  async function drawNextCharacter() {
    if (!config.drawCharacter) return undefined;
    const picture = await call("/api/connector/jobs", { action: "claim_character" }).catch(() => undefined);
    if (!picture?.id) return undefined;
    enterRender();
    try {
      const made = await config.drawCharacter(picture.prompt);
      const saved = await call("/api/connector/jobs", { action: "finish_character", id: picture.id, image: Buffer.from(made.bytes).toString("base64") });
      if (!saved?.id) throw new Error("character_" + (saved?.error ?? saved?.code ?? "not_saved"));
      state.lastError = null;
      return { outcome: "character", id: picture.id, error: undefined };
    } catch (error) {
      await call("/api/connector/jobs", { action: "fail_character", id: picture.id, code: String(error?.message ?? "failed").slice(0, 120) }).catch(() => {});
      state.lastError = "character: " + String(error?.message ?? "failed").slice(0, 80);
      return { outcome: "character_failed", id: picture.id, error: undefined };
    } finally { exitRender(); }
  }

  // Posts one finished video whose time has come, for a TikTok account signed in to one of this machine's Chrome
  // windows (config.postAccounts lists their usernames, config.postVideo does the posting in TikTok Studio).
  // Posting comes before rendering: a post has a time, a render can wait a few minutes.
  async function postNext() {
    if (!config.postAccounts || !config.postVideo) return undefined;
    const usernames = config.postAccounts();
    if (!usernames.length) return undefined;
    const job = await call("/api/connector/jobs", { action: "claim_post", usernames }).catch(() => undefined);
    if (!job?.id) return undefined;
    posting++;
    try {
      const response = await fetch(base() + "/api/connector/post-video?id=" + encodeURIComponent(job.id), {
        headers: { authorization: basic() }, signal: AbortSignal.timeout(180_000), redirect: "error" });
      if (!response.ok) throw Object.assign(new Error("video_unavailable"), { retry: true });
      const bytes = Buffer.from(await response.arrayBuffer());
      // The cover: the photo of the product in the video's yellow cart (Menu Produk). Without it TikTok keeps its
      // own cover (a frame of the video); a missing cover never stops the post.
      const cover = job.cover ? await fetch(base() + "/api/connector/post-cover?id=" + encodeURIComponent(job.id), {
        headers: { authorization: basic() }, signal: AbortSignal.timeout(60_000), redirect: "error" })
        .then(async reply => reply.ok ? { bytes: Buffer.from(await reply.arrayBuffer()), mime: reply.headers.get("content-type") ?? "" } : undefined)
        .catch(() => undefined) : undefined;
      const result = await config.postVideo(job, bytes, cover?.bytes?.length ? cover : undefined);
      await call("/api/connector/jobs", { action: "finish_post", id: job.id, ok: true, ...(result?.url ? { url: result.url } : {}), ...(result?.scheduled ? { scheduled: true } : {}) }).catch(() => {});
      state.posted++;
      state.lastError = null;
      return { outcome: "posted", id: job.id };
    } catch (error) {
      const raw = String(error?.code ?? error?.message ?? "");
      const code = /^[a-z0-9_]{1,60}$/.test(raw) ? raw : "browser_post_failed";
      // Safe failure detail only: the step name and, for a caption that did
      // not arrive, how many letters were read. The caption text itself is
      // never sent back or logged here.
      const step = /^[a-z0-9_]{1,40}$/.test(String(error?.step ?? "")) ? String(error.step) : undefined;
      const caption = code === "caption_not_set"
        ? /^caption terbaca (\d+) dari (\d+) huruf$/.exec(String(error?.detail ?? ""))
        : null;
      const detail = caption ? `tahap caption: caption terbaca ${caption[1]} dari ${caption[2]} huruf`
        : step ? `tahap ${step}` : undefined;
      await call("/api/connector/jobs", { action: "finish_post", id: job.id, ok: false, code, retry: !!error?.retry,
        ...(step ? { step } : {}), ...(detail ? { detail } : {}) }).catch(() => {});
      state.lastError = "posting: " + code;
      return { outcome: "post_failed", id: job.id, error: code };
    } finally { posting--; }
  }

  // The product photo of a render job (or, with kind "background"/"character", the photo of the profile's active
  // background or character),
  // written next to the pending deliveries for the Flow pilot to upload as a reference image.
  async function productReference(job, kind = "product") {
    try {
      const response = await fetch(base() + "/api/connector/product-photo?id=" + encodeURIComponent(job.id) + (kind === "product" ? "" : "&kind=" + kind), {
        headers: { authorization: basic() }, signal: AbortSignal.timeout(60_000), redirect: "error" });
      if (!response.ok) return undefined;
      const type = response.headers.get("content-type") ?? "";
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length) return undefined;
      const dir = config.pendingDir ? join(config.pendingDir, "..", "product-refs") : join(tmpdir(), "asko-product-refs");
      await mkdir(dir, { recursive: true });
      const file = join(dir, job.id + (kind === "product" ? "" : "-" + kind) + (/png/.test(type) ? ".png" : /webp/.test(type) ? ".webp" : ".jpg"));
      await writeFile(file, bytes);
      return file;
    } catch { return undefined; }
  }

  // VISUAL CHECK of a culinary review (Review kuliner): the server judges stills of every shot against the character
  // (lib/food-qc); up to four rejected shots are rendered once more, in the same Flow project, and checked again.
  // Never stops a delivery: when the check is not possible the video goes on unchecked, and a video whose shots still
  // fail is delivered with the result, so the server holds it for the owner instead of posting it.
  async function qualityPass(job, profile, rendered, clips) {
    const check = async items => {
      const form = new FormData();
      for (const item of items) { form.append("clip", new Blob([item.bytes], { type: "video/mp4" }), "clip.mp4"); form.append("index", String(item.index)); }
      const response = await fetch(base() + "/api/connector/qc", { method: "POST", headers: { authorization: basic(), "x-asko-job": job.id }, body: form,
        signal: AbortSignal.timeout(180_000), redirect: "error" });
      const result = await response.json().catch(() => undefined);
      return response.ok && result?.checked === true && Array.isArray(result.shots) ? result : undefined;
    };
    const failedOf = result => result.shots.filter(shot => shot?.ok === false && Number.isInteger(shot.index))
      .map(shot => ({ index: shot.index, problems: Array.isArray(shot.problems) ? shot.problems.map(String).slice(0, 3) : [] }));
    const first = await check(clips.map((clip, index) => ({ index, bytes: clip.bytes }))).catch(() => undefined);
    if (!first) return { qc: { checked: false, failed: [], retaken: [] } };
    let failed = failedOf(first);
    const retaken = [];
    let billing;
    if (failed.length && failed.length <= 4 && config.retake) {
      try {
        const again = await config.retake(job, rendered.renderedOn ?? profile, failed);
        billing = again?.billing;
        const fresh = (again?.clips ?? []).filter(clip => Number.isInteger(clip.index) && clips[clip.index] && clip.bytes?.length);
        for (const clip of fresh) { clips[clip.index] = { ...clips[clip.index], bytes: clip.bytes }; retaken.push(clip.index); }
        if (fresh.length) {
          const second = await check(fresh.map(clip => ({ index: clip.index, bytes: clip.bytes }))).catch(() => undefined);
          const passed = new Set(second ? second.shots.filter(shot => shot?.ok !== false).map(shot => shot.index) : []);
          const failedAgain = new Map(second ? failedOf(second).map(shot => [shot.index, shot]) : []);
          failed = failed.filter(shot => !passed.has(shot.index)).map(shot => failedAgain.get(shot.index) ?? shot);
        }
      } catch (error) { state.lastError = "retake: " + String(error?.message ?? "failed").slice(0, 60); }
    }
    return { qc: { checked: true, failed, retaken }, billing };
  }

  // Sends a rendered video's clips to the server. `retry` is true when the server could not be reached, timed out or
  // answered with a server error: worth sending the same clips again later. Any other refusal is final.
  async function deliver(entry) {
    const form = new FormData();
    for (const clip of entry.clips) {
      form.append("clip", new Blob([clip.bytes], { type: "video/mp4" }), "clip.mp4");
      form.append("duration", String(clip.duration));
    }
    if (entry.billing) form.append("billing", JSON.stringify(entry.billing));
    if (entry.qc) form.append("qc", JSON.stringify(entry.qc));
    try {
      const response = await fetch(base() + "/api/connector/deliver", {
        method: "POST", headers: { authorization: basic(), "x-asko-job": entry.id }, body: form,
        signal: AbortSignal.timeout(300_000), redirect: "error",
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) return { ok: true, result };
      const retry = response.status >= 500 || response.status === 408 || response.status === 429;
      return { ok: false, retry, code: result.code ?? "deliver_failed_" + response.status };
    } catch (error) {
      return { ok: false, retry: true, code: error?.name === "TimeoutError" ? "deliver_timeout" : "deliver_unreachable" };
    }
  }

  function delivered(id, result) {
    state.handled++;
    state.lastError = null;
    // The loop checks `running` after this tick, so clearing it ends the worker without scheduling another claim.
    if (state.stopAt !== null && state.handled >= state.stopAt) state.running = false;
    return { outcome: "delivered", id, post: result?.id, error: undefined };
  }

  // Rendered videos the server has not accepted yet. With `pendingDir` they are also written to disk (one folder per
  // job: the clips and a small note), so a connector restart or a PC reboot does not lose a paid video either.
  const pending = new Map();
  let loaded = !config.pendingDir;
  const folder = id => join(config.pendingDir, id);
  async function keep(entry) {
    pending.set(entry.id, entry);
    if (!config.pendingDir) return;
    try {
      await mkdir(folder(entry.id), { recursive: true });
      for (const [index, clip] of entry.clips.entries()) await writeFile(join(folder(entry.id), "clip-" + index + ".mp4"), clip.bytes);
      const { clips, ...note } = entry;
      await writeFile(join(folder(entry.id), "pending.json"), JSON.stringify({ ...note, durations: clips.map(clip => clip.duration) }));
    } catch { /* still kept in memory for this run */ }
  }
  async function forget(id) {
    pending.delete(id);
    if (config.pendingDir) await rm(folder(id), { recursive: true, force: true }).catch(() => {});
  }
  async function loadPending() {
    if (loaded) return;
    loaded = true;
    const names = await readdir(config.pendingDir).catch(() => []);
    for (const name of names) {
      if (!/^[0-9a-f-]{36}$/i.test(name) || pending.has(name)) continue;
      try {
        const note = JSON.parse(await readFile(join(folder(name), "pending.json"), "utf8"));
        const clips = [];
        for (const [index, duration] of (note.durations ?? []).entries())
          clips.push({ bytes: new Uint8Array(await readFile(join(folder(name), "clip-" + index + ".mp4"))), duration });
        if (clips.length) pending.set(name, { ...note, id: name, clips, nextAt: 0 });
      } catch { /* an unreadable folder is left alone for the owner to look at */ }
    }
  }
  // Paid videos are kept for this long while the server cannot take them; after that the job is reported as failed.
  const PENDING_MS = 3 * 24 * 3600_000;
  // Tries the waiting deliveries whose time has come. Keeps each job's claim alive meanwhile, so the dashboard shows
  // it as still being made. Returns an outcome once one is delivered or still waiting, so no new video is rendered
  // (and paid for) while an earlier one cannot reach the server.
  async function deliverPending() {
    await loadPending();
    if (!pending.size) return undefined;
    const now = Date.now();
    for (const entry of [...pending.values()]) {
      call("/api/connector/jobs", { action: "heartbeat", id: entry.id }).catch(() => {});
      if (entry.nextAt > now) continue;
      const sent = await deliver(entry);
      if (sent.ok) { await forget(entry.id); return delivered(entry.id, sent.result); }
      if (sent.retry && now - (entry.since ?? now) < PENDING_MS) {
        entry.attempts = (entry.attempts ?? 0) + 1;
        entry.nextAt = now + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(entry.attempts, 5));
        continue;
      }
      // Refused for good (the owner already rendered the draft again, the draft was deleted) or kept too long.
      await call("/api/connector/jobs", { action: "fail", id: entry.id, code: sent.retry ? "delivery_expired" : String(sent.code).slice(0, 120),
        ...(entry.billing ? { billing: entry.billing } : {}) }).catch(() => {});
      state.failed++;
      await forget(entry.id);
    }
    if (!pending.size) return undefined;
    state.lastError = "delivery_pending";
    return { outcome: "delivery_pending", id: undefined, error: undefined, waiting: pending.size };
  }

  // Runs one claim-to-deliver cycle. Returns a short outcome so callers and tests can assert on it.
  async function tick() {
    if (state.busy) return { outcome: "busy" };
    state.busy = true;
    let claimedId = null;
    try {
      await report();
      const posted = await postNext();
      if (posted) return posted;
      const late = await deliverPending();
      if (late) return late;
      if (config.canClaim && !config.canClaim()) { state.lastError = "not_ready_to_render"; return { outcome: "not_ready", error: undefined, id: undefined }; }
      const job = await call("/api/connector/jobs", { action: "claim",
        // Slot capability + affinity: this connector understands account-slot
        // constraints and lists the Flow accounts detected on this machine,
        // so the server never hands it a job for an account it does not hold.
        machine: config.machine?.(), capabilities: { accountSlots: 1 },
        flowAccounts: config.flowAccounts?.() ?? [] });
      if (!job || job.code === "no_job") {
        // No video waiting: draw a character picture for the Karakter page, if one was asked for (0 Flow credits).
        const drawn = await drawNextCharacter();
        if (drawn) return drawn;
        state.lastError = null; return { outcome: "idle" };
      }
      claimedId = job.id;
      const stop = keepAlive(job.id);
      enterRender();
      try {
        // The connector's own account pool picks a Flow account with enough credits for this job, and moves
        // that account's window onto the account first.
        const profile = config.pickProfile ? await config.pickProfile(Number(job.credits ?? 0), job) : undefined;
        if (!profile) throw Object.assign(new Error("no_profile"), { fail: true });
        // A scheduled draft may have waited since the last run; look up its latest date/time before spending Flow credits.
        const latest = await call("/api/connector/jobs", {action:"get_brief",id:job.id});
        if (latest?.code === "draft_not_scheduled") throw Object.assign(new Error("draft_not_scheduled"), {fail:true});
        job.brief = {...job.brief,...latest?.brief};
        job.duration = latest?.duration ?? job.duration;
        job.resolution = latest?.resolution ?? job.resolution;
        // Marks the job running before Flow may spend anything: if this PC dies from here on, the server does not
        // render it again by itself (that could charge the credits twice).
        await call("/api/connector/jobs", { action: "heartbeat", id: job.id,
          ...(profile.slotId ? { usedSlotId: profile.slotId, usedAccountRef: profile.account,
            usedFallback: profile.usedFallback === true } : {}) }).catch(() => {});
        // The product photo (Menu Produk) and the photo of the active background (Background konten) are saved on
        // this machine and given to Flow as reference images: the product looks like its real photo, and every video
        // of the profile is filmed in the same place, whatever the product.
        const reference = job.brief?.product?.photo ? await productReference(job) : undefined;
        const place = job.brief?.background ? await productReference(job, "background") : undefined;
        // The active character's photo (Karakter): the face of the presenter comes from it.
        const person = job.brief?.characterPhoto ? await productReference(job, "character") : undefined;
        if (reference) job.brief = { ...job.brief, productReference: reference };
        if (place) job.brief = { ...job.brief, backgroundReference: place };
        if (person) job.brief = { ...job.brief, characterReference: person };
        const dropReference = () => Promise.all([reference, place, person].filter(Boolean).map(file => rm(file, { force: true }).catch(() => {})));
        let rendered;
        try { rendered = await rendering(job, profile); }
        catch (error) { await dropReference(); throw error; }
        const clips = Array.isArray(rendered) ? rendered : rendered?.clips;
        // A video is made of at most 4 clips (3 joins), a culinary review of 9 (one per shot).
        if (!Array.isArray(clips) || clips.length < 1 || clips.length > 9) throw Object.assign(new Error("invalid_clips"), { fail: true });
        // A culinary review is checked (its nine shots must show the same creator); a video of a product with a photo is
        // checked against that photo (the product must be the same). A video that still fails is held, never posted.
        const quality = !Array.isArray(rendered) && (rendered?.plan === "Review kuliner" || job.brief?.product?.photo)
          ? await qualityPass(job, profile, rendered, clips).finally(dropReference) : undefined;
        await dropReference();
        // The real credit charge, as Flow reported it, travels with the clips so the server can bill from it.
        const first = Array.isArray(rendered) ? undefined : rendered?.billing;
        // Credits a retake spent are added to the same bill, so the record matches what left the Flow account.
        const billing = first && quality?.billing ? { ...first, charged: (first.charged ?? 0) + (quality.billing.charged ?? 0),
          scenes: [...(first.scenes ?? []), ...(quality.billing.scenes ?? [])], retakes: quality.billing.charged ?? 0 } : first;
        if (billing && profile.slotId && !billing.usedSlotId) {
          billing.usedSlotId = profile.slotId; billing.usedAccountRef = profile.account;
          billing.usedFallback = profile.usedFallback === true;
        }
        const entry = { id: job.id, clips: clips.map(clip => ({ bytes: clip.bytes, duration: clip.duration })),
          billing: billing ? (quality ? { ...billing, qc: quality.qc } : billing) : undefined, qc: quality?.qc, attempts: 0, nextAt: 0, since: Date.now() };
        const sent = await deliver(entry);
        if (sent.ok) return delivered(job.id, sent.result);
        // The video is paid for: a server that cannot be reached (or is briefly down) must not cost it. The clips are
        // kept on this machine and sent again by later ticks; the job is not failed, so "Coba lagi" never renders
        // (and pays for) the same video twice.
        if (sent.retry) { await keep(entry); state.lastError = "delivery_pending"; return { outcome: "delivery_pending", id: job.id, error: sent.code }; }
        throw Object.assign(new Error(sent.code), { fail: true });
      } finally { exitRender(); stop(); }
    } catch (error) {
      state.lastError = error.message;
      // A job that cannot be finished is reported as failed so it never blocks the queue.
      if (claimedId && error.wait) {
        // Parked before spending: same job waits for the user to activate
        // another slot. Not a failure and never rendered on another account.
        await call("/api/connector/jobs", { action: "wait", id: claimedId, code: String(error.message).slice(0, 120) }).catch(() => {});
        return { outcome: "waiting", error: error.message, id: claimedId };
      }
      if (claimedId && error.fail) {
        state.failed++;
        // What Flow charged for clips it finished before the failure travels with the failure, so credits already
        // spent are recorded even though no video is delivered.
        await call("/api/connector/jobs", { action: "fail", id: claimedId, code: String(error.message).slice(0, 120),
          ...(error.billing ? { billing: error.billing } : {}) }).catch(() => {});
      }
      // The video could not start (no account can pay yet, Flow not ready): nothing was spent, so a waiting
      // character picture (0 credits) is drawn instead of leaving it behind the video.
      if (claimedId && error.fail && ["no_profile", "insufficient_credits", "flow_not_ready"].includes(error.message)) {
        const lastError = state.lastError;
        const drawn = await drawNextCharacter().catch(() => undefined);
        if (drawn?.outcome === "character") state.lastError = lastError;
        if (drawn) return { ...drawn, video: error.message };
      }
      return { outcome: error.fatal ? "fatal" : "error", error: error.message, id: claimedId };
    } finally { state.busy = false; }
  }

  function start(server, password, limit = config.limit) {
    settings = { server: server ?? settings.server, password: password ?? settings.password };
    if (state.running || !settings.server) return false;
    state.stopAt = limitFrom(limit);
    state.running = true;
    const loop = async () => { await tick(); if (state.running) timer = setTimeout(loop, config.pollMs); };
    timer = setTimeout(loop, 0);
    return true;
  }
  function stop() { state.running = false; if (timer) clearTimeout(timer); timer = null; }
  function configure(server, password, render) {
    if (server !== undefined) settings.server = server;
    if (password !== undefined) settings.password = password;
    if (render) rendering = render;
  }
  return { start, stop, tick, configure, state, report, pending };
}

// Reads server URL and password from the connector's own settings file, so they never appear on a command line.
export async function readWorkerSettings(file) {
  try {
    const value = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    const password = typeof value.askoPassword === "string" && value.askoPassword ? value.askoPassword
      : typeof value.token === "string" && value.token.startsWith("asikoc_") ? value.token : "";
    return { server: typeof value.server === "string" ? value.server : "", password };
  } catch { return { server: "", password: "" }; }
}

