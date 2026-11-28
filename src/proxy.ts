import { NextResponse } from 'next/server';
import { accessMode, authorized, denied, privateHeaders } from './lib/private-access';

export function proxy(request: Request) {
  const mode = accessMode();
  if (mode === 'unavailable' && process.env.NODE_ENV !== 'development') return denied(503);
  if (mode === 'private' && !authorized(request.headers.get('authorization'))) return denied(401);
  return NextResponse.next({headers:privateHeaders});
}

export const config = {matcher:'/dashboard/:path*'};
