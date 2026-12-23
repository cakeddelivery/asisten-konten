// The ONE Flow-credit predicate for every surface (Beranda pills and
// production-health blockers, CCTV Office, Settings > Google Flow).
// Before this module each panel counted differently: CCTV counted every
// window row (duplicates included) with any remembered balance as "punya
// kredit", Settings summed stale-machine balances and login-placeholder
// windows as detected accounts, and the server counted a legacy profile
// balance with no read time as known credit while the Beranda pill ignored
// that same account entirely (audit 2026-12-19).
//
// Rules, identical everywhere:
// - only profiles on a machine not known stale (fresh !== false);
// - one entry per Google account (case-insensitive), however many
//   windows/machines report it; the winning report is a freshly read
//   balance first, then an unblocked one, then the newest read, then the
//   window where the account is active;
// - a balance is known only when read live within FLOW_BALANCE_FRESH_MS
//   with a ready (or unreported) scan; anything else is "belum terbaca",
//   never summed and never "punya kredit";
// - "siap render" additionally requires credit > 0 and no problem /
//   age gate / resting state. "Punya kredit" alone is not readiness.

export const FLOW_BALANCE_FRESH_MS = 20 * 60_000;

export type FlowCreditAccountLike = {
  account?: string | null;
  credits?: number | null;
  creditsReadAt?: string | null;
  scanState?: string | null;
  problem?: string | null;
  gate?: string | null;
  resting?: boolean | null;
  restingUntil?: number | null;
};

export type FlowCreditProfileLike = {
  fresh?: boolean;
  status?: string | null;
  account?: string | null;
  credits?: number | null;
  creditsReadAt?: string | null;
  scanState?: string | null;
  accounts?: readonly FlowCreditAccountLike[] | null;
};

export type FlowCreditEntry = {
  account: string;
  /** Freshly read balance, or null when not read fresh ("belum terbaca"). */
  credits: number | null;
  freshBalance: boolean;
  blocked: boolean;
  /** Why blocked, when known: window dead, problem/gate code, resting. */
  blockedReason?: string;
  windowDead?: boolean;
  scanState?: string | null;
  /** Fresh balance > 0 and not blocked: this account can take a render. */
  ready: boolean;
};

export type FlowCreditSummary = {
  accounts: FlowCreditEntry[];
  total: number;
  /** Fresh balance > 0 (ready + blocked). */
  withCredit: number;
  readyCredit: number;
  /** Fresh balance > 0 but resting/problem/age-gated. */
  blockedCredit: number;
  /** Fresh balance of exactly 0. */
  zeroCredit: number;
  /** No fresh balance read. */
  unread: number;
  /** Sum of freshly read balances only; stale figures never add up. */
  freshCreditsTotal: number;
  /** Distinct accounts seen ONLY on stale machines: shown in the list
   * labelled basi, never in `total` (audit 2026-12-21: header said 8,
   * the list showed 11 rows with no denominator explanation). */
  staleOnlyAccounts: number;
  /** Fresh windows with no signed-in account (login placeholder): shown
   * as a window row, never counted as an account in `total`. */
  placeholderWindows: number;
};

/** The one-line rincian every panel prints, so the denominator is never
 * a mystery: ready out of total fresh-machine accounts, then each
 * non-ready bucket, then what was excluded and why. */
export function flowCreditSummaryText(summary: FlowCreditSummary): string {
  if (!summary.total && !summary.staleOnlyAccounts && !summary.placeholderWindows)
    return 'belum ada akun Flow terdeteksi di mesin segar';
  const parts = [
    `${summary.readyCredit} dari ${summary.total} akun di mesin segar siap render`,
    ...(summary.blockedCredit ? [`${summary.blockedCredit} punya kredit segar tapi istirahat/bermasalah (bukan siap)`] : []),
    ...(summary.zeroCredit ? [`${summary.zeroCredit} saldo segar habis (0)`] : []),
    ...(summary.unread ? [`${summary.unread} saldo belum terbaca segar`] : []),
    ...(summary.staleOnlyAccounts ? [`${summary.staleOnlyAccounts} akun hanya di mesin basi tidak dihitung`] : []),
    ...(summary.placeholderWindows ? [`${summary.placeholderWindows} jendela belum login tidak dihitung sebagai akun`] : []),
  ];
  return parts.join(' · ');
}

type Candidate = FlowCreditEntry & { readAtMs: number; active: boolean; windowDead: boolean };

export function flowCreditSummary(
  profiles: readonly FlowCreditProfileLike[] | undefined,
  now = Date.now(),
): FlowCreditSummary {
  const byAccount = new Map<string, Candidate>();
  const staleAccounts = new Set<string>();
  let placeholderWindows = 0;
  for (const profile of profiles ?? []) {
    if (profile.fresh === false) {
      for (const item of profile.accounts ?? [])
        if (item.account?.trim()) staleAccounts.add(item.account.trim().toLowerCase());
      if (profile.account?.trim()) staleAccounts.add(profile.account.trim().toLowerCase());
      continue;
    }
    if (!profile.accounts?.length && !profile.account &&
      ['NEEDS_LOGIN', 'NO_ACCOUNT_BUTTON', 'DISCONNECTED'].includes(profile.status ?? ''))
      placeholderWindows++;
    // A window without an accounts list still names its active account
    // (older connector); that legacy entry is judged by the same fresh
    // predicate instead of being counted by one panel and ignored by
    // another. A nameless entry is attributed to the window's active
    // account; with neither, it cannot be deduplicated and is skipped.
    // Profile-level fresh balance is also a candidate (live 2026-12-20
    // 19.34: saldo aktif 50 terbaca segar tapi panel 0 siap render karena
    // daftar accounts basi menelan saldo profil). Dedupe picks the best.
    // The profile-level candidate inherits the matching account's
    // problem/gate/resting/scanState (audit 2026-12-21): saldo segar 5
    // tapi 0 siap was blockedCredit, yet the unblocked profile
    // candidate could win dedupe and paint the account ready.
    const matching = profile.account
      ? (profile.accounts ?? []).find(item => item.account?.trim().toLowerCase()
          === profile.account!.trim().toLowerCase())
      : undefined;
    const list: FlowCreditAccountLike[] = [
      ...(profile.accounts ?? []),
      ...(profile.account ? [{ account: profile.account, credits: profile.credits,
        creditsReadAt: profile.creditsReadAt,
        scanState: profile.scanState,
        problem: matching?.problem, gate: matching?.gate,
        resting: matching?.resting, restingUntil: matching?.restingUntil }] : []),
    ];
    for (const item of list) {
      const account = (item.account || profile.account || '').trim();
      if (!account) continue;
      const readAtMs = item.creditsReadAt ? Date.parse(item.creditsReadAt) : NaN;
      // A fresh creditsReadAt IS the proof of a live read: a later
      // transient scanState (credits_unreadable/scan_failed from one
      // failed panel read) must not erase it, or the panel flickers
      // 50 -> 0 siap render between refreshes (2026-12-21 saldo 5
      // tidak stabil). Problem/gate/resting still block readiness.
      const freshBalance = typeof item.credits === 'number' &&
        Number.isFinite(readAtMs) &&
        Math.abs(now - readAtMs) <= FLOW_BALANCE_FRESH_MS;
      const windowDead = profile.status === 'DISCONNECTED';
      const blocked = windowDead || !!item.problem || item.gate === 'AGE_RESTRICTED' ||
        item.resting === true ||
        (typeof item.restingUntil === 'number' && item.restingUntil > now);
      const candidate: Candidate = {
        account,
        credits: freshBalance ? (item.credits as number) : null,
        freshBalance,
        blocked,
        blockedReason: windowDead ? 'window_disconnected'
          : item.gate === 'AGE_RESTRICTED' ? 'age_restricted'
          : item.problem ? String(item.problem)
          : item.resting === true || (typeof item.restingUntil === 'number' && item.restingUntil > now)
            ? 'resting' : undefined,
        windowDead,
        scanState: item.scanState ?? null,
        ready: freshBalance && (item.credits as number) > 0 && !blocked,
        readAtMs: Number.isFinite(readAtMs) ? readAtMs : 0,
        active: !!profile.account &&
          account.toLowerCase() === profile.account.toLowerCase(),
      };
      const key = account.toLowerCase();
      const seen = byAccount.get(key);
      const better = (a: Candidate, b: Candidate) =>
        (a.freshBalance && !b.freshBalance) ||
        (a.freshBalance === b.freshBalance && !a.windowDead && b.windowDead) ||
        (a.freshBalance === b.freshBalance && !a.blocked && b.blocked) ||
        (a.freshBalance === b.freshBalance && a.blocked === b.blocked &&
          a.readAtMs > b.readAtMs) ||
        (a.freshBalance === b.freshBalance && a.blocked === b.blocked &&
          a.readAtMs === b.readAtMs && a.active && !b.active);
      if (!seen || better(candidate, seen)) byAccount.set(key, candidate);
    }
  }
  const accounts: FlowCreditEntry[] = [...byAccount.values()].map(
    ({ account, credits, freshBalance, blocked, blockedReason, windowDead, scanState, ready }) =>
      ({ account, credits, freshBalance, blocked, blockedReason, windowDead, scanState, ready }));
  const withCredit = accounts.filter(
    item => item.freshBalance && (item.credits ?? 0) > 0).length;
  const readyCredit = accounts.filter(item => item.ready).length;
  return {
    accounts,
    total: accounts.length,
    withCredit,
    readyCredit,
    blockedCredit: withCredit - readyCredit,
    zeroCredit: accounts.filter(
      item => item.freshBalance && item.credits === 0).length,
    unread: accounts.filter(item => !item.freshBalance).length,
    freshCreditsTotal: accounts.reduce(
      (sum, item) => sum + (item.freshBalance ? item.credits ?? 0 : 0), 0),
    staleOnlyAccounts: [...staleAccounts].filter(key => !byAccount.has(key)).length,
    placeholderWindows,
  };
}
