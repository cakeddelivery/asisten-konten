import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { Workspace } from '@/components/workspace';
import { accessMode, authorizedHeaders } from '@/lib/private-access';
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
  // proxy.ts already sends a browser without a session to /login; this keeps the page closed if it is reached anyway.
  if (mode === 'private' && !authorizedHeaders(await headers())) redirect('/login?next=' + encodeURIComponent('/dashboard' + (section.length ? '/' + section.join('/') : '')));
  if (section.length > 1 || (section[0] && !['content', 'schedule', 'office', 'affiliate', 'billing', 'settings', 'brief', 'catalog', 'visual', 'review', 'more'].includes(section[0]))) notFound();
  const showTikTok = mode === 'private' && (!section[0] || section[0] === 'settings');
  const result = section[0] === 'settings' ? (await searchParams).tiktok : undefined;
  const tiktok = showTikTok ? tiktokStatus() : 'disconnected';
  const accountId = mode === 'private' && (tiktok === 'connected' || tiktok === 'expired') ? tiktokAccountId() : undefined;
  const account = section[0] === 'settings' && (tiktok === 'connected' || tiktok === 'expired')
    ? await tiktokAccount() : undefined;
  const accounts = mode === 'private' ? await listTikTokAccounts() : [];
  return <Workspace section={section[0] ?? 'overview'} privateMode={mode==='private'}
    flowPilot={mode === 'private' && !!process.env.ASKO_FLOW_PILOT_DIR}
    flowConnectHref={mode === 'private' && section[0] === 'settings'
      ? process.env.NODE_ENV === 'development'
        ? (process.env.ASKO_FLOW_CONNECT_URL ?? 'http://127.0.0.1:8787')
        : flowConnectUrl()
      : undefined}
    tiktok={tiktok} tiktokAccount={account}
    tiktokAccountId={accountId}
    tiktokAccounts={accounts}
    tiktokSetup={tiktokConfigurationStatus()}
    tiktokResult={typeof result === 'string' ? result : undefined}/>;
}
