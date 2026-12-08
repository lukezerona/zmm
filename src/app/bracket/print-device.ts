export function getBracketPrintDevice(): "phone" | "desktop" {
  if (typeof window === "undefined") return "desktop";
  const shortestScreenSide = Math.min(window.screen.width, window.screen.height);
  return shortestScreenSide <= 600 && window.matchMedia("(pointer: coarse)").matches ? "phone" : "desktop";
}
