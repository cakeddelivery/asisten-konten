// Watching TikTok Studio / Google Flow for UI changes, every minute, so a
// platform redesign is noticed (and adapted to) before it can stall
// production — not only when a post/render happens to fail on it.
//
// A fingerprint is only structure: data-e2e names, roles and button/dialog
// labels. Never page text, captions, account names or balances.
export const UI_WATCH_EVERY_MS = 60_000;
export const UI_FINGERPRINT = `(() => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const shown = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const parts = new Set();
  for (const e of document.querySelectorAll('[data-e2e]')) if (shown(e)) parts.add('e2e:' + e.getAttribute('data-e2e'));
  for (const e of document.querySelectorAll('button,[role=button],[role=radio],[role=switch],[role=tab]')) {
    if (!shown(e)) continue;
    const label = norm(e.getAttribute('aria-label') || e.innerText);
    if (label) parts.add((e.getAttribute('role') || 'button') + ':' + label.toLowerCase());
  }
  for (const e of document.querySelectorAll('[role=dialog],[aria-modal=true]'))
    if (shown(e)) parts.add('dialog:' + norm(e.getAttribute('aria-label') || '').toLowerCase());
  return [...parts].sort().slice(0, 400);
})()`;
export function uiFingerprintHash(parts) {
  let hash = 5381;
  const text = (Array.isArray(parts) ? parts : []).join('\n');
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, '0');
}
// What changed between two fingerprints: labels that appeared/disappeared.
// A change only counts when it is more than noise (a dialog opening once).
export function uiChange(prev, next) {
  if (!Array.isArray(prev) || !Array.isArray(next) || !prev.length || !next.length) return null;
  const before = new Set(prev), after = new Set(next);
  const added = next.filter(part => !before.has(part));
  const removed = prev.filter(part => !after.has(part));
  // A new dialog is never noise: one announcement popup adds only the
  // dialog + its button, and must still be noticed/swept the same minute.
  const dialogAppeared = added.some(part => part.startsWith('dialog:'));
  if (added.length + removed.length < 3 && !dialogAppeared) return null;
  return { added: added.slice(0, 12), removed: removed.slice(0, 12) };
}
// Popup buttons Asiko may press by itself, in TikTok or Flow. Anything that
// could publish, delete, pay, subscribe, accept terms or turn a setting on
// is NEVER in this list: those keep their own verified step, or escalate.
const SAFE_POPUP = /^(got it|mengerti|not now|lain kali|skip|lewati|close|tutup|dismiss|ok|oke|no thanks|tidak, terima kasih|maybe later|nanti saja|remind me later|ingatkan nanti)$/i;
const NEVER_POPUP = /post|posting|schedule|jadwalkan|delete|hapus|discard|buang|pay|bayar|subscribe|berlangganan|allow|izinkan|turn on|aktifkan|confirm|konfirmasi|save|simpan|add|tambah|next|berikutnya|continue|lanjutkan|agree|setuju|accept|terima(?! kasih)/i;
export function safePopupLabel(label) {
  const text = String(label ?? '').replace(/\s+/g, ' ').trim();
  return SAFE_POPUP.test(text) && !NEVER_POPUP.test(text);
}
// Idle popup sweep: click at most one allow-listed dismiss button inside a
// visible dialog. Never Post/Schedule/Delete/Pay/Allow/Confirm/Save, never
// a backdrop, never Escape on an unknown dialog.
export const SAFE_POPUP_SWEEP = `(() => {
  const safe = /^(got it|mengerti|not now|lain kali|skip|lewati|close|tutup|dismiss|ok|oke|no thanks|tidak, terima kasih|maybe later|nanti saja|remind me later|ingatkan nanti)$/i;
  const never = /post|posting|schedule|jadwalkan|delete|hapus|discard|buang|pay|bayar|subscribe|berlangganan|allow|izinkan|turn on|aktifkan|confirm|konfirmasi|save|simpan|add|tambah|next|berikutnya|continue|lanjutkan|agree|setuju|accept|terima(?! kasih)/i;
  const shown = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  for (const dialog of document.querySelectorAll('[role=dialog],[aria-modal=true]')) {
    if (!shown(dialog)) continue;
    for (const e of dialog.querySelectorAll('button,[role=button]')) {
      const label = String(e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim();
      if (shown(e) && safe.test(label) && !never.test(label)) { e.click(); return label; }
    }
  }
  return null;
})()`;
