import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Monorepo: trace workspace deps from the repo root for the standalone build
  outputFileTracingRoot: path.join(import.meta.dirname, "../../"),
};

export default nextConfig;
