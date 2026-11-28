import { accessMode, authorizedHeaders, denied, privateHeaders } from '@/lib/private-access';
import { flowConnectUrl, flowSessionSlots } from '@/lib/flow-connect';

export function GET(request: Request) {
  if (accessMode() !== 'private') return denied(503);
  if (!authorizedHeaders(request.headers)) return denied(401);
  const target = flowConnectUrl();
  if (!target) return Response.json({code:'flow_connector_unconfigured', sessions:flowSessionSlots()}, {status:503, headers:privateHeaders});
  const session = new URL(request.url).searchParams.get('session');
  if (session && !flowSessionSlots().some(item => item.id === session)) return Response.json({code:'invalid_session'}, {status:400, headers:privateHeaders});
  const url = new URL(target);
  if (session) url.searchParams.set('session', session);
  return Response.redirect(url, 303);
}
