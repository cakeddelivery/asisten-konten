// Runs inside the Flow tab (injected by connector.mjs through Runtime.evaluate).
// Same approach as the Flow pilot's readCredits(): the balance only shows inside the account panel.
// "Account details" is a DIV with role=button (not a <button>), so elements are matched by accessible name.
// This is plain JavaScript in its own file on purpose: one backslash per regex, no template-literal escaping.
async function askoInspect(wanted) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const name = e => (e.getAttribute("aria-label") ?? "").trim();
  const href = location.href;
  const base = { href, lang: document.documentElement.lang };
  if (/accounts\.google\.com|ServiceLogin|signin|\/about/i.test(href)) return { ...base, state: "NEEDS_LOGIN" };
  if (!/\/project\//.test(href)) {
    // Signed in, but on the home page: open a project so the account panel (and the balance) is available.
    const links = [...document.querySelectorAll('a[href*="/project/"]')];
    const label = a => name(a).replace(/^Open project\s*/i, "").trim();
    const target = wanted ? links.find(a => wanted === a.getAttribute("href") || wanted === label(a)) : links[0];
    if (!target) return { ...base, state: "NO_PROJECT" };
    const url = target.getAttribute("href");
    location.href = url.startsWith("http") ? url : "https://flow.google.com" + url + "?hl=en";
    return { ...base, state: "OPENING_PROJECT" };
  }
  let btn;
  for (let i = 0; i < 40 && !btn; i++) {
    document.querySelectorAll(".page-container").forEach(e => (e.scrollTop = 0));
    btn = [...document.querySelectorAll("[role=button],button,[aria-label]")].find(e => /^Account details$/.test(name(e)));
    if (!btn) await sleep(300);
  }
  if (!btn) return { ...base, state: "NO_ACCOUNT_BUTTON" };
  btn.click();
  let link;
  for (let i = 0; i < 12 && !link; i++) {
    await sleep(300);
    link = [...document.querySelectorAll("a")].find(e => /Google Flow credits/i.test(e.innerText));
  }
  const panel = link?.closest("[role=dialog],[role=menu],cdk-overlay-container,mat-mdc-menu-panel") ?? null;
  const text = (panel?.innerText ?? "").replace(/\s+/g, " ");
  const close = panel ? [...panel.querySelectorAll("button,[role=button]")].find(e => /^close$/i.test(name(e))) : null;
  close?.click();
  if (close) await sleep(300);
  if (!link) return { ...base, state: "NO_CREDIT_LINK" };
  const n = Number(link.innerText.replace(/[^0-9]/g, ""));
  // Two different wordings are seen in the panel: "Credits refresh daily at 11:21 AM" while credits remain,
  // and "Resets Dec 1 at 3:49 PM" once the balance is used up (so the next refill is a date, not daily).
  const daily = text.match(/Credits refresh daily at (\d{1,2}:\d{2}\s?(?:AM|PM))/i);
  const dated = text.match(/Resets ([A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2}\s?(?:AM|PM))/i);
  const refresh = daily?.[1] ?? dated?.[1] ?? null;
  const refreshKind = daily ? "daily" : dated ? "date" : null;
  const account = (text.match(/[\w.+-]+@[\w-]+\.[\w.]+/) ?? [])[0] ?? null;
  return { ...base, state: Number.isNaN(n) ? "NO_CREDIT_LINK" : "READY", credits: Number.isNaN(n) ? null : n, refresh, refreshKind, account };
}
