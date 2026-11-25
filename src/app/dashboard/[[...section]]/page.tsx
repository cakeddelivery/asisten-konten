import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { Workspace } from '@/components/workspace';
import { accessMode, authorized } from '@/lib/private-access';
import { tiktokDisplayName, tiktokStatus } from '@/lib/tiktok';

export const dynamic = 'force-dynamic';

export default async function Dashboard({ params, searchParams }: {
  params: Promise<{section?: string[]}>;
  searchParams: Promise<{tiktok?: string | string[]}>;
}) {
  const mode = accessMode();
  if (mode === 'unavailable' || (mode === 'private' && !authorized((await headers()).get('authorization')))) notFound();
  const { section = [] } = await params;
  if (section.length > 1 || (section[0] && !['content', 'schedule', 'office', 'affiliate', 'billing', 'settings', 'brief', 'catalog', 'visual', 'review'].includes(section[0]))) notFound();
  const showTikTok = mode === 'private' && (!section[0] || section[0] === 'settings');
  const result = section[0] === 'settings' ? (await searchParams).tiktok : undefined;
  const tiktok = showTikTok ? tiktokStatus() : 'disconnected';
  const name = section[0] === 'settings' && (tiktok === 'connected' || tiktok === 'expired')
    ? await tiktokDisplayName() : undefined;
  return <Workspace section={section[0] ?? 'overview'} privateMode={mode==='private'}
    tiktok={tiktok} tiktokName={name}
    tiktokResult={typeof result === 'string' ? result : undefined}/>;
}
