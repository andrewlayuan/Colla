import type { NextConfig } from 'next';

const apiInternal = (process.env.API_INTERNAL_URL ?? 'http://localhost:8080').replace(/\/$/, '');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  async rewrites() {
    return [
      { source: '/auth/:path*', destination: `${apiInternal}/auth/:path*` },
      { source: '/api/:path*', destination: `${apiInternal}/api/:path*` },
    ];
  },
};

export default nextConfig;
