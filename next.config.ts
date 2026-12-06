import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Use the same CommonJS entry point as offline previews and tests.
  serverExternalPackages: ["opentype.js"],
  outputFileTracingIncludes: {
    "/api/daily-brief": ["./src/assets/fonts/Geist-Regular.ttf"],
  },
};

export default nextConfig;
