import { NextResponse } from 'next/server';
import { accessMode, authorizedHeaders, denied, privateHeaders } from './lib/private-access';

export function proxy(request: Request) {
  const mode = accessMode();
  if (mode === 'unavailable' && process.env.NODE_ENV !== 'development') return denied(503);
  if (mode === 'private' && !authorizedHeaders(request.headers)) {
    const url = new URL(request.url);
    // Data requests made by the dashboard's own scripts get a plain 401; pages send the browser to the sign-in form.
    if (url.pathname.startsWith('/dashboard/workspace-data') || request.method !== 'GET') return denied(401);
    // Behind the reverse proxy request.url carries the internal address, so the public origin builds the link.
    const login = new URL('/login', process.env.ASKO_PRIVATE_ORIGIN);
    login.searchParams.set('next', url.pathname);
    return NextResponse.redirect(login, {status: 307, headers: privateHeaders});
  }
  return NextResponse.next({headers:privateHeaders});
}

export const config = {matcher:'/dashboard/:path*'};
