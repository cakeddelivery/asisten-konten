// Opens Flow's account panel, captures its text verbatim, then closes it again. Injected by tools/inspect-panel.mjs.
// Plain JavaScript in its own file: one backslash per regex, no template-literal escaping.
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const name = e => (e.getAttribute("aria-label") ?? "").trim();
  const out = { href: location.href, lang: document.documentElement.lang };
  let btn;
  for (let i = 0; i < 40 && !btn; i++) {
    btn = [...document.querySelectorAll("[role=button],button,[aria-label]")].find(e => /^Account details$/.test(name(e)));
    if (!btn) await sleep(300);
  }
  if (!btn) return { ...out, error: "NO_ACCOUNT_BUTTON" };
  btn.click();
  let link;
  for (let i = 0; i < 12 && !link; i++) {
    await sleep(300);
    link = [...document.querySelectorAll("a")].find(e => /Google Flow credits/i.test(e.innerText));
  }
  const panel = link?.closest("[role=dialog],[role=menu],cdk-overlay-container,mat-mdc-menu-panel") ?? null;
  out.panelText = panel?.innerText ?? null;
  out.avatarLabel = document.querySelector('[aria-label^="Google Account"]')?.getAttribute("aria-label") ?? null;
  const close = panel ? [...panel.querySelectorAll("button,[role=button]")].find(e => /^close$/i.test(name(e))) : null;
  out.hasClose = Boolean(close);
  close?.click();
  return out;
})()
