import Image from "next/image";
import styles from "./game-loading-screen.module.css";

const logos = {
  "march-madness": { src: "/zmm-logo.png", width: 856, height: 481, name: "Zerona March Madness" },
  "bowl-games": { src: "/zbowl-logo.png", width: 1712, height: 667, name: "Zerona Bowl Games" },
} as const;

export function GameLoadingScreen({ game }: { game: keyof typeof logos }) {
  const { src, width, height, name } = logos[game];

  return (
    <main className={styles.screen}>
      <div role="status" aria-label={`Loading ${name}`}>
        <Image className={styles.logo} src={src} width={width} height={height}
          alt="" unoptimized loading="eager" fetchPriority="high" />
      </div>
    </main>
  );
}
