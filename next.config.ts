import type { NextConfig } from "next";
import net from "node:net";
import os from "node:os";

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

/* Phones reach the dev server at this machine's network address
   (http://192.168.x.x:3000), and Next 16 blocks its dev scripts for any
   address it hasn't been told about — the page arrives blank. The address
   changes from network to network, so allow whatever this machine has now.
   Development only; production builds ignore it. */
const LAN_ADDRESSES = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === "IPv4" && !a.internal)
  .map((a) => a!.address);

const nextConfig: NextConfig = {
  allowedDevOrigins: LAN_ADDRESSES,
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${API_ORIGIN}/api/v1/:path*` }];
  },
};

export default nextConfig;
