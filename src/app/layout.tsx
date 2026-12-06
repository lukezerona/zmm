import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Zerona Games",
    template: "%s | Zerona Games",
  },
  description: "The home for the Zerona family's games and tournaments.",
  icons: {
    icon: "/zerona-games-icon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
