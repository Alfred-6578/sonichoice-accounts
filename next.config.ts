import type { NextConfig } from "next";
import net from "node:net";

/* Node tries each of a host's addresses for only 250ms before moving on. On
   networks that reach the API over NAT64 IPv6 (≈350ms to connect) with no
   working IPv4 route, that gives up on every address and the proxy times out,
   though curl and the browser connect fine. Two seconds is still quick. */
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

/**
 * The accounts API lives on its own subdomain, but the browser never calls it
 * there. Every request goes to /api/v1/… on this app's own origin and Next
 * passes it through. That keeps the session cookie first-party (no cross-site
 * cookie, no CORS) and lets localhost and preview deploys talk to the API
 * without each being added to its allow-list.
 */
const API_ORIGIN = (
  process.env.ACCOUNTS_API_URL || "https://accounts-api.sonichoicelogistics.com"
).replace(/\/+$/, "");

const nextConfig: NextConfig = {
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${API_ORIGIN}/api/v1/:path*` }];
  },
};

export default nextConfig;
