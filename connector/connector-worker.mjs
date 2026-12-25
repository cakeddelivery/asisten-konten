import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sanitizeMachineName } from "./machine-name.mjs";
import { mapFlowFailCode } from "./fail-code.mjs";

// Job loop for the AsKO server: claim -> pick a Flow profile -> render -> keep the claim alive -> deliver.
// The render step is pluggable. Until a renderer is configured a job fails with a clear code instead of
// spinning or uploading a placeholder video, which would publish something that was never really rendered.
export const workerDefaults = { pollMs: 15_000, heartbeatMs: 30_000, claimBackoffMs: 30_000, claimBackoffMaxMs: 300_000 };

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
  const state = { running: false, busy: false, lastError: null, handled: 0, failed: 0, posted: 0, stopAt: null, claimBackoffUntil: 0 };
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

  async function request(path, body) {
    if (!settings.server) throw Object.assign(new Error("server_not_configured"), { fatal: true });
    const text = body ? JSON.stringify(body) : undefined;
    return fetch(base() + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", authorization: basic() },
      body: text,
      // A character picture can be several MB: give its upload more time than a status call.
      signal: AbortSignal.timeout(text && text.length > 1_000_000 ? 180_000 : 20_000),
      redirect: "error",
    });
  }

  // For non-claim actions the parsed body is returned whatever the HTTP status: finish/fail/report are
  // best-effort, and finish_character reads its error code out of the body.
  // Claims must NOT use this: an error body is not a job. They go through callClaim below. The pre-spend
  // lease checks (get_brief, heartbeat) must not use it either: they go through callVerified.
  async function call(path, body) {
    return (await request(path, body)).json();
  }

  // Verified call for the lease gate before any spend (review PR #59, Tinggi 1): HTTP status and JSON body
  // are both checked by the caller; a network failure or timeout is a result, not an exception to ignore.
  async function callVerified(path, body) {
    if (!settings.server) throw Object.assign(new Error("server_not_configured"), { fatal: true });
    let response;
    try {
      response = await request(path, body);
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      return { ok: false, status: 0, code: timedOut ? "timeout" : "unreachable", body: undefined };
    }
    const parsed = await response.text()
      .then(text => { try { return JSON.parse(text); } catch { return undefined; } }, () => undefined);
    return { ok: response.ok, status: response.status,
      code: parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.code === "string"
        ? parsed.code : undefined,
      body: parsed };
  }

  // Claim guard: a render/post/draw may only start from a claim answer that is HTTP 2xx, a JSON object, and either
  // the server's exact empty shape ({code:"no_job"}, plus an optional waiting code on the render claim) or a job
  // with a valid id and every field the work needs. Anything else — a non-2xx error such as an old server's
  // 400 invalid_action for a claim shape it does not know, another code, broken JSON, a timeout — is a claim error:
  // no profile is picked, nothing is rendered/posted/drawn, and claims back off instead of hammering the server.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);
  const safeCode = value => typeof value === "string" && /^[a-z0-9_]{1,80}$/.test(value) ? value : undefined;
  // A failure code that may leave this machine: a known code only (the
  // server stores an allowlist, src/lib/connector-resources.ts
  // KNOWN_FAIL_CODES; keep this subset in step). A shape alone would let
  // a secret ride out chunked by underscores, so raw error text and
  // unknown codes collapse to the generic fallback.
  const KNOWN_FAIL_CODES = new Set([
    "render_failed", "render_interrupted", "render_not_configured",
    "no_profile", "flow_not_ready", "flow_unreachable", "flow_ui_changed",
    "flow_page_changed", "flow_usage_limit", "flow_policy_refused",
    "flow_render_timeout", "flow_render_failed", "flow_queue_failed",
    "flow_result_mismatch", "flow_file_missing", "flow_file_empty", "prompt_missing",
    "flow_host_unavailable", "insufficient_credits", "disk_free_low",
    "tiktok_window_missing", "ai_label_not_set", "content_check_not_set",
    "pilot_not_configured", "profile_port_missing", "brief_missing",
    "brief_invalid", "invalid_duration", "invalid_clips", "too_many_scenes",
    "draft_not_found", "draft_not_scheduled", "server_not_configured",
    "stale_claim", "lease_lost", "job_not_claimed", "not_ready_to_render",
    "delivery_pending", "delivery_expired", "delivery_failed",
    "delivery_in_progress", "delivery_target_changed", "delivery_direct_review",
    "creator_unavailable", "creator_options_changed", "invalid_caption",
    "account_age_restricted", "account_not_detected", "account_not_ready",
    "account_revoked", "age_restricted", "reauth_required", "unavailable",
    "chrome_not_found", "chrome_not_started", "chrome_unreachable",
    "cdp_unreachable", "connector_error", "resource_held",
    "no_active_flow_slot", "active_flow_slot_unconnected",
    "active_flow_slot_insufficient", "active_flow_slot_not_ready", "flow_balance_wait",
    "account_slot_revoked", "tiktok_slot_revoked", "tiktok_no_active_slot",
    "browser_post_failed", "caption_not_set", "schedule_unavailable",
    "publication_uncertain", "tiktok_login_required", "captcha",
    "rate_limited", "character_failed", "character_not_saved", "busy", "invalid_account",
    "storyboard_failed", "storyboard_finish_failed", "flow_quote_exceeded",
    "video_unavailable", "product_reference_unavailable", "finish_post_not_confirmed", "wait_not_confirmed", "machine_name_invalid",
    "workspace_unreadable", "bundle_same_release_diverged",
  ]);
  const failCodeOf = (value, fallback = "render_failed") => {
    const text = typeof value === "string" ? value.trim() : "";
    const code = text.toLowerCase();
    if (KNOWN_FAIL_CODES.has(code)) return code;
    if (/^(?:upload_http|deliver_failed|http)_[1-5]\d\d$/.test(code)) return code;
    // "chrome_not_started: <tail>" / "resource_held: <reason>": the known
    // code before the colon is the diagnosis; the tail never leaves the
    // machine. Without this they collapsed into the generic render_failed,
    // which the server treated as a possibly-paid render waiting for the
    // owner, although nothing was ever generated (2026-12-18).
    const prefix = code.split(":")[0].trim();
    if (KNOWN_FAIL_CODES.has(prefix)) return prefix;
    // Raw Flow/pilot text (usage limit, policy, locator timeout, UI
    // change, max_credits quote, finish_* answers) maps to its known
    // code instead of collapsing into the generic fallback — the
    // generic storyboard_failed looped Mukena scenes undiagnosed
    // (audit 2026-12-21). Only the mapped code leaves the machine.
    const mapped = mapFlowFailCode(text, "");
    if (mapped && KNOWN_FAIL_CODES.has(mapped)) return mapped;
    return fallback;
  };
  let claimFailures = 0;
  let leaseFailures = 0;
  // One backoff clock for claim errors and unverified leases: while it runs no claim of any kind is sent,
  // so a server that cannot confirm this connector's lease is not hammered and no render/post/draw starts.
  function armBackoff(code, failures, retryAfterMs) {
    const baseMs = Math.max(0, Number(config.claimBackoffMs) || 0);
    const maxMs = Math.max(baseMs, Number(config.claimBackoffMaxMs) || 0);
    const delay = Math.min(maxMs, Math.max(retryAfterMs ?? 0, baseMs * 2 ** Math.min(failures - 1, 10)));
    state.claimBackoffUntil = Date.now() + delay;
    state.lastError = code;
    return state.claimBackoffUntil;
  }
  function claimBackoff(code, status, retryAfterMs) {
    claimFailures++;
    const retryAt = armBackoff(code, claimFailures, retryAfterMs);
    return { outcome: "claim_error", error: code, id: undefined, ...(status ? { status } : {}), retryAt };
  }
  const claimOk = () => { claimFailures = 0; state.claimBackoffUntil = 0; };
  // A lease that could not be verified before spend: nothing is rendered, posted, or drawn, the job is not
  // failed (its claim simply expires and it can be claimed again — nothing was spent), and claims back off.
  const leaseError = code => Object.assign(new Error(code), { lease: true });
  // The authoritative revoked-account list may ride on an empty answer
  // too: `excludedAccounts` is the one extra key a no_job may carry, and
  // only as a list. Any other extra key still makes it a claim error.
  // A waiting code is legitimate on EVERY claim kind: priorityWait answers
  // claim_post/claim_storyboard/claim_character with no_job+waiting too.
  // Rejecting it there turned a normal priority wait into
  // claim_invalid_empty + backoff that held the whole queue.
  const emptyClaim = (body, allowWaiting) => isObject(body) && body.code === "no_job" &&
    Object.keys(body).every(key => key === "code" || key === "excludedAccounts" || key === "waiting") &&
    (body.waiting === undefined || safeCode(body.waiting) !== undefined) &&
    (body.excludedAccounts === undefined || Array.isArray(body.excludedAccounts));
  // The render job as route.ts sends it: the stored job (id/draftId UUIDs, duration, resolution) plus brief/credits.
  // The lease token this claim was issued: every later call for the job
  // presents it, and the server refuses a previous owner's. A claim answer
  // without one is not a job this connector may render (fail-closed).
  const validLeaseToken = value => typeof value === "string" && value.length >= 16 && value.length <= 200;
  // A slot constraint is all-or-nothing. A broken one (slotId without its
  // account, fallback without a slot, fallback entries without accounts)
  // must never degrade into a legacy pool job rendered on any account:
  // the claim is refused and nothing is spent.
  const validSlotConstraint = job => {
    const hasSlot = job.slotId !== undefined && job.slotId !== null;
    const hasAccount = job.slotAccountRef !== undefined && job.slotAccountRef !== null;
    if (hasSlot !== hasAccount) return false;
    const fallbacks = job.slotFallbacks ?? [];
    if (!Array.isArray(fallbacks)) return false;
    if (!hasSlot) return job.slotAllowFallback !== true && fallbacks.length === 0;
    if (typeof job.slotId !== "string" || !job.slotId.trim()) return false;
    if (typeof job.slotAccountRef !== "string" || !/^[^\s@]+@[^\s@]+$/.test(job.slotAccountRef)) return false;
    if (typeof job.slotBusinessProfileId !== "string" || !job.slotBusinessProfileId.trim()) return false;
    if (job.slotMachine !== undefined && job.slotMachine !== null && typeof job.slotMachine !== "string") return false;
    if (job.slotProfileRef !== undefined && job.slotProfileRef !== null && typeof job.slotProfileRef !== "string") return false;
    if (fallbacks.length && job.slotAllowFallback !== true) return false;
    return fallbacks.every(entry => isObject(entry) &&
      typeof entry.slotId === "string" && entry.slotId.trim() &&
      typeof entry.accountRef === "string" && /^[^\s@]+@[^\s@]+$/.test(entry.accountRef));
  };
  const validRenderJob = job => isObject(job) && !("code" in job) && UUID.test(job.id ?? "") && UUID.test(job.draftId ?? "") &&
    Number.isInteger(job.duration) && job.duration > 0 && (job.resolution === "360p" || job.resolution === "720p") &&
    isObject(job.brief) && validLeaseToken(job.leaseToken) && validSlotConstraint(job) &&
    (job.credits === undefined || (typeof job.credits === "number" && Number.isFinite(job.credits) && job.credits >= 0)) &&
    (job.state === undefined || job.state === "claimed");
  const validCharacterJob = job => isObject(job) && !("code" in job) && UUID.test(job.id ?? "") &&
    typeof job.prompt === "string" && job.prompt.trim().length > 0 &&
    (job.leaseToken === undefined || validLeaseToken(job.leaseToken));
  const validStoryboardJob = job => isObject(job) && !("code" in job) && UUID.test(job.id ?? "") &&
    typeof job.prompt === "string" && job.prompt.trim().length > 0 &&
    (job.leaseToken === undefined || validLeaseToken(job.leaseToken));
  const validPostJob = job => isObject(job) && !("code" in job) && UUID.test(job.id ?? "") &&
    typeof job.username === "string" && job.username.trim().length > 0 &&
    typeof job.caption === "string" && job.caption.trim().length > 0 &&
    (job.leaseToken === undefined || validLeaseToken(job.leaseToken));

  // Mixed versions (connector new, server old): the old server's strict
  // action schema refuses the new claim fields (machine/capabilities/
  // flowProfiles) with 400 invalid_action. That refusal claimed nothing,
  // so the claim is retried at once in the legacy shape the old server
  // knows — posting/character keep working during the connector-first
  // deploy window instead of backing off dead. The legacy shape carries
  // no capability, so a NEW server with the slot flag on still hands it
  // nothing (capability gate); the fallback cannot bypass slot control.
  // The old-server answer is remembered only briefly (60 s, then the new
  // shape is probed again) and is invalidated at once by any new-server
  // marker (excludedAccounts / waiting / a lease token, on a claim or a
  // report answer): after the web deploy lands, the next tick claims in
  // the new shape instead of idling on the legacy shape for minutes.
  let legacyServerUntil = 0;
  const LEGACY_MEMORY_MS = 60_000;
  const newServerMarker = body => isObject(body) &&
    (Array.isArray(body.excludedAccounts) || typeof body.waiting === "string" ||
      typeof body.leaseToken === "string");
  async function callClaim(body, validate, allowWaiting = false, legacyBody = undefined) {
    if (!settings.server) throw Object.assign(new Error("server_not_configured"), { fatal: true });
    // A machine name that does not sanitise is an explicit local error,
    // never a legacy claim: the old shape would silently drop affinity
    // (flag off) or stall with no reason (flag internal).
    if (body.machine !== undefined) {
      const machine = sanitizeMachineName(body.machine);
      if (!machine) return { error: claimBackoff("machine_name_invalid") };
      body = { ...body, machine };
    }
    const useLegacyFirst = legacyBody && Date.now() < legacyServerUntil;
    let response;
    try {
      response = await request("/api/connector/jobs", useLegacyFirst ? legacyBody : body);
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      return { error: claimBackoff(timedOut ? "claim_timeout" : "claim_unreachable") };
    }
    let parsed = await response.text().then(text => { try { return JSON.parse(text); } catch { return undefined; } }, () => undefined);
    if (useLegacyFirst && newServerMarker(parsed)) {
      // The server changed under us (web deploy landed): forget the
      // legacy memory. Claim again in the new shape ONLY when the legacy
      // answer is empty (no_job): with the slot flag ON a legacy claim is
      // handed nothing, so the new shape must be tried right away. With
      // the flag OFF — the deploy target — the new server DOES hand real
      // work to a legacy claim (a post/render with leaseToken +
      // excludedAccounts); that job is already claimed to this connector
      // and must be worked as-is, never discarded for a re-claim that
      // answers no_job and silently loses the job until its lease expires.
      legacyServerUntil = 0;
      if (response.ok && isObject(parsed) && parsed.code === "no_job") {
        try {
          response = await request("/api/connector/jobs", body);
        } catch (error) {
          const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
          return { error: claimBackoff(timedOut ? "claim_timeout" : "claim_unreachable") };
        }
        parsed = await response.text().then(text => { try { return JSON.parse(text); } catch { return undefined; } }, () => undefined);
      }
    }
    if (!response.ok && response.status === 400 && isObject(parsed) &&
        parsed.code === "invalid_action" && legacyBody && !useLegacyFirst) {
      // A machine_name_invalid refusal is explicit and must not degrade
      // to legacy; only the old server's strict-schema refusal does.
      legacyServerUntil = Date.now() + LEGACY_MEMORY_MS;
      try {
        response = await request("/api/connector/jobs", legacyBody);
      } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        return { error: claimBackoff(timedOut ? "claim_timeout" : "claim_unreachable") };
      }
      parsed = await response.text().then(text => { try { return JSON.parse(text); } catch { return undefined; } }, () => undefined);
    }
    if (!response.ok) {
      const code = isObject(parsed) ? safeCode(parsed.code) : undefined;
      const retryAfter = Number(response.headers.get("retry-after"));
      return { error: claimBackoff("claim_" + (code ?? "http_" + response.status), response.status,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined) };
    }
    if (!isObject(parsed)) return { error: claimBackoff("claim_invalid_response", response.status) };
    if (newServerMarker(parsed)) legacyServerUntil = 0;
    // Claim envelope (job or empty): the server's authoritative
    // revoked-account list may ride here, not only on a job. Forward it
    // before any work starts; a hook failure never blocks the claim.
    try { config.onServerPayload?.(parsed); } catch { /* exclusion update is best-effort here; the job itself is re-checked by the picker */ }
    if (emptyClaim(parsed, allowWaiting)) { claimOk(); return { empty: true }; }
    if (!validate(parsed)) {
      const code = safeCode(parsed.code);
      // A job-shaped answer without a lease token is an older server
      // (pre-lease): rendering for it would spend credits its deliver
      // path cannot accept. Back off and say so plainly; post/character
      // claims stay lease-optional so they keep working meanwhile.
      const serverTooOld = !code && typeof parsed.id === "string" &&
        parsed.leaseToken === undefined && isObject(parsed.brief);
      return { error: claimBackoff(serverTooOld ? "claim_server_too_old"
        : code === "no_job" ? "claim_invalid_empty" : code ? "claim_" + code : "claim_invalid_job", response.status) };
    }
    claimOk();
    return { job: parsed };
  }

  // Keeps the server-side claim alive while the render runs, so the job is not handed to another connector.
  // Tells the server how the connector is doing (Flow windows, balances, worker state), so a dashboard on another
  // machine can show it. Best effort: a server that does not know the action, or is down, changes nothing here.
  const report = () => config.report
    ? call("/api/connector/jobs", { action: "report", status: config.report() })
        .then(payload => {
          if (newServerMarker(payload)) legacyServerUntil = 0;
          // Report envelope: same authoritative revoked-account list.
          if (payload && typeof payload === "object") {
            try { config.onServerPayload?.(payload); } catch { /* best effort */ }
          }
        })
        .catch(() => {})
    : Promise.resolve();

  function keepAlive(id, leaseToken) {
    const interval = setInterval(() => {
      call("/api/connector/jobs", { action: "heartbeat", id, leaseToken }).catch(() => {});
      report();
    }, config.heartbeatMs);
    interval.unref();
    return () => clearInterval(interval);
  }

  // Extends a post/character lease while the work runs, so a slow upload
  // or drawing does not expire into review / a redraw. Best effort: an
  // older server without these actions answers invalid_action and the
  // original lease simply stands (mixed-version deploy order).
  function keepLeaseAlive(action, id, leaseToken) {
    const interval = setInterval(() => {
      if (leaseToken) call("/api/connector/jobs", { action, id, leaseToken }).catch(() => {});
      // The machine report rides along, like the render keep-alive: a
      // post runs minutes (upload, product panel) while tick() only
      // reports at its start, so without this the machine crossed the
      // server's 90 s freshness window mid-post and flapped
      // hilang-tampil in the panel (live 2026-12-25).
      report();
    }, config.heartbeatMs);
    interval.unref();
    return () => clearInterval(interval);
  }

  // One character picture for the Karakter page, if one is waiting. Pictures cost 0 Flow credits, so they are drawn
  // whenever no video can be worked on: none queued, or the queued one cannot be paid for yet.
  async function drawNextCharacter() {
    if (!config.drawCharacter) return undefined;
    const claimed = await callClaim({ action: "claim_character",
      machine: config.machine?.(), connectorRelease: config.connectorInfo?.().release,
      capabilities: { accountSlots: 1 } }, validCharacterJob,
      false, { action: "claim_character" });
    if (claimed.error) return claimed.error;
    if (claimed.empty) return undefined;
    const picture = claimed.job;
    enterRender();
    const stopLease = keepLeaseAlive("heartbeat_character", picture.id, picture.leaseToken);
    try {
      const made = await config.drawCharacter(picture.prompt);
      const saved = await call("/api/connector/jobs", { action: "finish_character", id: picture.id,
        ...(picture.leaseToken ? { leaseToken: picture.leaseToken } : {}),
        image: Buffer.from(made.bytes).toString("base64") });
      if (!saved?.id) throw new Error("character_" + (saved?.error ?? saved?.code ?? "not_saved"));
      state.lastError = null;
      return { outcome: "character", id: picture.id, error: undefined };
    } catch (error) {
      await call("/api/connector/jobs", { action: "fail_character", id: picture.id,
        ...(picture.leaseToken ? { leaseToken: picture.leaseToken } : {}),
        code: failCodeOf(error?.message, "character_failed") }).catch(() => {});
      state.lastError = "character: " + failCodeOf(error?.message, "character_failed");
      return { outcome: "character_failed", id: picture.id, error: undefined };
    } finally { stopLease(); exitRender(); }
  }

  // One storyboard scene still / Flow thumbnail, if one is waiting. Images
  // cost 0 Flow credits and unlock the video render gate, so they are drawn
  // before any video claim. The real product photo is fetched as reference.
  async function drawNextStoryboard() {
    if (!config.drawStoryboard) return undefined;
    const claimed = await callClaim({ action: "claim_storyboard",
      machine: config.machine?.(), connectorRelease: config.connectorInfo?.().release,
      capabilities: { accountSlots: 1 } }, validStoryboardJob,
      false, { action: "claim_storyboard" });
    if (claimed.error) return claimed.error;
    if (claimed.empty) return undefined;
    const scene = claimed.job;
    enterRender();
    const stopLease = keepLeaseAlive("heartbeat_storyboard", scene.id, scene.leaseToken);
    let reference;
    try {
      reference = await productReference(scene, "storyboard");
      if (!reference) throw new Error("product_reference_unavailable"); // never draw blind without the real product photo
      const made = await config.drawStoryboard(scene.prompt, reference);
      const info = config.connectorInfo?.() ?? {};
      const saved = await call("/api/connector/jobs", { action: "finish_storyboard", id: scene.id,
        ...(scene.leaseToken ? { leaseToken: scene.leaseToken } : {}),
        ...(config.machine?.() ? { machine: config.machine() } : {}),
        ...(Number.isInteger(info.release) ? { connectorRelease: info.release } : {}),
        ...(typeof info.briefVersion === "string" ? { briefVersion: info.briefVersion } : {}),
        image: Buffer.from(made.bytes).toString("base64") });
      if (!saved?.id) throw new Error("storyboard_" + (saved?.error ?? saved?.code ?? "not_saved"));
      state.lastError = null;
      return { outcome: "storyboard", id: scene.id, error: undefined };
    } catch (error) {
      await call("/api/connector/jobs", { action: "fail_storyboard", id: scene.id,
        ...(scene.leaseToken ? { leaseToken: scene.leaseToken } : {}),
        code: failCodeOf(error?.message, "storyboard_failed") }).catch(() => {});
      state.lastError = "storyboard: " + failCodeOf(error?.message, "storyboard_failed");
      return { outcome: "storyboard_failed", id: scene.id, error: undefined };
    } finally {
      stopLease(); exitRender();
      if (reference) await rm(reference, { force: true }).catch(() => {});
    }
  }

  // Posts one finished video whose time has come, for a TikTok account signed in to one of this machine's Chrome
  // windows (config.postAccounts lists their usernames, config.postVideo does the posting in TikTok Studio).
  // Posting comes before rendering: a post has a time, a render can wait a few minutes.
  async function postNext() {
    if (!config.postAccounts || !config.postVideo) return undefined;
    const usernames = config.postAccounts();
    if (!usernames.length) {
      // No TikTok account known on this machine (restart/update, tab not
      // read yet): recover the sign-in instead of never claiming. The
      // next tick claims with the recovered username (2026-12-25).
      await config.ensurePostAccounts?.().catch(() => {});
      return undefined;
    }
    // The posting flag rises BEFORE the claim is sent, not after it
    // returns: in between, the self-update lane saw an idle machine and
    // could restart the connector under a claim already in flight
    // (restartAfterUpdate only waits for isPosting()). An empty/error
    // claim lowers it again at once.
    posting++;
    const claimed = await callClaim({ action: "claim_post", usernames,
      machine: config.machine?.(), connectorRelease: config.connectorInfo?.().release,
      capabilities: { accountSlots: 1, ...(config.verifyPost ? { verifyPost: 1, proofPost: 1 } : {}) } }, validPostJob,
      false, { action: "claim_post", usernames })
      .catch(error => { posting--; throw error; });
    if (claimed.error) { posting--; return claimed.error; }
    if (claimed.empty) { posting--; return undefined; }
    const job = claimed.job;
    const stopLease = keepLeaseAlive("heartbeat_post", job.id, job.leaseToken);
    try {
      // Anti-double-post check: an uncertain outcome is verified against
      // TikTok Studio first; no video is downloaded or reposted here.
      if (job.verify) {
        const checked = config.verifyPost
          ? await config.verifyPost(job).catch(() => ({ outcome: "unknown" }))
          : { outcome: "unknown" };
        const verified = ["found_posted", "found_scheduled", "absent", "unknown"].includes(checked?.outcome)
          ? checked.outcome : "unknown";
        const finish = await callVerified("/api/connector/jobs", { action: "finish_post", id: job.id,
          ...(job.leaseToken ? { leaseToken: job.leaseToken } : {}),
          ok: true, verified, ...(checked?.url ? { url: checked.url } : {}), ...(checked?.proof ? { proof: checked.proof } : {}) });
        if (!finish.ok || finish.body?.ok !== true)
          throw Object.assign(new Error("finish_post_not_confirmed"), { unconfirmed: true });
        state.lastError = null;
        return { outcome: "verified_" + verified, id: job.id };
      }
      const response = await fetch(base() + "/api/connector/post-video?id=" + encodeURIComponent(job.id), {
        headers: { authorization: basic(), "x-asko-lease": job.leaseToken ?? "" },
        signal: AbortSignal.timeout(180_000), redirect: "error" });
      if (!response.ok) throw Object.assign(new Error("video_unavailable"), { retry: true });
      const bytes = Buffer.from(await response.arrayBuffer());
      // The cover: the photo of the product in the video's yellow cart (Menu Produk). Without it TikTok keeps its
      // own cover (a frame of the video); a missing cover never stops the post.
      const cover = job.cover ? await fetch(base() + "/api/connector/post-cover?id=" + encodeURIComponent(job.id), {
        headers: { authorization: basic(), "x-asko-lease": job.leaseToken ?? "" },
        signal: AbortSignal.timeout(60_000), redirect: "error" })
        .then(async reply => reply.ok ? { bytes: Buffer.from(await reply.arrayBuffer()), mime: reply.headers.get("content-type") ?? "" } : undefined)
        .catch(() => undefined) : undefined;
      if (job.cover && !cover?.bytes?.length)
        throw Object.assign(new Error("cover_not_set"), { retry: true, step: "cover" });
      const result = await config.postVideo(job, bytes, cover?.bytes?.length ? cover : undefined);
      const finish = await callVerified("/api/connector/jobs", { action: "finish_post", id: job.id,
        ...(job.leaseToken ? { leaseToken: job.leaseToken } : {}),
        ok: true, ...(result?.url ? { url: result.url } : {}), ...(result?.scheduled ? { scheduled: true } : {}), ...(result?.aiLabel ? { aiLabel: true } : {}), ...(result?.contentCheck ? { contentCheck: true } : {}), ...(result?.coverVerified ? { coverVerified: true } : {}), ...(result?.productVerified ? { productVerified: true } : {}), ...(result?.proof ? { proof: result.proof } : {}) });
      // The post may already be live: an unconfirmed finish is surfaced,
      // never silently counted as posted (the server may ask for a repost).
      if (!finish.ok || finish.body?.ok !== true)
        throw Object.assign(new Error("finish_post_not_confirmed"), { unconfirmed: true });
      state.posted++;
      state.lastError = null;
      return { outcome: "posted", id: job.id };
    } catch (error) {
      if (error?.unconfirmed) {
        // Do not report failure for a post that may be live, and do not
        // count it posted either: the server's lease sweep puts it in
        // review for the owner instead of asking for a blind repost here.
        state.lastError = "posting: finish_post_not_confirmed";
        return { outcome: "post_unconfirmed", id: job.id, error: "finish_post_not_confirmed" };
      }
      const raw = String(error?.code ?? error?.message ?? "");
      const code = /^[a-z0-9_]{1,60}$/.test(raw) ? raw : "browser_post_failed";
      // Safe failure detail only: the step name and, for a caption that did
      // not arrive, how many letters were read. The caption text itself is
      // never sent back or logged here.
      const step = /^[a-z0-9_]{1,40}$/.test(String(error?.step ?? "")) ? String(error.step) : undefined;
      // The poster writes "karakter" (graphemes); older posters wrote
      // "huruf". Accept both, always forward "karakter" so the detail
      // X/Y reaches the dashboard instead of collapsing to "tahap caption".
      const caption = code === "caption_not_set"
        ? /^caption terbaca (\d+) dari (\d+) (?:karakter|huruf)$/.exec(String(error?.detail ?? ""))
        : null;
      // Safe UI diagnosis from the poster (visible button/input words
      // only, values/IDs masked in-page): forwarded so the dashboard shows
      // what TikTok actually displayed, re-masked here as a second wall.
      const uiSnapshot = /^ui_changed_/.test(code) && typeof error?.detail === "string"
        && error.detail.includes("tampilan terlihat")
        ? error.detail.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]").replace(/\d{9,}/g, "[angka]").slice(0, 560) : null;
      const detail = caption ? `tahap caption: caption terbaca ${caption[1]} dari ${caption[2]} karakter`
        : uiSnapshot && step ? `tahap ${step}: ${uiSnapshot}`
        : step ? `tahap ${step}` : undefined;
      await call("/api/connector/jobs", { action: "finish_post", id: job.id,
        ...(job.leaseToken ? { leaseToken: job.leaseToken } : {}), ok: false, code, retry: !!error?.retry,
        ...(step ? { step } : {}), ...(detail ? { detail } : {}),
         ...(error?.aiLabel ? { aiLabel: true } : {}), ...(error?.contentCheck ? { contentCheck: true } : {}), ...(error?.coverVerified ? { coverVerified: true } : {}), ...(error?.productVerified ? { productVerified: true } : {}), ...(error?.proof ? { proof: error.proof } : {}) }).catch(() => {});
      state.lastError = "posting: " + code;
      return { outcome: "post_failed", id: job.id, error: code };
    } finally { stopLease(); posting--; }
  }

  // The product photo of a render job (or, with kind "background"/"character", the photo of the profile's active
  // background or character),
  // written next to the pending deliveries for the Flow pilot to upload as a reference image.
  async function productReference(job, kind = "product") {
    try {
      const response = await fetch(base() + "/api/connector/product-photo?id=" + encodeURIComponent(job.id) + (kind === "product" ? "" : "&kind=" + kind), {
        headers: { authorization: basic(), "x-asko-lease": job.leaseToken ?? "" },
        signal: AbortSignal.timeout(60_000), redirect: "error" });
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
      const response = await fetch(base() + "/api/connector/qc", { method: "POST",
        headers: { authorization: basic(), "x-asko-job": job.id, "x-asko-lease": job.leaseToken ?? "" }, body: form,
        signal: AbortSignal.timeout(180_000), redirect: "error" });
      const result = await response.json().catch(() => undefined);
      return response.ok && result?.checked === true && Array.isArray(result.shots) ? result : undefined;
    };
    const failedOf = result => result.shots.filter(shot => shot?.ok === false && Number.isInteger(shot.index))
      .map(shot => ({ index: shot.index, problems: Array.isArray(shot.problems) ? shot.problems.map(String).slice(0, 3) : [] }));
    const checkTwice = async items => await check(items).catch(() => undefined)
      ?? await check(items).catch(() => undefined);
    const first = await checkTwice(clips.map((clip, index) => ({ index, bytes: clip.bytes })));
    if (!first) return { qc: { checked: false, failed: [], retaken: [] } };
    let failed = failedOf(first);
    const retaken = [];
    let billing;
    // Every failed shot is retaken once, in batches of four: five failed
    // shots must not skip the retake and park on the owner.
    if (failed.length && config.retake) {
      const stillFailed = [];
      for (let start = 0; start < failed.length; start += 4) {
        const batch = failed.slice(start, start + 4);
        try {
          const again = await config.retake(job, rendered.renderedOn ?? profile, batch);
          billing = again?.billing ?? billing;
          const fresh = (again?.clips ?? []).filter(clip => Number.isInteger(clip.index) && clips[clip.index] && clip.bytes?.length);
          for (const clip of fresh) { clips[clip.index] = { ...clips[clip.index], bytes: clip.bytes }; retaken.push(clip.index); }
          if (!fresh.length) { stillFailed.push(...batch); continue; }
          const second = await checkTwice(fresh.map(clip => ({ index: clip.index, bytes: clip.bytes })));
          const passed = new Set(second ? second.shots.filter(shot => shot?.ok !== false).map(shot => shot.index) : []);
          const failedAgain = new Map(second ? failedOf(second).map(shot => [shot.index, shot]) : []);
          stillFailed.push(...batch.filter(shot => !passed.has(shot.index)).map(shot => failedAgain.get(shot.index) ?? shot));
        } catch (error) {
          state.lastError = "retake: " + String(error?.message ?? "failed").slice(0, 60);
          stillFailed.push(...batch);
        }
      }
      failed = stillFailed;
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
        method: "POST", headers: { authorization: basic(), "x-asko-job": entry.id,
          "x-asko-lease": entry.leaseToken ?? "" }, body: form,
        signal: AbortSignal.timeout(300_000), redirect: "error",
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) return { ok: true, result };
      // Held/revoked TikTok target and a direct row in review are also
      // retryable: the paid clips stay pending (3 days) until the user
      // activates a slot / approves the held post, instead of the job
      // failing terminally and the video being lost.
      const retry = response.status >= 500 || response.status === 408 || response.status === 429 ||
        result.code === "delivery_in_progress" || result.code === "delivery_target_changed" ||
        result.code === "tiktok_no_active_slot" || result.code === "tiktok_slot_revoked" ||
        result.code === "delivery_direct_review";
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
      call("/api/connector/jobs", { action: "heartbeat", id: entry.id, leaseToken: entry.leaseToken }).catch(() => {});
      if (entry.nextAt > now) continue;
      const sent = await deliver(entry);
      if (sent.ok) { await forget(entry.id); return delivered(entry.id, sent.result); }
      if (sent.retry && now - (entry.since ?? now) < PENDING_MS) {
        entry.attempts = (entry.attempts ?? 0) + 1;
        entry.nextAt = now + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(entry.attempts, 5));
        continue;
      }
      // Refused for good (the owner already rendered the draft again, the draft was deleted) or kept too long.
      await call("/api/connector/jobs", { action: "fail", id: entry.id, leaseToken: entry.leaseToken,
        code: sent.retry ? "delivery_expired" : failCodeOf(sent.code),
        ...(entry.billing ? { billing: entry.billing } : {}) }).catch(() => {});
      state.failed++;
      await forget(entry.id);
    }
    if (!pending.size) return undefined;
    // Entries whose retry time has not come must not block storyboard/
    // render ticks until then (4 Mukena starved behind a pending
    // delivery that was not even due, 2026-12-20).
    if ([...pending.values()].every(entry => entry.nextAt > Date.now())) return undefined;
    state.lastError = "delivery_pending";
    return { outcome: "delivery_pending", id: undefined, error: undefined, waiting: pending.size };
  }

  // Runs one claim-to-deliver cycle. Returns a short outcome so callers and tests can assert on it.
  async function tick() {
    if (state.busy) return { outcome: "busy" };
    state.busy = true;
    let claimedId = null;
    let claimedLeaseToken = undefined;
    try {
      await report();
      // Claim backoff: after a claim error no claim of any kind is sent until it expires, so a server that rejects
      // this connector's claim shape is not hammered every poll. A paid video waiting for delivery is not a claim
      // and is still sent meanwhile.
      if (state.claimBackoffUntil > Date.now()) {
        const late = await deliverPending();
        if (late) return late;
        return { outcome: "claim_backoff", error: state.lastError, id: undefined, retryAt: state.claimBackoffUntil };
      }
      const canDrawStoryboard = () => config.canStoryboard ? config.canStoryboard() : (!config.canClaim || config.canClaim());
      const posted = await postNext();
      if (posted) {
        // A failed/uncertain post must not monopolise every tick: the
        // storyboard queue still gets this tick (posting retries are
        // server-backoffed, storyboard is 0 credits).
        if (["post_failed", "post_unconfirmed", "verified_unknown"].includes(posted.outcome) && canDrawStoryboard()) {
          const drawn = await drawNextStoryboard();
          if (drawn) return drawn;
        }
        return posted;
      }
      // Storyboard stills before pending delivery/render: 0 credits, and
      // the video render gate stays locked until they pass QC. They must
      // keep moving even when the render balance/resource gate is closed
      // (4 Mukena stranded 2026-12-20), as long as the window is free.
      if (canDrawStoryboard()) {
        const drawn = await drawNextStoryboard();
        if (drawn) return drawn;
      }
      const late = await deliverPending();
      if (late) return late;
      if (config.canClaim && !config.canClaim()) { state.lastError = "not_ready_to_render"; return { outcome: "not_ready", error: undefined, id: undefined }; }
      const claim = await callClaim({ action: "claim",
        // Slot capability + affinity: this connector understands account-slot
        // constraints and lists the Flow accounts detected on this machine,
        // so the server never hands it a job for an account it does not hold.
        machine: config.machine?.(),
        ...(Number.isInteger(config.connectorInfo?.().release) ? { connectorRelease: config.connectorInfo().release } : {}),
        ...(typeof config.connectorInfo?.().hash === "string" ? { connectorHash: config.connectorInfo().hash } : {}),
        ...(typeof config.connectorInfo?.().briefVersion === "string" ? { briefVersion: config.connectorInfo().briefVersion } : {}),
        capabilities: { accountSlots: 1 },
        flowAccounts: (config.flowAccounts?.() ?? [])
          .filter(account => typeof account === "string" &&
            /^[^\s@]+@[^\s@]+$/.test(account) && account.length <= 254)
          .slice(0, 200),
        // Readiness fields are normalised to the claim schema here, so a
        // long gate/problem/profileRef can never make the new server
        // refuse the whole claim and degrade it to the legacy shape.
        flowProfiles: (config.flowProfiles?.() ?? []).flatMap(profile => {
          if (!profile || typeof profile.accountRef !== "string" ||
              !/^[^\s@]+@[^\s@]+$/.test(profile.accountRef) ||
              typeof profile.profileRef !== "string" || !profile.profileRef.trim()) return [];
          const cut = (value, max) => typeof value === "string" && value.trim()
            ? value.trim().slice(0, max) : undefined;
          return [{
            accountRef: profile.accountRef.slice(0, 254),
            profileRef: profile.profileRef.trim().slice(0, 80),
            ...(profile.machine && sanitizeMachineName(profile.machine)
              ? { machine: sanitizeMachineName(profile.machine) } : {}),
            ...(typeof profile.credits === "number" && Number.isFinite(profile.credits) && profile.credits >= 0
              ? { credits: profile.credits } : profile.credits === null ? { credits: null } : {}),
            ...(cut(profile.gate, 60) ? { gate: cut(profile.gate, 60) } : {}),
            ...(cut(profile.problem, 120) ? { problem: cut(profile.problem, 120) } : {}),
            ...(typeof profile.resting === "boolean" ? { resting: profile.resting } : {}),
            ...(Number.isInteger(profile.restingUntil) && profile.restingUntil >= 0
              ? { restingUntil: profile.restingUntil } : {}),
            ...(cut(profile.status, 40) ? { status: cut(profile.status, 40) } : {}),
          }];
        }).slice(0, 200) }, validRenderJob, true,
        { action: "claim" });
      if (claim.error) return claim.error;
      if (claim.empty) {
        // No video waiting: draw a character picture for the Karakter page, if one was asked for (0 Flow credits).
        const drawn = await drawNextCharacter();
        if (drawn) return drawn;
        state.lastError = null; return { outcome: "idle" };
      }
      const job = claim.job;
      claimedId = job.id;
      claimedLeaseToken = job.leaseToken;
      let stop = () => {};
      enterRender();
      try {
        // LEASE GATE (review PR #59, Tinggi 1): before Flow may spend anything, the server must confirm
        // this connector still holds the job. get_brief must answer 2xx with a valid brief for THIS job,
        // and the heartbeat that marks the job running must be confirmed ok. Any other answer — non-2xx,
        // broken JSON, timeout, ok:false — means no render, no post, no draw: the job is released by
        // letting its claim expire (nothing was spent, so it can be claimed again) and claims back off.
        // A scheduled draft may have waited since the last run; look up its latest date/time first.
        const briefReply = await callVerified("/api/connector/jobs",
          { action: "get_brief", id: job.id, leaseToken: job.leaseToken });
        if (briefReply.code === "draft_not_scheduled") throw Object.assign(new Error("draft_not_scheduled"), { fail: true });
        const latest = briefReply.body;
        if (!briefReply.ok || !isObject(latest) || latest.id !== job.id || !isObject(latest.brief) ||
            !Number.isInteger(latest.duration) || latest.duration <= 0 ||
            (latest.resolution !== "360p" && latest.resolution !== "720p"))
          throw leaseError("lease_get_brief_" + (safeCode(briefReply.code) ?? (briefReply.status ? "http_" + briefReply.status : briefReply.code ?? "invalid")));
        job.brief = { ...job.brief, ...latest.brief };
        job.duration = latest.duration;
        job.resolution = latest.resolution;
        // The lease is verified BEFORE any window is moved onto an
        // account: pickProfile switches the Chrome window and reads its
        // balance, and a job this connector does not own must not move
        // another job's window. This heartbeat also marks the job
        // running before Flow may spend anything: if this PC dies from
        // here on, the server does not render it again by itself (that
        // could charge the credits twice). Only after it confirms does
        // the best-effort keep-alive start.
        const heartbeat = await callVerified("/api/connector/jobs",
          { action: "heartbeat", id: job.id, leaseToken: job.leaseToken });
        if (!heartbeat.ok || heartbeat.body?.ok !== true)
          throw leaseError("lease_heartbeat_" + (safeCode(heartbeat.code) ?? (heartbeat.status ? "http_" + heartbeat.status : heartbeat.code ?? "not_confirmed")));
        leaseFailures = 0;
        stop = keepAlive(job.id, job.leaseToken);
        // The connector's own account pool picks a Flow account with enough credits for this job, and moves
        // that account's window onto the account first.
        const profile = config.pickProfile ? await config.pickProfile(Number(job.credits ?? 0), job) : undefined;
        // No account could pay right now (balances unreadable, every
        // account resting, or proven insufficient): nothing was spent, so
        // the job parks waiting for a readable/refilled balance instead of
        // failing permanently ("Render gagal: tidak ada akun Flow siap").
        if (!profile) throw Object.assign(new Error("flow_balance_wait"), { fail: true, wait: true, charged: 0 });
        // Record the account that will render (slot or legacy pool alike,
        // so revoking that account can stop this in-flight job) and
        // re-verify the lease after the window move, before any spend.
        const recorded = await callVerified("/api/connector/jobs",
          { action: "heartbeat", id: job.id, leaseToken: job.leaseToken,
            ...(profile.slotId ? { usedSlotId: profile.slotId } : {}),
            ...(profile.account ? { usedAccountRef: profile.account } : {}),
            usedFallback: profile.usedFallback === true });
        if (!recorded.ok || recorded.body?.ok !== true)
          throw leaseError("lease_heartbeat_" + (safeCode(recorded.code) ?? (recorded.status ? "http_" + recorded.status : recorded.code ?? "not_confirmed")));
        // The product photo (Menu Produk) and the photo of the active background (Background konten) are saved on
        // this machine and given to Flow as reference images: the product looks like its real photo, and every video
        // of the profile is filmed in the same place, whatever the product.
        const reference = job.brief?.product?.photo ? await productReference(job) : undefined;
        const place = job.brief?.background ? await productReference(job, "background") : undefined;
        // The active character's photo (Karakter): the face of the presenter comes from it.
        const person = job.brief?.characterPhoto ? await productReference(job, "character") : undefined;
        const firstFrame = job.brief?.storyboardFirstFrame ? await productReference(job, "first-frame") : undefined;
        if (reference) job.brief = { ...job.brief, productReference: reference };
        if (place) job.brief = { ...job.brief, backgroundReference: place };
        if (person) job.brief = { ...job.brief, characterReference: person };
        if (firstFrame) job.brief = { ...job.brief, firstFrameReference: firstFrame };
        const dropReference = () => Promise.all([reference, place, person, firstFrame].filter(Boolean).map(file => rm(file, { force: true }).catch(() => {})));
        let rendered;
        try { rendered = await rendering(job, profile); }
        catch (error) { await dropReference(); throw error; }
        const clips = Array.isArray(rendered) ? rendered : rendered?.clips;
        // A video is made of at most 4 clips (3 joins), a culinary review of 9 (one per shot).
        if (!Array.isArray(clips) || clips.length < 1 || clips.length > 9)
          throw Object.assign(new Error("invalid_clips"), { fail: true,
            ...(isObject(rendered?.billing) ? { billing: rendered.billing } : {}) });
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
        const entry = { id: job.id, leaseToken: job.leaseToken,
          clips: clips.map(clip => ({ bytes: clip.bytes, duration: clip.duration })),
          billing: billing ? (quality ? { ...billing, qc: quality.qc } : billing) : undefined, qc: quality?.qc, attempts: 0, nextAt: 0, since: Date.now() };
        const sent = await deliver(entry);
        if (sent.ok) return delivered(job.id, sent.result);
        // The video is paid for: a server that cannot be reached (or is briefly down) must not cost it. The clips are
        // kept on this machine and sent again by later ticks; the job is not failed, so "Coba lagi" never renders
        // (and pays for) the same video twice.
        if (sent.retry) { await keep(entry); state.lastError = "delivery_pending"; return { outcome: "delivery_pending", id: job.id, error: sent.code }; }
        throw Object.assign(new Error(sent.code), { fail: true, ...(billing ? { billing } : {}) });
      } finally { exitRender(); stop(); }
    } catch (error) {
      state.lastError = error.message;
      // Unverified lease before spend: nothing rendered/posted/drawn, the job is not failed and not parked;
      // its claim expires on the server and it can be claimed again. Claims back off meanwhile.
      if (claimedId && error.lease) {
        leaseFailures++;
        const retryAt = armBackoff(error.message, leaseFailures);
        return { outcome: "lease_unverified", error: error.message, id: claimedId, retryAt };
      }
      if (claimedId && error.wait) {
        // Parked before spending: same job waits for the user to activate another slot. Not a failure and
        // never rendered on another account. Parking is only allowed with an explicit charged:0 attestation
        // (review PR #59, Tinggi 2): a wait error that carries billing, a positive charge, or no attestation
        // at all must never park, because a parked job renders again and could spend twice. It fails
        // terminally instead, with the billing forwarded so the charge is recorded.
        const billing = isObject(error.billing) ? error.billing : undefined;
        // The charge is the largest figure any field attests: an explicit
        // charged:0 must not mask a billing total or per-scene charges.
        const sceneCharged = Array.isArray(billing?.scenes)
          ? billing.scenes.reduce((sum, scene) => sum +
              (Number.isFinite(scene?.charged) && scene.charged > 0 ? scene.charged : 0), 0)
          : 0;
        // A scene sum of 0 attests nothing by itself (billing may simply
        // not know the charge yet); only a positive sum speaks.
        const attested = [error.charged, billing?.charged, sceneCharged > 0 ? sceneCharged : undefined]
          .filter(value => Number.isFinite(value));
        const charged = attested.length ? Math.max(...attested) : undefined;
        const waitCodes = ["no_active_flow_slot", "active_flow_slot_unconnected",
          "active_flow_slot_insufficient", "active_flow_slot_not_ready", "flow_balance_wait"];
        if (charged === 0 && waitCodes.includes(error.message)) {
          // The attestation travels with the wait, billing synthesized as
          // {charged:0} when the error carried none (flow_not_ready /
          // usage-limit after the heartbeat): a running job may only park
          // with that explicit zero, and the server enforces the same rule.
          const waitBilling = billing ? { ...billing, charged: 0 } : { charged: 0 };
          let reply = await callVerified("/api/connector/jobs", { action: "wait", id: claimedId,
            leaseToken: claimedLeaseToken, code: error.message, charged: 0, billing: waitBilling });
          if (reply.status === 400 && reply.code === "invalid_action") {
            // Only an older server's strict wait schema rejects these fields
            // outright. Retrying the legacy shape is safe only here, where
            // charged:0 is attested locally; an invariant refusal from a
            // current server (ok:false) is never retried around.
            reply = await callVerified("/api/connector/jobs", { action: "wait", id: claimedId, code: error.message });
          }
          if (reply.ok && reply.body?.ok === true)
            return { outcome: "waiting", error: error.message, id: claimedId };
          // The park was not confirmed: do not pretend the job waits. Back off; the claim expires and the
          // job can be claimed again (nothing was spent).
          leaseFailures++;
          const retryAt = armBackoff("wait_not_confirmed", leaseFailures);
          return { outcome: "error", error: "wait_not_confirmed", id: claimedId, retryAt };
        }
        state.failed++;
        const code = waitCodes.includes(error.message) ? "render_interrupted" : failCodeOf(error.message);
        const forwarded = billing ?? (charged !== undefined ? { charged } : undefined);
        await call("/api/connector/jobs", { action: "fail", id: claimedId, leaseToken: claimedLeaseToken, code,
          ...(forwarded ? { billing: forwarded } : {}) }).catch(() => {});
        state.lastError = code;
        return { outcome: "error", error: code, id: claimedId };
      }
      if (claimedId && error.fail) {
        state.failed++;
        // What Flow charged for clips it finished before the failure travels with the failure, so credits already
        // spent are recorded even though no video is delivered.
        const billing = isObject(error.billing) ? error.billing
          : Number.isFinite(error.charged) ? { charged: error.charged } : undefined;
        await call("/api/connector/jobs", { action: "fail", id: claimedId, leaseToken: claimedLeaseToken,
          code: failCodeOf(error.message),
          ...(billing ? { billing } : {}) }).catch(() => {});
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
    // The poll loop respects claim backoff (capped at a minute so reporting and pending deliveries stay fresh);
    // tick() itself also refuses to claim while backing off, which covers manual ticks.
    const loop = async () => {
      await tick();
      if (state.running) timer = setTimeout(loop, Math.max(config.pollMs, Math.min(state.claimBackoffUntil - Date.now(), 60_000)));
    };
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

