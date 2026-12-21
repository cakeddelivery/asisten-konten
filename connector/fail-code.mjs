// Maps a raw Flow/pilot failure to a KNOWN code that may leave this
// machine (audit 2026-12-21). Before this, a storyboard draw that failed
// with e.g. a usage-limit sentence, a policy refusal, a locator timeout
// or a max_credits quote collapsed into the generic storyboard_failed,
// which the server requeued every 2 minutes forever without consuming
// attempts — Mukena 20.00 looped 6 scenes with no diagnosis shown.
// Raw text itself never leaves the machine: only the mapped code does.

export const KNOWN_FLOW_FAIL_CODES = new Set([
  "render_failed", "render_interrupted", "render_not_configured",
  "no_profile", "flow_not_ready", "flow_unreachable", "flow_ui_changed",
  "flow_page_changed", "flow_usage_limit", "flow_policy_refused",
  "flow_render_timeout", "flow_render_failed", "flow_queue_failed",
  "flow_result_mismatch", "flow_file_missing", "flow_file_empty", "prompt_missing",
  "flow_host_unavailable", "insufficient_credits", "flow_quote_exceeded",
  "flow_balance_wait", "disk_free_low", "rate_limited", "busy",
  "pilot_not_configured", "profile_port_missing", "product_reference_unavailable",
  "chrome_not_found", "chrome_not_started", "chrome_unreachable", "cdp_unreachable",
  "storyboard_failed", "storyboard_finish_failed", "character_failed", "character_not_saved",
  "lease_lost", "not_ready_to_render", "resource_held",
]);

/**
 * The known code for a raw failure message, or `fallback` when nothing
 * recognisable is in it. Order matters: a usage-limit sentence that also
 * mentions credits is a usage limit, a quote refusal is not a policy
 * refusal, and a finish_* answer from the server is a finish failure,
 * not a drawing failure.
 */
export function mapFlowFailCode(value, fallback = "render_failed") {
  const text = typeof value === "string" ? value.trim() : "";
  const code = text.toLowerCase();
  if (!code) return fallback;
  if (KNOWN_FLOW_FAIL_CODES.has(code)) return code;
  const prefix = code.split(":")[0].trim();
  if (KNOWN_FLOW_FAIL_CODES.has(prefix)) return prefix;
  // Server finish answers wrapped by the worker: storyboard_<error> /
  // character_<error>. Lease loss keeps its own meaning; image/overlay/
  // not-saved are finish failures (bounded server-side, never infra).
  if (/^(storyboard|character)_lease_lost$/.test(code)) return "lease_lost";
  if (/^storyboard_(image|thumbnail_overlay_failed|not_saved|finish_failed)$/.test(code))
    return "storyboard_finish_failed";
  if (/^character_(image|not_saved)$/.test(code)) return "character_not_saved";
  if (/ruang disk hampir habis|no space left|disk (full|free low)/.test(code)) return "disk_free_low";
  if (/usage limit|reached your (daily )?limit|batas penggunaan|quota.*(exceeded|exhausted)|daily limit/.test(code))
    return "flow_usage_limit";
  if (/polic|safety filter|content filter|refused.*(prompt|content)|prompt.*refused|tidak dapat membuat.*(gambar|video) ini/.test(code))
    return "flow_policy_refused";
  // Flow quoted a price above the cap (for a 0-credit still: any price):
  // this account cannot draw it free, another account may.
  if (/max_credits|quote(d)?\s*(exceed|above|over|>|of)|exceeds?.*(quote|credit)|price.*above|credits?_required|not enough credits|insufficient credits|saldo.*(tidak cukup|kurang)/.test(code))
    return /insufficient|not enough|saldo/.test(code) ? "insufficient_credits" : "flow_quote_exceeded";
  if (/locator\.\w+: timeout|waiting for (getby|locator)|timed? ?out|timeout/.test(code))
    return "flow_render_timeout";
  if (/ui[_ ]changed|page[_ ]changed|button not found|element not found|no such element|tombol.*tidak ditemukan|layout changed/.test(code))
    return "flow_ui_changed";
  if (/host unavailable|service unavailable|bad gateway|\bhttp[_ ]?(502|503|504)\b|econnreset|socket hang up/.test(code))
    return "flow_host_unavailable";
  if (/rate.?limit|too many requests|\bhttp[_ ]?429\b/.test(code)) return "rate_limited";
  if (/queue.*(failed|rejected|full)|could not queue|gagal.*antrean/.test(code)) return "flow_queue_failed";
  if (/connectovercdp|cdp.*(unreachable|refused)|chrome.*(unreachable|not responding|tidak menjawab)/.test(code))
    return "chrome_unreachable";
  if (/product reference|reference (image )?(unavailable|missing)|foto produk.*tidak/.test(code))
    return "product_reference_unavailable";
  if (/file (missing|not found)|no (image|video) file|output.*missing/.test(code)) return "flow_file_missing";
  if (/file empty|empty file|0 bytes/.test(code)) return "flow_file_empty";
  if (/not (signed in|logged in)|needs? login|no project|project.*not (open|found)|flow_not_ready|belum login/.test(code))
    return "flow_not_ready";
  if (/unreachable|econnrefused|network.*(error|failed)|fetch failed/.test(code)) return "flow_unreachable";
  if (/render.*failed|generation failed|scene failed|gagal dibuat/.test(code)) return "flow_render_failed";
  return fallback;
}
