import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { RemoteScreen } from '@/components/remote-screen';
import { accessMode, currentAccount } from '@/lib/private-access';

export const dynamic = 'force-dynamic';

// The connector machine's Chrome window, live (see remote-screen.ts). Super admins only, like Flow and production.
export default async function ScreenPage({ searchParams }: { searchParams: Promise<{ machine?: string | string[]; for?: string | string[] }> }) {
  if (accessMode() !== 'private') notFound();
  const account = currentAccount(await headers());
  if (!account) redirect('/login?next=' + encodeURIComponent('/dashboard/layar'));
  if (account.role !== 'super_admin') notFound();
  const { machine, for: guide } = await searchParams;
  return <main className="screen-main"><RemoteScreen initialMachine={typeof machine === 'string' ? machine.slice(0, 80) : undefined}
    guide={guide === 'tiktok' || guide === 'flow' ? guide : undefined}/></main>;
}
