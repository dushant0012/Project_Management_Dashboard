/** Turning the team's chosen colours into styles. Colours are hex, e.g. "#0d9488". */
import type { CSSProperties } from "react";

export const SWATCHES = [
  { label: "Indigo", value: "#4f46e5" },
  { label: "Blue", value: "#2563eb" },
  { label: "Sky", value: "#0284c7" },
  { label: "Teal", value: "#0d9488" },
  { label: "Green", value: "#16a34a" },
  { label: "Lime", value: "#65a30d" },
  { label: "Amber", value: "#d97706" },
  { label: "Orange", value: "#ea580c" },
  { label: "Red", value: "#dc2626" },
  { label: "Rose", value: "#e11d48" },
  { label: "Pink", value: "#db2777" },
  { label: "Purple", value: "#9333ea" },
  { label: "Slate", value: "#475569" },
];

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** A soft pill in this colour: tinted background, coloured text and ring. */
export function colorPill(hex: string): CSSProperties {
  const rgb = hexToRgb(hex);
  if (!rgb) return {};
  const [r, g, b] = rgb;
  return { background: `rgba(${r},${g},${b},0.12)`, color: hex, boxShadow: `inset 0 0 0 1px rgba(${r},${g},${b},0.3)` };
}

/** Header cell style for a column colour and the page's header style. */
export function headerStyleFor(hex: string | undefined, style: "soft" | "solid" | "plain" = "soft"): CSSProperties | undefined {
  if (!hex) return undefined;
  const rgb = hexToRgb(hex);
  if (!rgb) return undefined;
  const [r, g, b] = rgb;
  if (style === "solid") return { background: hex, color: "#fff" };
  if (style === "plain") return { color: hex };
  return { background: `rgba(${r},${g},${b},0.12)`, color: hex, boxShadow: `inset 0 -2px 0 ${hex}` };
}

/** The page's main colour as the "--accent" variable Tailwind's dark-accent reads. */
export function accentVars(hex: string | undefined): CSSProperties | undefined {
  const rgb = hex ? hexToRgb(hex) : null;
  return rgb ? ({ "--accent": rgb.join(" ") } as CSSProperties) : undefined;
}
