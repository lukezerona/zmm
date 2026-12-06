import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Zerona March Madness",
  description: "The Zerona family March Madness bracket challenge.",
};

export default function MarchMadnessLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
