import { currentAccount, privateHeaders } from '@/lib/private-access';
import { publicAccount, rememberedAccounts } from '@/lib/account-sessions';

// The account menu: who is signed in now, and the other accounts this browser can switch to.
export async function GET(request: Request) {
  const current = currentAccount(request.headers);
  if (!current) return Response.json({ code: 'signed_out' }, { status: 401, headers: privateHeaders });
  const others = rememberedAccounts(request.headers).filter(item => item.account.id !== current.id).map(item => publicAccount(item.account, false));
  return Response.json({ current: publicAccount(current, true), others }, { headers: privateHeaders });
}
