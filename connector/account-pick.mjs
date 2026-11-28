// Chooses the Flow account a job is rendered on. Candidates come from the balances the connector remembers, and
// those can be minutes old: a render that just finished, or one started by hand in the same window, has spent
// credits since. So the account the window was moved onto is read again, live, before it is trusted with a job.
//
//   candidates: [{ profile, account, authUser, credits }], richest first, each claimed to afford `credits`
//   use(candidate)      -> moves the window onto that account; false when it cannot be reached
//   readLive(candidate) -> { account, credits } as the Flow page shows it now, or undefined when unreadable
//   remember(candidate, credits) -> stores a freshly read balance
export async function chooseAccount(candidates, credits, { use, readLive, remember }) {
  for (const candidate of candidates) {
    if (!(await use(candidate))) continue;
    const live = await readLive(candidate).catch(() => undefined);
    // The window shows another account than the one asked for: do not render on it.
    if (live?.account && candidate.account && live.account !== candidate.account) continue;
    if (Number.isFinite(live?.credits)) {
      remember(candidate, live.credits);
      if (live.credits < credits) continue;
      return { ...candidate, credits: live.credits };
    }
    // The balance could not be read now. The renderer reads Flow's balance itself before spending anything and
    // refuses a job it cannot pay for, so the remembered figure is good enough to try.
    return candidate;
  }
  return undefined;
}
