import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    // Keep existing bookmarks working after regrouping the tournament routes.
    return [
      { source: "/march-madness", destination: "/zmm", permanent: false },
      { source: "/history", destination: "/zmm/history", permanent: false },
      { source: "/spreadsheet", destination: "/zmm/spreadsheet", permanent: false },
    ];
  },
};

export default nextConfig;
