import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["postgres", "twilio"],
  // Webhook bodies must stay raw for signature verification; handled per-route.
  experimental: {
    optimizePackageImports: ["date-fns"],
    // A shop's order export is larger than the 1 MB default. audience/orders.ts stops at 5 MB.
    serverActions: { bodySizeLimit: "6mb" },
  },
};

export default nextConfig;
