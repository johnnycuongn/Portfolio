import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * The desktop shell spawns `.next/standalone/server.js` as its own child process
   * (see `desktop/server.ts`), which only exists under this output mode. Vercel
   * ignores the setting — it does its own tracing — so this costs the deployed site
   * nothing and is the single line the packaged app cannot boot without.
   */
  output: 'standalone',
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'raw.githubusercontent.com',
        port: '',
        pathname: '/johnnycuongn/**',
        search: '',
      },
    ],
  },
  outputFileTracingIncludes: {
    '/api/chat': ['./src/app/PORTFOLIO_AI_knowledge.md'],
  },
};

export default nextConfig;
