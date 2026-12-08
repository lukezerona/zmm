import type { NextConfig } from "next";
import { BOWL_GAMES_PATH, BOWL_HISTORY_PATH, BOWL_PICKS_PATH, MARCH_MADNESS_PICKS_PATH } from "./src/lib/tournament-navigation";

const nextConfig: NextConfig = {
  async redirects() {
    return [
      { source: "/bracket", destination: MARCH_MADNESS_PICKS_PATH, permanent: true },
      { source: "/bowl-games", destination: BOWL_PICKS_PATH, permanent: false },
      { source: "/bowl-games/central", destination: BOWL_GAMES_PATH, permanent: false },
      { source: "/bowl-games/history", destination: BOWL_HISTORY_PATH, permanent: false },
    ];
  },
};

export default nextConfig;
