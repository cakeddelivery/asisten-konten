// Normalized connector resource-guard report (connector/resource-guard.mjs).
// Older connectors send no `resources` field at all: that reads as undefined,
// never as a held machine, so mixed old/new fleets keep working.

export type ConnectorResources = {
  enabled: boolean;
  held: boolean;
  reason: string | null;
  reasons: { code: string; label: string }[];
  ram: { totalBytes: number | null; availableBytes: number | null; usedPercent: number | null };
  swap: { totalBytes: number | null; freeBytes: number | null; usedPercent: number | null };
  disk: { totalBytes: number | null; freeBytes: number | null; usedPercent: number | null };
  openWindows: number;
  activeWindows: number;
  maxActiveWindows: number;
  checkedAt: string | null;
  // The snapshot itself is old: readings must not be shown as current, and
  // a stale "healthy" must not vouch for the machine.
  stale: boolean;
};

export const RESOURCE_SNAPSHOT_FRESH_MS = 5 * 60_000;

const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const percent = (value: unknown) => {
  const number = num(value);
  return number === null ? null : Math.min(100, Math.round(number * 10) / 10);
};
const int = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 ? Math.min(Number(value), 1000) : 0;

// ---- Secret sanitization for connector free-text (report/billing) ----
// Allowlisted fields can still carry a secret verbatim in free text
// (problem, note, lastError, label, reason, trigger, displayName, ...).
// These helpers are the single scrubber for that text, on store AND on read
// of rows written before it existed. Interface for other modules:
//   sanitizeFreeText(value, max)      -> string | null (null when empty)
//   sanitizeFlowProjectUrl(value)     -> string | undefined (origin+path)
//   sanitizeSecretBearingValue(value) -> deep-scrubbed copy (secret keys
//                                        dropped, projectUrl stripped)
// A redacted value is replaced by SECRET_REDACTED, never echoed back.

export const SECRET_REDACTED = '[rahasia-dihapus]';

// Secret-bearing key names, including the spaced spellings a log line uses
// ("session id:", "access token =", "api key:"). Zero-width/format
// characters are stripped before matching, so "tok\u200ben=…" cannot slip
// past by hiding inside the key name.
const SECRET_KEY = String.raw`(?:set[\s_-]?cookie|cookie|session[\s_-]?id|session|sid|access[\s_-]?token|refresh[\s_-]?token|id[\s_-]?token|token|authorization|auth|password|passwd|secret|api[\s_-]?key|private[\s_-]?key|credential[s]?|bearer)`;

// Homoglyphs that can hide inside a secret key name ("tоken" with a
// Cyrillic о): folded to Latin before matching, so the key is recognised
// however it is spelled. Ordinary Indonesian text carries none of these.
const HOMOGLYPHS: Record<string, string> = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c',
  '\u0445': 'x', '\u0443': 'y', '\u0456': 'i', '\u0458': 'j', '\u0455': 's',
  '\u04bb': 'h', '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041a': 'K',
  '\u041c': 'M', '\u041d': 'H', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C',
  '\u0422': 'T', '\u0425': 'X', '\u03b1': 'a', '\u03bf': 'o', '\u03c1': 'p',
  '\u03c4': 't', '\u03bd': 'v', '\u03ba': 'k', '\u0454': 'e',
};
const foldHomoglyphs = (value: string) =>
  value.normalize('NFKC').replace(/[\u0430-\u04bb\u03b1-\u03c4]/g,
    char => HOMOGLYPHS[char] ?? char);

// One chunk of a possibly chunked secret: letters+digits mixed, or a long
// mixed-case letter run. Ordinary words, dates, codes (snake_case words),
// and hostnames (VM-18-187-ubuntu) are not opaque chunks.
const opaqueChunk = (chunk: string): boolean => {
  if (chunk.length < 5) return false;
  const digit = /\d/.test(chunk), letter = /[A-Za-z]/.test(chunk);
  if (digit && letter) return true;
  return chunk.length >= 18 && /[a-z]/.test(chunk) && /[A-Z]/.test(chunk);
};

/**
 * An account email that may be stored as an identifier: short name chunks
 * only. A dotted-letter or long single-chunk local part
 * (abcdef.ghijkl.mnopqr.stuvwx@…, a 20-letter chunk) is a secret wearing
 * an email shape, not an account, and is refused/redacted everywhere.
 */
export function plausibleAccountEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const email = value.trim().toLowerCase();
  if (email.length > 254) return undefined;
  const match = /^([^\s@]+)@([^\s@]+)$/.exec(email);
  if (!match) return undefined;
  const [, local, domain] = match;
  const chunks = local.split(/[._%+-]/);
  // Bounded so an opaque value cannot ride in email shape: a short local
  // part, at most three name chunks, one chunk may carry a digit suffix
  // (produksi9), never a row of letter+digit chunks (abcdef12.ghijkl34.…)
  // or two long letter chunks (abcdefghijklmnop.qrstuvwxyzab12@…).
  // Ordinary accounts (cakeddelivery@, akun.flow.produksi9@) still pass.
  if (local.length > 24 || chunks.length > 3) return undefined;
  const digitChunks = chunks.filter(chunk => /\d/.test(chunk));
  if (digitChunks.length > 1) return undefined;
  if (!chunks.every(chunk =>
    /^[a-z]{1,13}$/.test(chunk) || /^[a-z]{1,10}\d{1,4}$/.test(chunk) ||
    /^\d{1,12}$/.test(chunk))) {
    return undefined;
  }
  const labels = domain.split('.');
  if (labels.length < 2 ||
      !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,14}[a-z0-9])?$/.test(label)) ||
      !/^[a-z]{2,}$/.test(labels.at(-1)!)) return undefined;
  return email;
}

/**
 * A TikTok username shape that is really an opaque value: digits
 * interspersed with letters (a1b2c3…), or a very long bare run. Ordinary
 * handles (toko.lama, cakeddelivery, toko123) are not opaque. Shared by
 * the report allowlist and the publish-URL scrubber so both bound the
 * same shapes; a token holder can still encode into a short ordinary
 * handle — that residual is documented in connector/README.md.
 */
export function opaqueUsername(value: string): boolean {
  const bare = value.replace(/[._]/g, '');
  if (bare.length > 20) return true;
  if (bare.length >= 10 && /\d[A-Za-z]/.test(bare) && /[A-Za-z]\d/.test(bare)) {
    return true;
  }
  return bare.length >= 12 && opaqueChunk(bare);
}

export function sanitizeFreeText(value: unknown, max = 300): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  // Cap BEFORE scrubbing: only the first `max` characters can ever be
  // stored, so a 50k report field is cut to stored length first and the
  // scrubber below only ever sees a bounded, linear-sized input. A
  // secret split across the cap boundary loses its tail with the cut;
  // its head is still scrubbed as an opaque chunk below.
  const capped = value.slice(0, Math.max(0, max));
  if (!capped.trim()) return null;
  let out = foldHomoglyphs(capped)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '');
  // URLs: query/fragment can carry tokens; keep origin+path only, drop
  // userinfo, and redact any opaque path segment (a short token riding
  // in the path is still a token). A URL that does not parse loses its
  // query/fragment tail and its opaque segments the same way.
  const scrubPath = (path: string) => path.split('/').map(segment => {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* keep raw */ }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(decoded)) {
      return segment; // a UUID identifier, not a secret
    }
    return opaqueChunk(decoded) && decoded.length >= 10 ? SECRET_REDACTED : segment;
  }).join('/');
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, raw => {
    try {
      const url = new URL(raw);
      return url.origin + scrubPath(url.pathname);
    } catch {
      const tail = raw.split(/[?#]/)[0];
      const scheme = tail.indexOf('://');
      const slash = scheme >= 0 ? tail.indexOf('/', scheme + 3) : -1;
      return slash >= 0 ? tail.slice(0, slash) + scrubPath(tail.slice(slash)) : tail;
    }
  });
  // Plausible account emails are identifiers, protected from the opaque
  // redaction below. An email-shaped secret (one long opaque local chunk,
  // or chunks with digits inside) is NOT protected: its local part is
  // redacted like any other opaque chunk.
  const emails: string[] = [];
  out = out.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, email => {
    if (!plausibleAccountEmail(email)) return email;
    emails.push(email);
    return `\uE000${emails.length - 1}\uE001`;
  });
  // key=value / key: value for known secret-bearing keys, including cookie
  // names that embed SID/session/token/auth. The value may be chunked
  // with spaces/colons/dots/dashes/underscores/slashes: every following
  // opaque chunk (and the separators between them) is consumed, so a
  // secret split to dodge the scrubber is still removed whole.
  const chunkSeq = String.raw`[A-Za-z0-9+/=_-]{4,}(?:[\s:;,._\/-]+[A-Za-z0-9+/=_-]{4,})*`;
  out = out.replace(
    new RegExp(String.raw`\b(${SECRET_KEY}|[A-Za-z0-9_-]*(?:SID|session|token|auth)[A-Za-z0-9_-]*)\s*[:=]\s*(?:"[^"]*"|'[^']*'|${chunkSeq}|[^\s;,]+)`, 'gi'),
    (match, key: string) => {
      const value = match.slice(match.indexOf(key) + key.length)
        .replace(/^\s*[:=]\s*/, '').replace(/^["']|["']$/g, '');
      const chunks = value.split(/[\s:;,._\/-]+/).filter(Boolean);
      // Only consume past the first chunk when the chunks look opaque;
      // "token: habis masa berlaku" keeps its ordinary words.
      const opaque = chunks.some(chunk => opaqueChunk(chunk)) ||
        (chunks.length === 1 && chunks[0].length >= 12);
      return opaque ? `${key}=${SECRET_REDACTED}` : match;
    },
  );
  // A secret key naming its value with no separator at all ("SID abc123…",
  // "session id abc123…"), chunked or not: redact when the value looks
  // opaque, so ordinary words after "token"/"session" survive.
  out = out.replace(
    new RegExp(String.raw`\b(${SECRET_KEY})\s+(?:"([^"]{8,})"|'([^']{8,})'|(${chunkSeq}))`, 'gi'),
    (match, key: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      const chunks = value.split(/[\s:;,._\/-]+/).filter(Boolean);
      const opaque = chunks.some(chunk => opaqueChunk(chunk)) ||
        (chunks.length === 1 && chunks[0].length >= 20);
      return opaque ? `${key} ${SECRET_REDACTED}` : match;
    },
  );
  // Authorization schemes and JWTs.
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${SECRET_REDACTED}`);
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,}){1,2}\b/g, SECRET_REDACTED);
  // A chunked secret standing alone: two or more opaque chunks separated
  // by spaces/colons, long enough together to be one secret split apart.
  out = out.replace(
    /[A-Za-z0-9+/=_-]{5,}(?:[\s:;,]+[A-Za-z0-9+/=_-]{5,})+/g,
    match => {
      const chunks = match.split(/[\s:;,]+/).filter(Boolean);
      const opaqueCount = chunks.filter(chunk => opaqueChunk(chunk)).length;
      return opaqueCount >= 2 && chunks.join('').length >= 15
        ? SECRET_REDACTED : match;
    },
  );
  // Shorter chunked secrets: runs of 4-character mixed chunks
  // (abc1 def2 ghi3 …, abc1-def2-…) and runs of equal-length letter-only
  // chunks (abcde fghij klmno pqrst uvwxy). A run of ordinary Indonesian
  // words survives: letter chunks that all end in a vowel (toko kami
  // dari sini) are a phrase, not a chunked secret — encoding into such a
  // phrase remains possible for a token holder and is a documented
  // residual (connector/README.md), not a claim this scrubber closes.
  out = out.replace(
    /(?<![A-Za-z0-9])[A-Za-z0-9]{4,6}(?:[\s:;,._\/-]+[A-Za-z0-9]{4,6}){2,}(?![A-Za-z0-9])/g,
    match => {
      // Scan for a qualifying sub-run inside the maximal run, so an
      // ordinary word next to the chunks ("Disk penuh abc1 def2 …")
      // survives while the chunked secret itself is redacted.
      const parts = match.split(/([\s:;,._\/-]+)/);
      const chunks = parts.filter((_, index) => index % 2 === 0);
      const mixed = (chunk: string) =>
        /\d/.test(chunk) && /[A-Za-z]/.test(chunk);
      const qualifies = (from: number, to: number): boolean => {
        const run = chunks.slice(from, to);
        if (run.length >= 3 && run.every(chunk => chunk.length === 4) &&
            run.filter(mixed).length >= 2) return true;
        return run.length >= 4 &&
          run.every(chunk => /^[A-Za-z]+$/.test(chunk) &&
            chunk.length === run[0].length) &&
          !run.every(chunk => /[aeiou]$/i.test(chunk));
      };
      let result = '';
      for (let i = 0; i < chunks.length;) {
        let end = i;
        for (let j = chunks.length; j > i; j--) {
          if (qualifies(i, j)) { end = j; break; }
        }
        if (end > i) {
          result += SECRET_REDACTED;
          if (end < chunks.length) result += parts[end * 2 - 1];
          i = end;
        } else {
          result += chunks[i];
          if (i + 1 < chunks.length) result += parts[i * 2 + 1];
          i++;
        }
      }
      return result;
    },
  );
  // A secret cut by the storage cap: the truncated tail chunk left at the
  // boundary (… abc1) is redacted instead of stored as a fragment.
  if (value.length > max) {
    out = out.replace(/\s+[A-Za-z0-9]{4,8}$/, tail =>
      /\d/.test(tail) && /[A-Za-z]/.test(tail)
        ? ` ${SECRET_REDACTED}` : tail);
  }
  // Single opaque tokens: a letters+digits chunk of 12+ (or any 24+ run)
  // in a connector report is a session id / API key until proven
  // otherwise. Snake_case codes and hostnames survive: their segments
  // are words or numbers, never mixed chunks.
  out = out.replace(/[A-Za-z0-9_+\-/=.]{12,}/g, token => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token) ||
      /^(?:flow|tiktok)-legacy-[0-9a-f]{16}$/.test(token)) {
      return token; // known identifier shapes, not secrets
    }
    const segments = token.split(/[._\-/=+]+/).filter(Boolean);
    if (segments.every(segment => /^[A-Za-z]+$/.test(segment) || /^\d+$/.test(segment)) &&
      token.length < 20) return token;
    return segments.some(segment => opaqueChunk(segment)) || token.length >= 24
      ? SECRET_REDACTED : token;
  });
  out = out.replace(/\uE000(\d+)\uE001/g, (_match, index) => emails[Number(index)] ?? '');
  out = out.replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return out || null;
}
/** Alias: scrub secrets out of a free-text connector field. */
export const sanitizeConnectorFreeText = sanitizeFreeText;
export const stripSecretsFromText = sanitizeFreeText;

/**
 * A Flow project URL, kept only when the path is exactly a project path:
 * https on flow.google.com, no userinfo/query/fragment, and the project id
 * is a UUID — the only project-id shape Flow itself uses. A short opaque
 * id (≤20 chars) is indistinguishable from a token riding in the path, so
 * any other path is dropped whole rather than stored.
 */
// Only a versioned UUID (version 1-5, variant 8/9/a/b) is a Flow project
// id: 32 arbitrary hex digits wearing a UUID shape are refused. A crafted
// versioned UUID can still encode data for a token holder; that residual
// is documented in connector/README.md and the UI claim is worded for it.
const FLOW_PROJECT_PATH =
  /^\/(?:u\/\d{1,3}\/)?project\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/?$/i;
export function sanitizeFlowProjectUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.hostname !== 'flow.google.com' ||
      url.username || url.password) return undefined;
    if (!FLOW_PROJECT_PATH.test(url.pathname)) return undefined;
    return url.origin + url.pathname.replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

/**
 * A TikTok post URL that may be stored as publish_id: https on
 * www.tiktok.com with exactly a post path (/@user/video/<id> or
 * /@user/photo/<id>), rebuilt as origin+path so query/fragment — where a
 * token could ride — never reaches storage. Anything else is undefined
 * and the caller stores its generic marker instead.
 */
const TIKTOK_POST_PATH = /^\/@([A-Za-z0-9._]{2,24})\/(video|photo)\/(\d{5,25})\/?$/;
export function sanitizeTikTokPublishUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.hostname !== 'www.tiktok.com' ||
      url.username || url.password || url.port) return undefined;
    const match = TIKTOK_POST_PATH.exec(url.pathname);
    if (!match) return undefined;
    // The username is not needed to identify the post, and a long opaque
    // username-shaped segment is indistinguishable from a token: it is
    // replaced, never stored. Ordinary usernames stay readable.
    const username = match[1];
    return `${url.origin}/@${opaqueUsername(username) ? '_' : username}/${match[2]}/${match[3]}`;
  } catch {
    return undefined;
  }
}

/**
 * Failure codes that may be stored and shown: a known-code allowlist, not
 * a shape. A shape (snake_case, short segments) still lets a secret ride
 * in chunked by underscores, so anything not listed — free text, a raw
 * tool error, an unknown platform code — collapses to the caller's
 * generic fallback. Known raw errors are mapped by the caller
 * (lib/fail-code) before this, so flow_unreachable and friends keep
 * their meaning. Numeric-suffix families (upload_http_500) and the
 * shop_/save_ prefixes of a listed code are the only patterns.
 */
export const KNOWN_FAIL_CODES = new Set([
  // Render / Flow
  'render_failed', 'render_interrupted', 'render_not_configured',
  'no_profile', 'flow_not_ready', 'flow_unreachable', 'flow_ui_changed',
  'flow_page_changed', 'flow_usage_limit', 'flow_policy_refused',
  'flow_render_timeout', 'flow_render_failed', 'flow_queue_failed',
  'flow_result_mismatch', 'flow_file_missing', 'flow_file_empty', 'prompt_missing',
  'flow_host_unavailable', 'insufficient_credits', 'flow_quote_exceeded',
  'pilot_not_configured', 'profile_port_missing', 'brief_missing',
  'brief_invalid', 'invalid_duration', 'invalid_clips', 'too_many_scenes',
  'draft_not_found', 'draft_not_scheduled', 'server_not_configured',
  'stale_claim', 'lease_lost', 'job_not_claimed', 'not_ready_to_render',
  'delivery_pending', 'delivery_expired', 'delivery_failed',
  'delivery_in_progress', 'delivery_target_changed', 'delivery_direct_review',
  'creator_unavailable', 'creator_options_changed', 'invalid_caption',
  'account_age_restricted', 'account_not_in_window', 'account_mismatch',
  'account_not_detected', 'account_not_ready', 'account_revoked',
  'account_switch_failed', 'age_restricted', 'reauth_required',
  'unavailable', 'chrome_not_found', 'chrome_not_started',
  'chrome_unreachable', 'cdp_unreachable', 'connector_error',
  'resource_held', 'resource_snapshot_missing', 'resource_snapshot_stale',
  'ram_available_low', 'ram_used_high', 'swap_used_high', 'disk_free_low',
  'disk_used_high', 'active_windows_over_limit',
  // Slot queue
  'no_active_flow_slot', 'active_flow_slot_unconnected',
  'active_flow_slot_insufficient', 'active_flow_slot_not_ready', 'flow_balance_wait',
  'active_flow_slot_not_retained', 'active_flow_slot_not_detected',
  'active_flow_slot_profile_not_detected', 'active_flow_slot_machine_mismatch',
  'active_flow_slot_on_other_machine', 'connector_capability_required',
  'connector_machine_required', 'slot_constraint_invalid',
  'account_slot_revoked', 'tiktok_slot_revoked', 'tiktok_no_active_slot',
  'used_account_rejected',
  // Posting / direct
  'browser_post_failed', 'browser_post_interrupted', 'browser_step_failed', 'verify_absent_retry', 'post_timeout',
  // TikTok Studio step failures from connector/tiktok-poster.mjs
  // (PostError "ui_changed_" + step): the step name is the diagnosis.
  'ui_changed_add_link', 'ui_changed_ai_label', 'ui_changed_caption', 'ui_changed_confirm', 'ui_changed_content_check', 'ui_changed_cover', 'ui_changed_open', 'ui_changed_post', 'ui_changed_privacy', 'ui_changed_privacy_option', 'ui_changed_processing', 'ui_changed_product_add', 'ui_changed_product_next', 'ui_changed_product_pick', 'ui_changed_product_search', 'ui_changed_product_verify', 'ui_changed_schedule_button', 'ui_changed_schedule_calendar', 'ui_changed_schedule_check', 'ui_changed_schedule_date', 'ui_changed_schedule_hour', 'ui_changed_schedule_minute', 'ui_changed_schedule_option', 'ui_changed_schedule_time', 'ui_changed_upload',
  'caption_not_set', 'schedule_unavailable', 'publication_uncertain',
  'post_status_unknown', 'shop_post_failed', 'cart_unavailable',
  'shop_creator_disconnected', 'tiktok_login_required',
  'tiktok_window_missing', 'tiktok_publication_failed', 'captcha',
  'captcha_after_post', 'rate_limited', 'ai_label_not_set', 'content_check_not_set',
  'product_link_unavailable', 'product_not_attached', 'product_not_found',
  'invalid_video_metadata', 'invalid_upload', 'invalid_upload_url',
  'direct_post_disabled', 'direct_post_init_failed', 'account_changed',
  'publish_scope_required', 'qc_failed', 'qc_regenerated', 'video_unavailable',
  'finish_post_not_confirmed', 'token_failed', 'api_failed',
  'skipped_overdue', 'proof_unverified', 'verify_unverified', 'proof_pending', 'proof_missing',
  // Character / misc
  'character_failed', 'character_not_saved', 'storyboard_failed',
  'storyboard_finish_failed', 'busy', 'invalid_account',
  'invalid_profile', 'invalid_json', 'invalid_action', 'invalid_job',
  'not_found', 'too_large', 'quota', 'signed_out', 'unknown_account',
  'profile_changed', 'report_too_large', 'ffmpeg_unavailable',
  'gemini_not_connected', 'food_clips_mismatch', 'image_paid',
  'claim_server_too_old', 'claim_invalid_response', 'claim_invalid_job',
  'claim_invalid_empty', 'claim_timeout', 'claim_unreachable',
  'wait_not_confirmed', 'worker_not_started', 'duplicate_profile',
  'machine_name_invalid', 'bundle_not_newer', 'bundle_same_release_diverged',
  'workspace_unreadable',
  'no_screenshot', 'no_server', 'not_verified',
]);
export function safeFailCode(value: unknown, fallback = 'render_failed'): string {
  if (typeof value !== 'string') return fallback;
  const code = value.trim().toLowerCase();
  if (KNOWN_FAIL_CODES.has(code)) return code;
  // upload_http_500 / deliver_failed_503 / http_429: status families.
  if (/^(?:upload_http|deliver_failed|http)_[1-5]\d\d$/.test(code)) return code;
  // shop_<listed> and save_<listed>: prefixed forms of a known code.
  const prefixed = /^(?:shop|save)_(.+)$/.exec(code);
  if (prefixed && KNOWN_FAIL_CODES.has(prefixed[1])) return code;
  return fallback;
}

/**
 * A machine name that may be stored (lease_owner, report machine key),
 * sanitised the same way on server and connector
 * (connector/machine-name.mjs, keep the two in step): a hostname, or
 * hostname-like words separated by single spaces ("VM-18-187-ubuntu",
 * "PC Toko"). Characters outside the hostname shape (the apostrophe in
 * a Windows name like PC O'Brien, accents, other punctuation) become
 * "-", so a real machine name is handled explicitly and identically on
 * both sides instead of being rejected into a legacy claim or a shared
 * "default" report. When sanitising actually changes the name (lossy:
 * punctuation, accents, homoglyphs folded away), a short hash suffix of
 * the raw name is appended, so two different raw names that sanitise to
 * the same base (PC O'Brien vs PC O-Brien, Café-PC vs Cafe-PC,
 * PC Toko! vs PC Toko?) stay distinct machines instead of sharing one
 * report/affinity/Layar row. A name already in sanitised (suffixed)
 * form sanitises to itself. A long letters+digits chunk — a token,
 * whole or split by spaces — is still refused, as is any secret-bearing
 * word: sanitising must never launder a secret into a stored name.
 * Anything refused is undefined, so the caller can fail explicitly
 * instead of storing the raw claim field or a colliding default.
 */
const machineNameHash = (raw: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').slice(0, 6);
};
export function sanitizeMachineName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const raw = value.trim().replace(/\s+/g, ' ');
  const folded = foldHomoglyphs(value).normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  const name = folded.trim().replace(/\s+/g, ' ')
    .split(' ')
    .map(word => word.replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/-{2,}/g, '-').replace(/^[-._]+|[-._]+$/g, ''))
    .filter(Boolean).join(' ');
  if (!name || name.length > 63) return undefined;
  const words = name.split(' ');
  if (words.length > 4) return undefined;
  // A trailing hash suffix (ours, from an earlier sanitise) does not
  // count toward the word/opaque limits, so the suffixed form is stable.
  const bareWords = words.map((word, index) => index === words.length - 1
    ? word.replace(/-[0-9a-f]{6}$/, '') : word);
  for (const word of bareWords) {
    if (word.length > 24) return undefined;
    for (const label of word.split(/[._-]+/).filter(Boolean)) {
      if (label.length > 16) return undefined;
      if (/^(?:sid|session|cookie|token|secret|password|passwd|auth|bearer|credential|credentials)$/i
        .test(label)) return undefined;
      // A mixed letters+digits label longer than a hostname label
      // (abc123secret, valueXYZ0123) is a token chunk, not a machine.
      if (/\d/.test(label) && /[A-Za-z]/.test(label) && label.length > 8) {
        return undefined;
      }
      // Mixed-case long letter labels are token chunks too.
      if (label.length > 12 && /[a-z]/.test(label) && /[A-Z]/.test(label)) {
        return undefined;
      }
    }
  }
  // Two or more opaque words together are one chunked token.
  if (bareWords.filter(word => opaqueChunk(word.replace(/[._-]/g, ''))).length >= 2) {
    return undefined;
  }
  if (name === raw) return name;
  const suffix = `-${machineNameHash(raw)}`;
  return name.slice(0, 63 - suffix.length).replace(/[-._ ]+$/, '') + suffix;
}
/** Alias: the stored form of a machine name, or undefined when refused. */
export const safeMachineName = sanitizeMachineName;

const SECRET_FIELD = /^(?:.*(?:cookie|session|token|password|secret|api[_-]?key|private[_-]?key|credential|authorization).*)$/i;

/**
 * Deep-scrub an arbitrary connector report/billing value: secret-named keys
 * are dropped at any depth, `projectUrl` is reduced to origin+path, and
 * every remaining string passes sanitizeFreeText. Numbers/booleans/null and
 * structure are preserved, so allowlist sanitizers can run this first (on
 * store) and again on read for rows written before scrubbing existed.
 */
export function sanitizeSecretBearingValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (typeof value === 'string') {
    // A shape-validated ISO timestamp is data, not a chunked secret.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) {
      return value.trim();
    }
    return sanitizeFreeText(value, 500) ?? undefined;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map(item => sanitizeSecretBearingValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
      if (SECRET_FIELD.test(key)) continue;
      if (key === 'projectUrl') {
        const url = sanitizeFlowProjectUrl(item);
        if (url) out[key] = url;
        continue;
      }
      const clean = sanitizeSecretBearingValue(item, depth + 1);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return value;
}

// Resource-guard reason labels are canonical templates rebuilt from the
// code (plus the guard's own numbers, extracted as numbers only): the
// supplied label/reason text is never stored, so this field carries no
// free text at all. Unknown codes are dropped with their labels.
const RESOURCE_REASON_LABELS: Record<string, (numbers: string[]) => string> = {
  ram_available_low: n => `RAM tersedia tinggal ${n[0] ?? '?'} MB`,
  ram_used_high: n => `RAM terpakai ${n[0] ?? '?'}%`,
  swap_used_high: n => `Swap terpakai ${n[0] ?? '?'}%`,
  disk_free_low: n => `Disk kosong tinggal ${n[0] ?? '?'} GB`,
  disk_used_high: n => `Disk terpakai ${n[0] ?? '?'}%`,
  active_windows_over_limit: n =>
    `${n[0] ?? '?'} jendela produksi aktif, batas ${n[1] ?? '?'}`,
  resource_snapshot_missing: () => 'Kondisi mesin belum terbaca',
  resource_snapshot_stale: () =>
    'Kondisi mesin terakhir sudah basi dan belum terbaca ulang',
  resource_held: () => 'Pekerjaan baru ditahan agar mesin tetap responsif',
};
const part = (value: unknown, keys: string[]) => {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.fromEntries(keys.map(key => [key, key === 'usedPercent' ? percent(source[key]) : num(source[key])]));
};

export function normalizeConnectorResources(value: unknown, now = Date.now()): ConnectorResources | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const reasons = Array.isArray(raw.reasons)
    ? raw.reasons.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const rawCode = (item as Record<string, unknown>).code;
        const template = typeof rawCode === 'string'
          ? RESOURCE_REASON_LABELS[rawCode] : undefined;
        if (!template || typeof rawCode !== 'string') return [];
        const supplied = (item as Record<string, unknown>).label;
        const allNumbers = typeof supplied === 'string'
          ? (supplied.match(/\d+(?:[.,]\d+)?/g) ?? [])
            .map(number => number.slice(0, 12)) : [];
        // A percent figure is the guard's number; digits inside any
        // other text riding in the label must not displace it.
        const percent = typeof supplied === 'string'
          ? /(\d+(?:[.,]\d+)?)\s*%/.exec(supplied)?.[1] : undefined;
        const numbers = (percent
          ? [percent, ...allNumbers.filter(number => number !== percent)]
          : allNumbers).slice(0, 2);
        return [{ code: rawCode, label: template(numbers) }];
      }).slice(0, 8)
    : [];
  // A timestamp is validated by shape, not free-text scrubbing (the
  // chunk scrubber would redact an ISO time's digit groups).
  const checkedRaw = typeof raw.checkedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/.test(raw.checkedAt.trim())
    ? raw.checkedAt.trim() : undefined;
  const checkedMs = checkedRaw ? Date.parse(checkedRaw) : NaN;
  const checkedAt = Number.isFinite(checkedMs) && checkedRaw ? checkedRaw : null;
  // Missing/unreadable time, an old snapshot, or a clock far in the future
  // are all stale: none of them may vouch for the machine as current.
  const stale = !Number.isFinite(checkedMs) ||
    Math.abs(now - checkedMs) > RESOURCE_SNAPSHOT_FRESH_MS;
  const held = raw.held === true;
  return {
    enabled: raw.enabled !== false,
    held,
    // Rebuilt from the canonical reason labels, never the supplied text.
    reason: held
      ? `Pekerjaan baru ditahan agar mesin tetap responsif${reasons.length
          ? `: ${reasons.map(item => item.label).join('; ')}` : ''}. Pekerjaan yang sedang jalan tidak dihentikan.`
      : null,
    reasons,
    ram: part(raw.ram, ['totalBytes', 'availableBytes', 'usedPercent']) as ConnectorResources['ram'],
    swap: part(raw.swap, ['totalBytes', 'freeBytes', 'usedPercent']) as ConnectorResources['swap'],
    disk: part(raw.disk, ['totalBytes', 'freeBytes', 'usedPercent']) as ConnectorResources['disk'],
    openWindows: int(raw.openWindows),
    activeWindows: int(raw.activeWindows),
    maxActiveWindows: int(raw.maxActiveWindows) || 1,
    checkedAt,
    stale,
  };
}

/** One plain-language line for a machine, held or not. */
export function resourceSummary(resources: ConnectorResources | undefined): string | undefined {
  if (!resources) return undefined;
  const bits: string[] = [];
  if (resources.ram.usedPercent !== null) bits.push(`RAM ${resources.ram.usedPercent}%`);
  if (resources.swap.usedPercent !== null) bits.push(`swap ${resources.swap.usedPercent}%`);
  if (resources.disk.freeBytes !== null)
    bits.push(`disk kosong ${(resources.disk.freeBytes / 1e9).toFixed(1).replace('.', ',')} GB`);
  bits.push(`${resources.openWindows} jendela Chrome terbuka`);
  return (resources.held && resources.reason ? resources.reason + ' ' : '') +
    (resources.stale ? 'Data sumber daya sudah lama. ' : '') + bits.join(' · ');
}
