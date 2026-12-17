import type { NextConfig } from 'next';
const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Local HTTPS tunnels (e.g. TikTok OAuth Sandbox) must be explicitly allowed by Next dev,
  // otherwise HTML loads but client JS/HMR is blocked and the workspace remains on its loading state.
  allowedDevOrigins: (process.env.ASKO_DEV_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
  async headers() {
    return [{source:'/:path*', headers:[
      {key:'X-Content-Type-Options',value:'nosniff'},
      {key:'Strict-Transport-Security',value:'max-age=31536000; includeSubDomains'},
      {key:'X-Frame-Options',value:'DENY'},
      {key:'Referrer-Policy',value:'strict-origin-when-cross-origin'},
      {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'},
      {key:'Content-Security-Policy',value:"frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"},
    ]}];
  },
};
export default nextConfig;
