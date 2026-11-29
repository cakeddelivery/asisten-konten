import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { Workspace } from '@/components/workspace';
import { accessMode, currentAccount } from '@/lib/private-access';
import { effectivePlan, profileComplete } from '@/lib/accounts';
import { listTikTokAccounts, tiktokAccount, tiktokAccountId, tiktokConfigurationStatus, tiktokStatus } from '@/lib/tiktok';
import { flowConnectUrl } from '@/lib/flow-connect';

export const dynamic = 'force-dynamic';

export default async function Dashboard({ params, searchParams }: {
  params: Promise<{section?: string[]}>;
  searchParams: Promise<{tiktok?: string | string[]}>;
}) {
  const mode = accessMode();
  if (mode === 'unavailable') notFound();
  const { section = [] } = await params;
  const path = '/dashboard' + (section.length ? '/' + section.join('/') : '');
  // proxy.ts already sends a browser without a session to /login; this keeps the page closed if it is reached anyway.
  const account = mode === 'private' ? currentAccount(await headers()) : undefined;
  // Virtual office is now part of CCTV Office (the production page).
  if (section[0] === 'office') redirect('/dashboard/review');
  if (mode === 'private' && !account) redirect('/login?next=' + encodeURIComponent(path));
  if (account && !profileComplete(account)) redirect('/daftar?next=' + encodeURIComponent(path));
  const admin = mode !== 'private' || account?.role === 'super_admin';
  const adminOnly = ['users', 'reports', 'branding'];
  if (section.length > 1 || (section[0] && !['content', 'schedule', 'office', 'affiliate', 'billing', 'settings', 'brief', 'catalog', 'visual', 'review', 'more', 'character', ...adminOnly].includes(section[0]))) notFound();
  if (adminOnly.includes(section[0] ?? '') && (mode !== 'private' || !admin)) notFound();
  // TikTok, Flow and production run on the owner's side: only super admins see and use them.
  const ops = mode === 'private' && admin;
  // Every page that saves a brief needs the active TikTok account, so the brief is tied to it and queued at once.
  const showTikTok = ops;
  const result = section[0] === 'settings' ? (await searchParams).tiktok : undefined;
  const tiktok = showTikTok ? tiktokStatus() : 'disconnected';
  const accountId = ops && (tiktok === 'connected' || tiktok === 'expired') ? tiktokAccountId() : undefined;
  const tiktokProfile = ops && ['settings', 'brief'].includes(section[0] ?? '') && (tiktok === 'connected' || tiktok === 'expired')
    ? await tiktokAccount() : undefined;
  const accounts = ops ? await listTikTokAccounts() : [];
  const viewer = account ? { id: account.id, role: account.role, plan: effectivePlan(account), username: account.username ?? '', fullName: account.fullName ?? '',
    email: account.email, whatsapp: account.whatsapp ?? '', planUntil: account.planUntil, planSource: account.planSource } : undefined;
  return <Workspace section={section[0] ?? 'overview'} privateMode={mode==='private'} admin={admin} viewer={viewer}
    flowPilot={ops && !!process.env.ASKO_FLOW_PILOT_DIR}
    flowConnectHref={ops && section[0] === 'settings'
      ? process.env.NODE_ENV === 'development'
        ? (process.env.ASKO_FLOW_CONNECT_URL ?? 'http://127.0.0.1:8787')
        : flowConnectUrl()
      : undefined}
    tiktok={tiktok} tiktokAccount={tiktokProfile}
    tiktokAccountId={accountId}
    tiktokAccounts={accounts}
    tiktokSetup={tiktokConfigurationStatus()}
    tiktokResult={typeof result === 'string' ? result : undefined}/>;
}
