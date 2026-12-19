import { z } from 'zod';
import {
  activateSlot, addSlot, applyRetention, normalizeSlots, removeSlot, slotLimit,
  type AccountSlot, type AccountSlotPlatform, type PlanId, type SlotResult,
} from './account-slots';
import { normalizeConnectorResources, resourceSummary, sanitizeFreeText, type ConnectorResources } from './connector-resources';

// Combined, read-only status for account slots. Inputs are the slot metadata
// from the workspace, the connector's per-machine reports, and the TikTok
// accounts the server already knows. No cookie/session value is accepted or
// returned here: a slot only ever carries detected account identifiers.

export const slotStatuses = [
  'siap', 'perlu_login', 'kedaluwarsa', 'terputus', 'kredit_belum_terbaca',
  'saldo_habis', 'saldo_menipis', 'tidak_bisa_posting', 'tidak_ditampilkan',
  'sedang_istirahat', 'pekerjaan_ditahan', 'mesin_sibuk',
  'renderer_belum_diketahui', 'sedang_dikendalikan', 'data_mesin_basi',
] as const;
export type SlotStatus = (typeof slotStatuses)[number];

// Below one 8-second 720p clip (24 credits) a Flow balance cannot render
// even a single scene: that is "menipis", and zero is never "siap".
export const LOW_FLOW_CREDITS = 24;

export type ConnectorMachineReport = {
  machine: string;
  reportedAt: number;
  fresh: boolean;
  // Whether this machine's connector offers the live screen. Unknown counts
  // as no screen: a Layar link must only open a machine known to have one.
  screen?: unknown;
  profiles?: {
    id?: unknown; status?: unknown; account?: unknown; credits?: unknown;
    accounts?: { account?: unknown; credits?: unknown; creditsReadAt?: unknown; refreshAt?: unknown; gate?: unknown; problem?: unknown; scanState?: unknown; scanReason?: unknown; scannedAt?: unknown;
      resting?: unknown; restingUntil?: unknown }[];
    tiktok?: { accountId?: unknown; username?: unknown } | null;
  }[];
  // The connector's canonical browser-TikTok list: [{profileId, username}]
  // per Chrome window signed in to TikTok. This is what recordBrowserAccounts
  // stores and what makes the account read "Terhubung" elsewhere, so slot
  // status must look here too, not only at profiles[].tiktok.
  tiktok?: { profileId?: unknown; username?: unknown }[];
  worker?: { renderer?: unknown; busy?: unknown; posting?: unknown; running?: unknown; controlling?: unknown };
  resources?: unknown;
};

export type TikTokAccountStatus = {
  openId: string;
  username?: string;
  displayName?: string;
  status: 'connected' | 'expired' | 'unavailable';
  active?: boolean;
  canPublish?: boolean;
  browser?: boolean;
};

export type SlotStatusView = AccountSlot & {
  status: SlotStatus;
  liveCredits?: number | null;
  liveMachine?: string;
  liveProfileRef?: string;
  note?: string;
  overPlanLimit?: boolean;
};

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

type LiveFlow = {
  machine: string; profileRef: string; account: string; credits: number | null;
  creditsReadAt?: number; scanState?: string; scanReason?: string; scannedAt?: string;
  fresh: boolean; reportedAt: number; problem?: string; profileStatus?: string;
  activeInWindow: boolean; resting: boolean; restingUntil?: number;
  held: boolean; busy: boolean; renderer: boolean | undefined;
  controlling: boolean; resourceStale: boolean;
};

// Problem/status values are codes, never free text: anything else (a secret
// riding in the field) collapses to a generic code before it can be shown.
const PROBLEM_CODES = new Set(['AGE_RESTRICTED', 'account_age_restricted',
  'flow_not_ready', 'flow_usage_limit', 'usage_limit', 'resting',
  'reauth_required', 'account_not_in_window', 'account_mismatch',
  'account_not_detected', 'account_switch_failed', 'unavailable', 'READY',
  'DISCONNECTED', 'NEEDS_LOGIN', 'NO_PROJECT', 'OPENING_PROJECT',
  'NO_ACCOUNT_BUTTON', 'NO_CREDIT_LINK', 'OPEN', 'UNKNOWN']);
const codeText = (value: unknown) => {
  const raw = text(value);
  return raw && PROBLEM_CODES.has(raw) ? raw : raw ? 'problem' : undefined;
};

export function liveFlowAccounts(
  reports: readonly ConnectorMachineReport[], now = Date.now()): LiveFlow[] {
  return reports.flatMap(report => {
    const resources = normalizeConnectorResources(report.resources, now);
    const held = resources?.held === true;
    // A stale resource snapshot cannot vouch for the machine: held:false
    // from an old reading is not proof the machine can take work now.
    const resourceStale = resources !== undefined && resources.stale;
    const busy = report.worker?.busy === true || report.worker?.posting === true;
    const controlling = report.worker?.controlling === true;
    const renderer = typeof report.worker?.renderer === 'boolean' ? report.worker.renderer : undefined;
    return (report.profiles ?? []).flatMap(profile => {
      const profileRef = text(profile.id) ?? '';
      const list = profile.accounts?.length
        ? profile.accounts
        : text(profile.account) ? [{ account: profile.account, credits: profile.credits }] : [];
      return list.flatMap(item => {
        const account = text(item.account);
        if (!account) return [];
        const entry = item as { gate?: unknown; problem?: unknown; resting?: unknown; restingUntil?: unknown; creditsReadAt?: unknown; scanState?: unknown; scanReason?: unknown; scannedAt?: unknown };
        const creditsReadMs = typeof entry.creditsReadAt === 'string'
          ? Date.parse(entry.creditsReadAt) : NaN;
        return [{
          machine: report.machine, profileRef, account: account.toLowerCase(),
          credits: num(item.credits),
          creditsReadAt: Number.isFinite(creditsReadMs) ? creditsReadMs : undefined,
          fresh: report.fresh, reportedAt: report.reportedAt,
          problem: codeText(entry.gate) ?? codeText(entry.problem),
          scanState: typeof entry.scanState === 'string' && ['ready','needs_login','no_project','credits_unreadable','age_restricted','scan_failed','disconnected'].includes(entry.scanState) ? entry.scanState : undefined,
          scanReason: typeof entry.scanReason === 'string' && ['needs_login','no_project','credits_not_shown','project_open_failed','no_account_button','chrome_unreachable','age_restricted'].includes(entry.scanReason) ? entry.scanReason : undefined,
          scannedAt: typeof entry.scannedAt === 'string' ? entry.scannedAt : undefined,
          profileStatus: codeText(profile.status),
          activeInWindow: account === text(profile.account),
          resting: entry.resting === true,
          restingUntil: typeof entry.restingUntil === 'number' ? entry.restingUntil : undefined,
          held, busy, renderer, controlling, resourceStale,
        }];
      });
    });
  });
}

// Connector problem codes in plain words; an unknown code is never shown raw.
const problemNotes: Record<string, string> = {
  AGE_RESTRICTED: 'Akun Flow perlu verifikasi umur di Google.',
  account_age_restricted: 'Akun Flow perlu verifikasi umur di Google.',
  flow_not_ready: 'Flow belum siap di jendela connector: belum login atau belum ada proyek.',
  account_not_in_window: 'Akun ini tidak login di jendela Flow connector.',
  account_mismatch: 'Jendela Flow connector membuka akun lain.',
  account_not_detected: 'Akun tidak terdeteksi di jendela Flow connector.',
  usage_limit: 'Akun Flow mencapai batas pemakaian Google.',
  flow_usage_limit: 'Akun Flow mencapai batas pemakaian Google.',
  resting: 'Akun Flow sedang diistirahatkan connector.',
  reauth_required: 'Akun Flow perlu login ulang.',
};
export function flowProblemNote(problem: string): string {
  return problemNotes[problem] ??
    'Akun Flow bermasalah di connector. Buka Layar connector untuk memeriksa.';
}

// A balance report older than this (or stamped in the future) is memory,
// not live: it must not read as siap however healthy it looks.
export const SLOT_BALANCE_FRESH_MS = 5 * 60_000;
const profileRefKey = (value: string) => value.trim().toLowerCase().replace(/^(session|sesi)-/, '');

function flowStatus(slot: AccountSlot, live: LiveFlow[], anyFresh: boolean, now: number): SlotStatusView {
  if (!slot.accountRef) return { ...slot, status: 'perlu_login', note: 'Slot belum terhubung ke akun Flow.' };
  const accountRef = slot.accountRef.toLowerCase();
  // The same account may be reported by several machines/windows: the
  // slot's own bound window wins first, then its machine, then a fresh
  // report, then the window where the account is signed in, then newest.
  // A bound profileRef that is not detected is not served by another window.
  const candidates = live
    .filter(item => item.account === accountRef && (!slot.machine || item.machine === slot.machine) &&
      (!slot.profileRef || profileRefKey(item.profileRef) === profileRefKey(slot.profileRef)))
    .sort((a, b) =>
      Number(!!slot.profileRef && profileRefKey(b.profileRef) === profileRefKey(slot.profileRef)) -
        Number(!!slot.profileRef && profileRefKey(a.profileRef) === profileRefKey(slot.profileRef)) ||
      Number(b.fresh) - Number(a.fresh) ||
      Number(b.activeInWindow) - Number(a.activeInWindow) ||
      b.reportedAt - a.reportedAt);
  const match = candidates[0];
  if (match && !match.fresh) return { ...slot, status: 'terputus', liveMachine: match.machine, liveProfileRef: match.profileRef, note: 'Connector mesin ini berhenti melapor.' };
  if (!match) {
    if (!anyFresh) return { ...slot, status: 'terputus', note: 'Tidak ada connector yang melapor.' };
    const elsewhere = live.find(item => item.account === accountRef && item.fresh);
    return { ...slot, status: slot.lastErrorCode === 'reauth_required' || slot.creditsReadAt ? 'kedaluwarsa' : 'perlu_login',
      note: elsewhere && slot.machine
        ? `Akun terdeteksi di mesin ${elsewhere.machine}, bukan mesin slot ini (${slot.machine}).`
        : elsewhere && slot.profileRef
          ? `Akun terdeteksi di jendela ${elsewhere.profileRef}, bukan jendela slot ini (${slot.profileRef}).`
          : 'Akun tidak terdeteksi di jendela Flow connector.' };
  }
  const liveFields = { liveMachine: match.machine, liveProfileRef: match.profileRef };
  if (match.profileStatus && match.profileStatus !== 'READY') {
    return { ...slot, status: match.profileStatus === 'DISCONNECTED' ? 'terputus' : 'kedaluwarsa',
      ...liveFields, liveCredits: null,
      note: match.profileStatus === 'DISCONNECTED'
        ? 'Jendela Flow connector terputus. Buka Layar connector untuk menghubungkan ulang.'
        : match.profileStatus === 'NEEDS_LOGIN'
          ? 'Akun Flow belum login di jendela connector. Login lewat Layar connector, lalu Pindai ulang.'
          : match.profileStatus === 'NO_ACCOUNT_BUTTON'
            ? 'Pindai akun Flow gagal: tombol akun tidak ditemukan. Buka Flow di Layar connector, lalu Pindai ulang.'
            : match.profileStatus === 'NO_CREDIT_LINK'
              ? 'Kredit Flow belum terbaca: Flow tidak menampilkan saldo. Tekan Pindai ulang di mesin ini.'
              : 'Jendela Flow connector belum siap. Buka Layar connector untuk memeriksa.' };
  }
  if (match.problem) return { ...slot, status: 'kedaluwarsa', ...liveFields, liveCredits: null, note: flowProblemNote(match.problem) };
  if (match.resting || (match.restingUntil !== undefined && match.restingUntil > now)) {
    return { ...slot, status: 'sedang_istirahat', ...liveFields, liveCredits: null,
      note: 'Akun Flow sedang diistirahatkan connector; pekerjaan menunggu sampai istirahat selesai.' };
  }
  if (Math.abs(now - match.reportedAt) > SLOT_BALANCE_FRESH_MS) {
    return { ...slot, status: 'kredit_belum_terbaca', ...liveFields, liveCredits: null,
      note: 'Data saldo dari connector sudah lama, bukan saldo sekarang. Menunggu laporan terbaru.' };
  }
  if (match.credits === null || (match.scanState && match.scanState !== 'ready')) {
    const notes: Record<string, string> = {
      no_project: 'Belum ada proyek Flow di akun ini, jadi kredit belum terbaca. Buka/buat proyek di Layar connector, lalu Pindai ulang.',
      credits_not_shown: 'Kredit Flow belum terbaca: Flow tidak menampilkan saldo. Tekan Pindai ulang di mesin ini.',
      project_open_failed: 'Proyek Flow tidak bisa dibuka untuk membaca kredit. Periksa di Layar connector, lalu Pindai ulang.',
      needs_login: 'Akun Flow belum login di jendela connector.',
    };
    return { ...slot, status: 'kredit_belum_terbaca', liveCredits: null, ...liveFields,
      credits: match.credits === null ? slot.credits : Math.max(0, match.credits),
      creditsReadAt: match.creditsReadAt !== undefined ? new Date(match.creditsReadAt).toISOString() : slot.creditsReadAt,
      note: notes[match.scanReason ?? ''] ?? 'Saldo Flow belum terbaca dari connector. Tekan Pindai ulang di mesin ini.' };
  }
  // The balance's age is when it was READ, not when the report carrying
  // the remembered figure arrived: a balance read long ago (or never
  // stamped by an older connector) is memory, not a live balance, and
  // never reads as siap however often it is re-reported.
  if (match.creditsReadAt === undefined ||
      Math.abs(now - match.creditsReadAt) > SLOT_BALANCE_FRESH_MS) {
    return { ...slot, status: 'kredit_belum_terbaca', ...liveFields, liveCredits: null,
      credits: Math.max(0, match.credits),
      creditsReadAt: match.creditsReadAt !== undefined
        ? new Date(match.creditsReadAt).toISOString() : slot.creditsReadAt,
      note: match.creditsReadAt === undefined
        ? 'Saldo Flow belum terbaca langsung dari connector (connector lama belum melaporkan waktu baca saldo).'
        : 'Saldo Flow terakhir terbaca sudah lama, bukan saldo sekarang. Menunggu connector membaca ulang.' };
  }
  if (!match.profileStatus && !match.activeInWindow) {
    return { ...slot, status: 'kedaluwarsa', ...liveFields, liveCredits: null,
      note: 'Jendela Flow connector belum melaporkan status siap dan akun ini tidak aktif di jendelanya, jadi kesiapannya belum terbukti. Buka Layar connector untuk memeriksa.' };
  }
  const credits = Math.max(0, match.credits);
  const read = {
    ...slot, credits, liveCredits: credits,
    creditsReadAt: new Date(match.creditsReadAt).toISOString(), ...liveFields,
  };
  if (credits === 0) {
    return { ...read, status: 'saldo_habis', note: 'Saldo Flow habis. Render menunggu saldo terisi lagi.' };
  }
  if (credits < LOW_FLOW_CREDITS) {
    return { ...read, status: 'saldo_menipis',
      note: `Saldo di bawah ${LOW_FLOW_CREDITS} kredit (satu klip 8 detik).` };
  }
  if (match.renderer === false) {
    return { ...read, status: 'terputus',
      note: 'Renderer connector di mesin ini tidak jalan.' };
  }
  if (match.renderer === undefined) {
    // Unknown renderer (older connector without a worker report) is not
    // proof of readiness: siap requires a renderer known to be there.
    return { ...read, status: 'renderer_belum_diketahui',
      note: 'Connector di mesin ini belum melaporkan renderer-nya, jadi kesiapan render belum terbukti. Perbarui connector.' };
  }
  if (match.controlling) {
    return { ...read, status: 'sedang_dikendalikan',
      note: 'Jendela Chrome mesin ini sedang dipakai lewat Layar connector; pekerjaan baru ditahan sampai selesai.' };
  }
  if (match.resourceStale) {
    return { ...read, status: 'data_mesin_basi',
      note: 'Data sumber daya mesin sudah lama, jadi kesiapan mesin belum terbukti. Menunggu laporan terbaru.' };
  }
  if (match.held) {
    return { ...read, status: 'pekerjaan_ditahan',
      note: 'Mesin connector menahan pekerjaan baru agar tetap responsif; pekerjaan menunggu.' };
  }
  if (match.busy) {
    return { ...read, status: 'mesin_sibuk',
      note: 'Mesin connector sedang mengerjakan pekerjaan lain; pekerjaan berikutnya menunggu giliran.' };
  }
  return { ...read, status: 'siap' };
}

/**
 * Every connector window (machine + profile) a report names as signed in
 * to this TikTok username, from BOTH places a report can name it: the
 * top-level tiktok list (the canonical browser-account list the server
 * stores, which is what reads "Terhubung" elsewhere) and a Flow profile's
 * embedded tiktok field. The same window named in both is ONE holder;
 * two windows are ambiguous. Slot status and resolveBind count holders
 * through this one helper so they cannot disagree: status used to look
 * only at profiles[].tiktok, so an account reported only in the top-level
 * list read "belum terdeteksi / perlu dihubungkan ulang" in its slot
 * while every other surface said Terhubung (audit 2026-12-19, Diana).
 */
export function tiktokHolderWindows(
  reports: readonly ConnectorMachineReport[], username: string,
): { report: ConnectorMachineReport; profileRef?: string }[] {
  const wanted = username.replace(/^@/, '').toLowerCase();
  if (!wanted) return [];
  const seen = new Set<string>();
  const holders: { report: ConnectorMachineReport; profileRef?: string }[] = [];
  const add = (report: ConnectorMachineReport, profileRef: unknown) => {
    const ref = typeof profileRef === 'string' && profileRef ? profileRef : undefined;
    const key = `${report.machine}\u0000${ref ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    holders.push({ report, profileRef: ref });
  };
  for (const report of reports) {
    for (const entry of report.tiktok ?? []) {
      if (typeof entry?.username === 'string' &&
        entry.username.replace(/^@/, '').toLowerCase() === wanted) {
        add(report, entry.profileId);
      }
    }
    for (const profile of report.profiles ?? []) {
      if (typeof profile.tiktok?.username === 'string' &&
        profile.tiktok.username.replace(/^@/, '').toLowerCase() === wanted) {
        add(report, profile.id);
      }
    }
  }
  return holders;
}

function tiktokStatus(slot: AccountSlot, accounts: readonly TikTokAccountStatus[], anyFresh: boolean,
  reports: readonly ConnectorMachineReport[] = [], now = Date.now()): SlotStatusView {
  if (!slot.accountRef) return { ...slot, status: 'perlu_login', note: 'Slot belum terhubung ke akun TikTok.' };
  // The same TikTok account can be known under two ids: an OAuth open_id
  // and browser:<username> (signed in to a connector Chrome window).
  // Binding/profile code already treats equal usernames as the same
  // account (lib/profiles sameTikTokAccount); slot status matched only
  // the exact id, so a slot bound to the expired/absent id read "perlu
  // dihubungkan ulang" while the same @username read Terhubung via the
  // other id. Status now follows the same identity. This never rebinds
  // or rewrites slot.accountRef and never links a different username:
  // only an exact username match (from the server-detected handle, the
  // browser: id itself, or the exact-id account's own username) counts.
  const exact = accounts.find(item => item.openId === slot.accountRef);
  const slotUsername = (slot.handle?.replace(/^@/, '') ??
    (slot.accountRef.startsWith('browser:')
      ? slot.accountRef.slice('browser:'.length)
      : exact?.username ?? '')).toLowerCase();
  const sameUsername = slotUsername
    ? accounts.filter(item => item.username?.replace(/^@/, '').toLowerCase() === slotUsername)
    : [];
  const usable = (item: TikTokAccountStatus | undefined) =>
    item?.status === 'connected' && item.canPublish === true;
  const match = usable(exact) ? exact
    : sameUsername.find(usable) ?? exact ?? sameUsername[0];
  if (!match) return { ...slot, status: anyFresh ? 'kedaluwarsa' : 'terputus', note: 'Akun TikTok tidak terdeteksi.' };
  const handle = slot.handle ?? (match.username ? `@${match.username.replace(/^@/, '')}` : undefined);
  // The machine whose Chrome window holds this TikTok account, when exactly
  // one fresh report names it: that is what gives the slot a Layar link
  // (manual logout) instead of none. Ambiguous or stale stays unknown.
  const username = (match.username ?? handle?.replace(/^@/, '') ??
    (slot.accountRef.startsWith('browser:') ? slot.accountRef.slice('browser:'.length) : ''))
    .toLowerCase();
  const allHolders = tiktokHolderWindows(reports, username);
  const holderReports = [...new Set(allHolders.map(holder => holder.report))];
  // Holders are counted per WINDOW (profile), exactly as resolveBind
  // counts them: two windows on one machine holding the same username
  // are ambiguous, so status must not read siap where bind refuses.
  const holderWindows = allHolders.filter(holder => holder.report.fresh &&
    Math.abs(now - holder.report.reportedAt) <= SLOT_BALANCE_FRESH_MS);
  const holders = [...new Set(holderWindows.map(holder => holder.report))];
  const live = holderWindows.length === 1
    ? { liveMachine: holderWindows[0].report.machine,
        liveProfileRef: holderWindows[0].profileRef }
    : {};
  if (match.status !== 'connected') {
    return { ...slot, handle, ...live, status: 'kedaluwarsa', note: 'Sesi TikTok perlu dihubungkan ulang.' };
  }
  // Connected is not allowed to publish, and unknown permission is not
  // permission: only an explicit canPublish:true reads as ready.
  if (match.canPublish !== true) {
    return { ...slot, handle, ...live, status: 'tidak_bisa_posting',
      note: match.canPublish === false
        ? 'Akun TikTok terhubung tetapi belum punya izin posting. Hubungkan ulang akun ini.'
        : 'Izin posting akun TikTok belum terbaca. Hubungkan ulang akun ini agar izinnya jelas.' };
  }
  // A browser-window account is only as ready as its window: "connected"
  // can be a day-old sighting and canPublish is assumed for window
  // accounts, so siap requires exactly one fresh connector report naming
  // this username in its window, on a machine that is not held, busy,
  // controlling, or reporting stale resources. An API account's explicit
  // publish scope above is its proof and needs no window.
  // Judged by the account that actually proved usable above: when the
  // same username is connected via OAuth, no connector window is needed
  // even if the slot was bound under its browser: id, and vice versa.
  const browser = match.browser === true || match.openId.startsWith('browser:');
  if (browser) {
    if (holders.length === 0) {
      // The account itself is connected (that is what "Terhubung" elsewhere
      // reports, from a sighting up to a day old); only the fresh-window
      // proof is missing. Calling that "perlu dihubungkan ulang"
      // (kedaluwarsa) contradicted the connected status and sent the
      // owner to re-login a session that is not expired.
      return { ...slot, handle, status: 'terputus',
        note: holderReports.length
          ? 'Akun TikTok terhubung, tetapi jendela connector-nya berhenti melapor segar, jadi kesiapan postingnya belum terbukti. Nyalakan connector mesinnya.'
          : 'Akun TikTok terhubung, tetapi belum terdeteksi di jendela connector yang melapor segar, jadi kesiapan postingnya belum terbukti. Periksa connector mesinnya.' };
    }
    if (holderWindows.length > 1) {
      return { ...slot, handle, status: 'kedaluwarsa',
        note: 'Akun TikTok ini terdeteksi di lebih dari satu jendela connector yang melapor segar, jadi jendela postingnya belum jelas. Logout akun ini dari jendela yang tidak dipakai.' };
    }
    const holder = holderWindows[0].report;
    const resources = normalizeConnectorResources(holder.resources, now);
    if (resources?.stale) {
      return { ...slot, handle, ...live, status: 'data_mesin_basi',
        note: 'Data sumber daya mesin jendela TikTok ini sudah lama, jadi kesiapan mesin belum terbukti. Menunggu laporan terbaru.' };
    }
    if (holder.worker?.controlling === true) {
      return { ...slot, handle, ...live, status: 'sedang_dikendalikan',
        note: 'Jendela Chrome mesin ini sedang dipakai lewat Layar connector; posting baru ditahan sampai selesai.' };
    }
    if (resources?.held) {
      return { ...slot, handle, ...live, status: 'pekerjaan_ditahan',
        note: 'Mesin connector menahan pekerjaan baru agar tetap responsif; posting menunggu.' };
    }
    if (holder.worker?.busy === true || holder.worker?.posting === true) {
      return { ...slot, handle, ...live, status: 'mesin_sibuk',
        note: 'Mesin connector sedang mengerjakan pekerjaan lain; posting berikutnya menunggu giliran.' };
    }
  }
  // Siap must read consistently everywhere: a browser account names its
  // fresh holder machine above; an OAuth account needs no connector
  // machine, and its note says so instead of leaving the UI to guess
  // "mesin belum diketahui / hubungkan lagi" (audit UI 2026-12-19, ASIKO).
  return { ...slot, handle, ...live, status: 'siap',
    note: browser
      ? 'Akun TikTok terhubung dan jendela connector-nya melapor segar; siap posting.'
      : 'Akun TikTok terhubung dengan izin posting terverifikasi; mesin connector tidak diperlukan untuk akun ini.' };
}

export function combinedSlotStatus(input: {
  slots: readonly AccountSlot[];
  planId: PlanId | undefined;
  reports?: readonly ConnectorMachineReport[];
  tiktokAccounts?: readonly TikTokAccountStatus[];
  now?: number;
  // False when the viewer may not see production connector data (an ordinary
  // account in mode "on"): bound slots then say their status is not shown
  // instead of falsely reading as disconnected, and no live account or
  // machine data leaves through this view.
  productionVisible?: boolean;
}) {
  const productionVisible = input.productionVisible !== false;
  const reports = productionVisible ? input.reports ?? [] : [];
  const live = liveFlowAccounts(reports, input.now ?? Date.now());
  const anyFresh = reports.some(report => report.fresh);
  const normalized = normalizeSlots(input.slots);
  const overLimit = (platform: AccountSlotPlatform) =>
    normalized.filter(slot => slot.platform === platform).length > slotLimit(input.planId, platform);
  const slots = normalized.map(rawSlot => {
    // A user-typed label/handle is free text too: never echo a secret in it.
    const slot = { ...rawSlot,
      label: sanitizeFreeText(rawSlot.label, 80) ?? 'Slot akun',
      handle: rawSlot.handle ? sanitizeFreeText(rawSlot.handle, 80) ?? undefined : undefined };
    return ({
    ...(productionVisible
      ? slot.platform === 'flow'
        ? flowStatus(slot, live, anyFresh, input.now ?? Date.now())
        : tiktokStatus(slot, input.tiktokAccounts ?? [], anyFresh, reports, input.now ?? Date.now())
      : slot.accountRef
        ? { ...slot, status: 'tidak_ditampilkan' as const,
            note: 'Status connector hanya ditampilkan untuk admin produksi. Slot ini tetap tersimpan.' }
        : { ...slot, status: 'perlu_login' as const,
            note: 'Slot belum terhubung ke akun. Pengikatan akun dilakukan admin produksi.' }),
    overPlanLimit: overLimit(slot.platform),
    });
  });
  const limit = (platform: AccountSlotPlatform) => {
    const value = slotLimit(input.planId, platform);
    return Number.isFinite(value) ? value : null;
  };
  return {
    slots,
    machines: reports.map(report => {
      const resources: ConnectorResources | undefined = normalizeConnectorResources(report.resources);
      return {
        machine: report.machine, reportedAt: report.reportedAt, fresh: report.fresh,
        screen: report.screen === true,
        profiles: report.profiles?.length ?? 0,
        renderer: report.worker?.renderer === true,
        busy: report.worker?.busy === true || report.worker?.posting === true,
        // A held machine stays visible with its reason; a healthy machine
        // next to it never covers it up. Old reports have no resources.
        held: resources?.held === true,
        resourceReason: resources?.reason ?? null,
        resourceSummary: resourceSummary(resources) ?? null,
        resources: resources ?? null,
      };
    }),
    liveTikTokAccounts: productionVisible
      ? (input.tiktokAccounts ?? []).map(item => ({ openId: item.openId, username: item.username, status: item.status, canPublish: item.canPublish, browser: item.browser === true }))
      : [],
    liveFlowAccounts: live.map(item => ({ machine: item.machine, profileRef: item.profileRef, account: item.account, credits: item.credits, creditsReadAt: item.creditsReadAt, scanState: item.scanState, scanReason: item.scanReason, scannedAt: item.scannedAt, fresh: item.fresh, activeInWindow: item.activeInWindow, problem: item.problem, profileStatus: item.profileStatus, reportedAt: item.reportedAt, resting: item.resting || (item.restingUntil !== undefined && item.restingUntil > (input.now ?? Date.now())), held: item.held, busy: item.busy })),
    limits: {
      flow: { used: slots.filter(slot => slot.platform === 'flow').length, limit: limit('flow') },
      tiktok: { used: slots.filter(slot => slot.platform === 'tiktok').length, limit: limit('tiktok') },
    },
  };
}

// ---- Request bodies. Strict objects: cookie/session/token fields are refused. ----

const label = z.string().trim().min(1).max(80);
const profileId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const shortText = z.string().trim().min(1).max(80);

export const createSlotBody = z.strictObject({
  platform: z.enum(['flow', 'tiktok']),
  label,
  businessProfileId: profileId,
});

export const patchSlotBody = z.strictObject({
  id: z.string().min(1).max(160),
  label: label.optional(),
  active: z.boolean().optional(),
  allowFallback: z.boolean().optional(),
  // Explicit decision to return this TikTok profile to its legacy
  // draft/global posting target (only with active:false). Without it,
  // deactivating/revoking parks posting instead of re-aiming it.
  restoreLegacyTarget: z.boolean().optional(),
  // Downgrade retention choice: which slots of the platform stay usable.
  retainSlotIds: z.array(z.string().min(1).max(160)).max(500).optional(),
  // Bind an empty slot to an account the server itself detected. The route
  // verifies this exact tuple against fresh connector/TikTok reports before
  // storing it; no cookie/session value is ever accepted.
  bind: z.strictObject({
    accountRef: z.string().trim().min(1).max(254),
    machine: shortText.optional(),
    profileRef: shortText.optional(),
    handle: shortText.optional(),
  }).optional(),
}).refine(body => body.label !== undefined || body.active !== undefined ||
  body.allowFallback !== undefined || body.bind !== undefined || body.retainSlotIds !== undefined,
  { message: 'Tidak ada perubahan.' })
  // Restoring the legacy target is only meaningful as part of
  // deactivating; alone it would succeed while changing nothing.
  .refine(body => body.restoreLegacyTarget === undefined ||
    body.active === false,
  { message: 'Pilih kembali akun lama hanya bersamaan dengan menonaktifkan slot.' });

export function createEmptySlot(
  slots: readonly AccountSlot[],
  input: z.infer<typeof createSlotBody>,
  planId: PlanId | undefined,
  id: string,
  now = new Date().toISOString(),
): SlotResult {
  const current = normalizeSlots(slots);
  // An empty slot never auto-activates without a bound account: activating
  // it would park the queue (Flow) or unlink the profile's TikTok target
  // before any account exists. It becomes active only by explicit
  // activation, or by binding when no slot of the group is active yet.
  return addSlot(current, {
    id, platform: input.platform, label: input.label, businessProfileId: input.businessProfileId,
    active: false, allowFallback: false, createdAt: now, updatedAt: now,
  }, planId);
}

export function patchSlot(
  slots: readonly AccountSlot[],
  input: z.infer<typeof patchSlotBody>,
  now = new Date().toISOString(),
  planId?: PlanId,
): SlotResult | { ok: false; code: 'fallback_flow_only' } {
  let current = normalizeSlots(slots);
  const target = current.find(slot => slot.id === input.id);
  if (!target) return { ok: false, code: 'slot_not_found' };
  if (input.allowFallback !== undefined && target.platform !== 'flow') return { ok: false, code: 'fallback_flow_only' };
  current = current.map(slot => slot.id === input.id ? {
    ...slot,
    label: input.label ?? slot.label,
    allowFallback: slot.platform === 'flow' ? input.allowFallback ?? slot.allowFallback : false,
    active: input.active === false ? false : slot.active,
    updatedAt: now,
  } : slot);
  if (input.active === true) return activateSlot(current, input.id, now, planId, input.retainSlotIds);
  if (input.retainSlotIds !== undefined) {
    // An explicit retention choice without activation is honoured as-is
    // (validated and stamped), never silently dropped.
    if (!planId || !input.retainSlotIds.includes(input.id)) {
      return { ok: false, code: 'slot_limit_downgrade' };
    }
    const applied = applyRetention(current, target.platform, input.retainSlotIds, planId);
    if (!applied.ok) return applied;
    current = applied.slots;
  }
  return { ok: true, slots: normalizeSlots(current) };
}

export type VerifiedBind = { accountRef: string; machine?: string; profileRef?: string; handle?: string };
export type BindResolution =
  | { ok: true; bind: VerifiedBind }
  | { ok: false; code: 'bind_not_detected' | 'bind_platform_mismatch' | 'bind_ambiguous' | 'bind_not_ready' };

/**
 * Verifies a requested bind against fresh server-side detection for the
 * slot's own platform only. A Flow slot can never bind a TikTok account or
 * vice versa; an account detected on several machines/profiles is ambiguous
 * until the request names the exact machine+profileRef (never first-match);
 * stale reports, dead/unknown connector profiles, and accounts with a
 * gate/problem are refused. Client-supplied handle/machine/profileRef are
 * only selectors: stored values always come from the server report, and no
 * cookie/session value is accepted anywhere in this flow.
 */
export function resolveBind(
  platform: AccountSlotPlatform,
  bind: { accountRef: string; machine?: string; profileRef?: string; handle?: string },
  reports: readonly ConnectorMachineReport[],
  tiktokAccounts: readonly TikTokAccountStatus[],
  now = Date.now(),
): BindResolution {
  const live = liveFlowAccounts(reports, now);
  const flowMatches = live.filter(item => item.account === bind.accountRef.toLowerCase());
  const tiktokMatch = tiktokAccounts.find(item => item.openId === bind.accountRef);
  if (platform === 'flow') {
    if (flowMatches.length === 0) {
      return { ok: false, code: tiktokMatch ? 'bind_platform_mismatch' : 'bind_not_detected' };
    }
    const selected = flowMatches.filter(item =>
      (!bind.machine || item.machine === bind.machine) &&
      (!bind.profileRef || item.profileRef === bind.profileRef));
    if (selected.length === 0) return { ok: false, code: 'bind_not_detected' };
    const tuples = [...new Map(selected.map(item =>
      [`${item.machine}\u0000${item.profileRef}`, item])).values()];
    if (tuples.length > 1) return { ok: false, code: 'bind_ambiguous' };
    const match = tuples[0];
    if (!match.fresh || !match.machine || !match.profileRef) {
      return { ok: false, code: 'bind_not_ready' };
    }
    if (match.problem || (match.profileStatus && match.profileStatus !== 'READY') ||
      (!match.profileStatus && !match.activeInWindow) ||
      match.resting || (match.restingUntil !== undefined && match.restingUntil > now) ||
      match.held || match.busy || match.controlling || match.resourceStale ||
      match.renderer !== true ||
      Math.abs(now - match.reportedAt) > SLOT_BALANCE_FRESH_MS ||
      // The balance must have been read live, recently: a remembered
      // figure re-reported fresh, an unread balance, and a balance below
      // one clip all refuse, so the slot never starts life promising
      // work it cannot do. Bind again once the connector reads it live.
      match.credits === null || match.credits < LOW_FLOW_CREDITS ||
      match.creditsReadAt === undefined ||
      Math.abs(now - match.creditsReadAt) > SLOT_BALANCE_FRESH_MS) {
      return { ok: false, code: 'bind_not_ready' };
    }
    return { ok: true, bind: { accountRef: match.account, machine: match.machine, profileRef: match.profileRef } };
  }
  // TikTok slot: machine/profileRef selectors belong to Flow detection.
  if (bind.machine || bind.profileRef) return { ok: false, code: 'bind_platform_mismatch' };
  if (!tiktokMatch) {
    return { ok: false, code: flowMatches.length > 0 ? 'bind_platform_mismatch' : 'bind_not_detected' };
  }
  if (tiktokMatch.status !== 'connected' || tiktokMatch.canPublish !== true) {
    return { ok: false, code: 'bind_not_ready' };
  }
  // The window holding this TikTok account, when exactly one fresh report
  // names it, rides along so the slot keeps a Layar link for manual
  // logout. Selectors from the client are still refused above; these
  // values come only from the server's own reports.
  const username = (tiktokMatch.username ??
    (tiktokMatch.openId.startsWith('browser:')
      ? tiktokMatch.openId.slice('browser:'.length) : '')).toLowerCase();
  // Same holder detection as slot status (top-level tiktok list plus
  // profiles[].tiktok, deduped per window): bind must not refuse an
  // account status calls siap, or vice versa.
  const holders = tiktokHolderWindows(reports, username)
    .filter(holder => holder.report.fresh &&
      Math.abs(now - holder.report.reportedAt) <= SLOT_BALANCE_FRESH_MS)
    .map(holder => ({ machine: holder.report.machine,
      profileRef: holder.profileRef, report: holder.report }));
  // A browser-window account binds only from exactly one fresh holder
  // window that could post now (not held/busy/controlling/stale): a
  // day-old "connected" sighting is not a bindable account. An API
  // account's explicit publish scope is its proof, no window needed.
  const browser = tiktokMatch.browser === true ||
    tiktokMatch.openId.startsWith('browser:');
  if (browser) {
    if (holders.length !== 1) return { ok: false, code: 'bind_not_ready' };
    const report = holders[0].report;
    const resources = normalizeConnectorResources(report.resources, now);
    if (resources?.held || resources?.stale ||
        report.worker?.busy === true || report.worker?.posting === true ||
        report.worker?.controlling === true) {
      return { ok: false, code: 'bind_not_ready' };
    }
  }
  const holder = holders.length === 1 ? holders[0] : undefined;
  return {
    ok: true,
    bind: {
      accountRef: tiktokMatch.openId,
      handle: tiktokMatch.username ? `@${tiktokMatch.username.replace(/^@/, '')}` : undefined,
      ...(holder ? { machine: holder.machine, profileRef: holder.profileRef } : {}),
    },
  };
}

/**
 * Binds an empty slot to a detected account. The caller (API route) must
 * already have verified the account/machine/profile tuple against fresh
 * server-side reports (resolveBind); this function enforces slot invariants:
 * no silent re-bind of an occupied slot, and no duplicate account on the
 * platform in any business profile.
 */
export function bindSlot(
  slots: readonly AccountSlot[],
  id: string,
  bind: VerifiedBind,
  now = new Date().toISOString(),
): SlotResult | { ok: false; code: 'slot_already_bound' } {
  const current = normalizeSlots(slots);
  const target = current.find(slot => slot.id === id);
  if (!target) return { ok: false, code: 'slot_not_found' };
  if (target.accountRef) return { ok: false, code: 'slot_already_bound' };
  if (current.some(slot => slot.id !== id && slot.platform === target.platform &&
    slot.accountRef?.toLowerCase() === bind.accountRef.toLowerCase())) {
    return { ok: false, code: 'duplicate_account' };
  }
  return {
    ok: true,
    slots: current.map(slot => slot.id === id ? {
      ...slot,
      accountRef: target.platform === 'flow' ? bind.accountRef.toLowerCase() : bind.accountRef,
      // Only server-verified tuple values are stored; anything the empty
      // slot carried before (machine/profile/handle/credits) is cleared.
      machine: bind.machine,
      profileRef: bind.profileRef,
      handle: bind.handle,
      credits: undefined,
      creditsReadAt: undefined,
      lastErrorCode: undefined,
      updatedAt: now,
    } : slot),
  };
}

export { removeSlot };
