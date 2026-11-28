// Diagnostic: what does each Flow window really look like right now, and can a project be opened from it?
// Usage: node scripts/probe-flow-tabs.mjs   (run from the repo root; connector must be running)
import { flowTabs, listTabs, openFirstProject, switchAccount, authUserOf } from '../connector/flow-accounts.mjs';

const profiles = (await (await fetch('http://127.0.0.1:8787/profiles')).json());
for (const profile of profiles) {
  console.log(`\n===== ${profile.id}  cdpPort=${profile.cdpPort}  status=${profile.status}  activeAccount=${profile.account}`);
  const all = await listTabs(profile.cdpPort).catch(error => { console.log('  listTabs failed', error.message); return []; });
  for (const tab of all) console.log('  tab', tab.id.slice(0, 8), tab.url.slice(0, 110));
  const flow = await flowTabs(profile.cdpPort);
  console.log('  flowTabs():', JSON.stringify(flow.map(item => ({ authUser: item.authUser, url: item.tab.url.slice(0, 80) }))));
  if (!flow.length) { console.log('  -> NO flow tab: nothing the pilot can use'); continue; }
  for (const account of profile.accounts ?? []) {
    console.log(`  -- switchAccount(${account.authUser}) expecting ${account.account}`);
    try {
      const state = await switchAccount(profile.cdpPort, account.authUser, account.account);
      console.log('     ok:', JSON.stringify(state));
    } catch (error) { console.log('     FAILED:', error.message); }
    const after = await flowTabs(profile.cdpPort);
    console.log('     url now:', after[0]?.tab.url);
    console.log('     authUserOf(url):', authUserOf(after[0]?.tab.url));
    const opened = await openFirstProject(profile.cdpPort);
    const final = await flowTabs(profile.cdpPort);
    console.log('     openFirstProject:', opened, '| url:', final[0]?.tab.url);
  }
}