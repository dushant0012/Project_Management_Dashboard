/**
 * The Audit Template look: one design, set on Audit Template, shown on every page linked to it.
 * The same CSS generator draws the editor's live preview and the real pages, so what you see while editing is what ships.
 */
import { fontStack } from "./googleFonts";

export type AuditLook = {
  // Text: any font from the Google Fonts list, plus two weights
  fontFamily?: string; bodyWeight?: number; headingWeight?: number;
  // Colours
  accent?: string; pageBg?: string; surfaceBg?: string; textColor?: string; borderColor?: string;
  radius?: "sharp" | "soft" | "round";
  // Table
  headerBg?: string; headerText?: string; headerSize?: number; headerCase?: "upper" | "normal";
  rowText?: number; rowHeight?: number; stripes?: boolean; stripeColor?: string; gridLines?: boolean; hoverColor?: string;
  // Board
  columnTint?: number; columnTitleSize?: number; cardBg?: string; cardBorder?: string; cardRadius?: number; cardShadow?: "none" | "soft" | "lifted";
  cardPadding?: number; cardText?: number; cardTextColor?: string;
  // Controls
  filterHeight?: number; filterText?: number; buttonText?: string; buttonRadius?: number;
};

export const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const full = (hex: string) => (hex.length === 4 ? `#${[...hex.slice(1)].map(letter => letter + letter).join("")}` : hex).toLowerCase();
const channels = (hex: string): [number, number, number] => { const value = full(hex); return [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16)) as [number, number, number]; };
/** "r g b", the form the theme variables use. */
const triplet = (hex?: string) => (hex && HEX.test(hex) ? channels(hex).join(" ") : undefined);
/** Mix a colour with black (amount < 0) or white (amount > 0), as "r g b". */
const shade = (hex: string, amount: number) => channels(hex).map(channel => Math.round(amount < 0 ? channel * (1 + amount) : channel + (255 - channel) * amount)).join(" ");
const hexOf = (hex: string, amount: number) => `rgb(${shade(hex, amount).split(" ").join(",")})`;
const ok = (hex?: string): hex is string => Boolean(hex && HEX.test(hex));

export function hasLook(look: AuditLook | undefined): look is AuditLook {
  return Boolean(look && Object.values(look).some(value => value !== undefined && value !== "" && value !== false));
}

/** CSS for a look under a scope selector (`body[data-al]` for the pages, `.al-preview` for the editor). Only what is set is written. */
export function auditLookCss(look: AuditLook, S: string): string {
  const rules: string[] = [];
  const vars: string[] = [];
  // !important: the audit pages define their own palette on `.tm-e`, which would otherwise win over the scope's variables.
  const v = (name: string, value?: string) => { if (value) vars.push(`${name}: ${value} !important;`); };

  // ---- theme: the app's own colour variables, so every component follows
  v("--bg", triplet(look.pageBg)); v("--background", triplet(look.pageBg));
  if (ok(look.surfaceBg)) {
    for (const name of ["--bg2", "--surface"]) v(name, triplet(look.surfaceBg));
    for (const name of ["--bg3", "--surface-secondary"]) v(name, shade(look.surfaceBg, -0.04));
    v("--col-bg", triplet(look.surfaceBg));
  }
  if (ok(look.textColor)) { for (const name of ["--text", "--text-primary"]) v(name, triplet(look.textColor)); v("--text2", shade(look.textColor, 0.25)); v("--text3", shade(look.textColor, 0.45)); }
  if (ok(look.borderColor)) { for (const name of ["--border", "--border2", "--border-light"]) v(name, triplet(look.borderColor)); v("--border-strong", shade(look.borderColor, -0.12)); }
  if (ok(look.accent)) { for (const name of ["--accent", "--primary"]) v(name, triplet(look.accent)); v("--btn", look.accent); }
  if (look.radius === "sharp") { v("--r-sm", "2px"); v("--r-md", "3px"); v("--r-lg", "4px"); }
  if (look.radius === "round") { v("--r-sm", "12px"); v("--r-md", "16px"); v("--r-lg", "22px"); }
  if (vars.length) rules.push(`${S}, ${S} .tm-e { ${vars.join(" ")} }`);
  if (look.pageBg && ok(look.pageBg)) rules.push(`${S} :is(main, .tm-page, .tm-scroll, .tm-top) { background-color: ${look.pageBg}; }`);
  if (look.fontFamily) rules.push(`${S}, ${S} :is(button, input, select, textarea, table, .tm-e) { font-family: ${fontStack(look.fontFamily)} !important; }`);
  if (look.bodyWeight) rules.push(`${S} :is(table tbody td, .tm-kan .tm-kcard, .tm-search input, .tm-htools button) { font-weight: ${look.bodyWeight} !important; }`);

  // ---- tables
  const header: string[] = [];
  if (ok(look.headerText)) header.push(`color: ${look.headerText} !important;`);
  if (look.headerSize) header.push(`font-size: ${look.headerSize}px !important;`);
  if (look.headerCase) header.push(`text-transform: ${look.headerCase === "normal" ? "none" : "uppercase"} !important;${look.headerCase === "normal" ? " letter-spacing: 0 !important;" : ""}`);
  if (header.length) rules.push(`${S} table thead th, ${S} table thead th :is(.tc-pill, button, span, svg) { ${header.join(" ")} }`);
  if (ok(look.headerBg)) {
    rules.push(`${S} table thead .tc-pill { background-color: ${look.headerBg} !important; border-color: ${look.headerBg} !important; }`);
    rules.push(`${S} table thead th:not(:has(.tc-pill)) { background-color: ${look.headerBg} !important; }`);
    if (!ok(look.headerText)) rules.push(`${S} table thead :is(th, .tc-pill) { color: #fff !important; }`);
  }
  if (look.rowText) rules.push(`${S} table tbody td, ${S} table tbody td :is(span, a, button, div, p):not(:has(svg:only-child)) { font-size: ${look.rowText}px !important; }`);
  if (look.rowHeight) {
    const pad = Math.max(2, Math.min(30, Math.round((look.rowHeight - 22) / 2)));
    rules.push(`${S} table tbody tr { height: ${look.rowHeight}px !important; } ${S} table tbody td { padding-top: ${pad}px !important; padding-bottom: ${pad}px !important; }`);
  }
  if (look.stripes) rules.push(`${S} table tbody tr:nth-child(even) > td { background-color: ${ok(look.stripeColor) ? look.stripeColor : "color-mix(in srgb, rgb(var(--text)) 4%, transparent)"} !important; }`);
  if (look.gridLines) rules.push(`${S} table tbody td, ${S} table thead th { border-right: 1px solid rgb(var(--border) / 0.7) !important; } ${S} table tbody td { border-bottom: 1px solid rgb(var(--border) / 0.7) !important; }`);
  if (ok(look.hoverColor)) rules.push(`${S} table tbody tr:hover > td { background-color: ${look.hoverColor} !important; }`);

  // ---- boards
  const card: string[] = [];
  if (ok(look.cardBg)) card.push(`background-color: ${look.cardBg} !important;`);
  if (ok(look.cardBorder)) card.push(`border-color: ${look.cardBorder} !important;`);
  if (look.cardRadius !== undefined) card.push(`border-radius: ${look.cardRadius}px !important;`);
  if (look.cardShadow) card.push(`box-shadow: ${look.cardShadow === "none" ? "none" : look.cardShadow === "soft" ? "0 1px 3px rgb(0 0 0 / .10)" : "0 10px 24px -10px rgb(0 0 0 / .35)"} !important;`);
  if (look.cardPadding !== undefined) card.push(`padding: ${look.cardPadding}px !important; gap: ${Math.max(4, Math.round(look.cardPadding * 0.8))}px !important;`);
  if (ok(look.cardTextColor)) card.push(`color: ${look.cardTextColor} !important;`);
  if (card.length) rules.push(`${S} .tm-kan .tm-kcard { ${card.join(" ")} }`);
  if (look.cardText) rules.push(`${S} .tm-kan .tm-kcard :is(.tm-ktitle, .oh-what, .tm-kmeta, .tm-kd) { font-size: ${look.cardText}px !important; }`);
  if (ok(look.cardTextColor)) rules.push(`${S} .tm-kan .tm-kcard :is(.tm-ktitle, .oh-what) { color: ${look.cardTextColor} !important; }`);
  if (look.columnTint !== undefined) rules.push(`${S} .tm-kan .tm-kcol:not(.tm-kcol-min) { background: color-mix(in srgb, var(--c) ${look.columnTint}%, rgb(var(--col-bg))) !important; }`);
  const title: string[] = [];
  if (look.columnTitleSize) title.push(`font-size: ${look.columnTitleSize}px !important;`);
  if (look.headerCase) title.push(`text-transform: ${look.headerCase === "normal" ? "none" : "uppercase"} !important;`);
  if (title.length) rules.push(`${S} .tm-kan .tm-kh .tm-glabel { ${title.join(" ")} }`);
  if (look.headingWeight) rules.push(`${S} :is(table thead th, table thead th :is(.tc-pill, button, span), .tm-kan .tm-kh .tm-glabel) { font-weight: ${look.headingWeight} !important; }`);

  // ---- filters and buttons
  if (look.filterHeight) rules.push(`${S} .tm-search, ${S} .tm-htools > :is(button, .tm-seg, div) { min-height: ${look.filterHeight}px !important; height: ${look.filterHeight}px !important; }`);
  if (look.filterText) rules.push(`${S} .tm-search input, ${S} .tm-htools button, ${S} .tm-htools .tm-srcopt { font-size: ${look.filterText}px !important; }`);
  if (ok(look.accent)) {
    rules.push(`${S} .tm-btn.tm-cta { background: linear-gradient(135deg, ${hexOf(look.accent, 0.12)}, ${look.accent}) !important; }`);
    rules.push(`${S} .tm-btn.tm-cta::after { background: ${hexOf(look.accent, -0.2)} !important; }`);
    rules.push(`${S} :is(.btn-primary, .bg-indigo-600):not([role="dialog"] *) { background-color: ${look.accent} !important; }`);
  }
  const button: string[] = [];
  if (ok(look.buttonText)) button.push(`color: ${look.buttonText} !important;`);
  if (look.buttonRadius !== undefined) button.push(`border-radius: ${look.buttonRadius}px !important;`);
  if (button.length) rules.push(`${S} :is(.tm-btn.tm-cta, .btn-primary) { ${button.join(" ")} }`);
  return rules.join("\n");
}

/** One-click starting points. */
export const LOOK_PRESETS: { name: string; look: AuditLook }[] = [
  { name: "Default", look: {} },
  { name: "Ocean", look: { accent: "#0284c7", headerBg: "#0369a1", headerText: "#ffffff", columnTint: 10, radius: "soft", cardShadow: "soft" } },
  { name: "Midnight", look: { fontFamily: "Inter", pageBg: "#0b1020", surfaceBg: "#131a2e", textColor: "#e6e9f5", borderColor: "#27304d", accent: "#8b5cf6", headerBg: "#312e81", headerText: "#e0e7ff", cardShadow: "lifted", radius: "soft" } },
  { name: "Warm paper", look: { pageBg: "#faf6ef", surfaceBg: "#fffdf8", textColor: "#3b2f22", borderColor: "#e6dcc8", accent: "#c2410c", headerBg: "#9a3412", headerText: "#fff7ed", fontFamily: "Lora", radius: "soft" } },
  { name: "Forest", look: { accent: "#15803d", headerBg: "#166534", headerText: "#f0fdf4", columnTint: 10, fontFamily: "DM Sans", radius: "soft", cardShadow: "soft", hoverColor: "#f0fdf4" } },
  { name: "Sunset", look: { accent: "#ea580c", headerBg: "#c2410c", headerText: "#fff7ed", pageBg: "#fffaf5", surfaceBg: "#ffffff", columnTint: 12, fontFamily: "Poppins", radius: "round", cardShadow: "lifted" } },
  { name: "Rose", look: { accent: "#e11d48", headerBg: "#be123c", headerText: "#fff1f2", pageBg: "#fff8f9", columnTint: 10, fontFamily: "Nunito", radius: "round", cardRadius: 16, cardShadow: "soft" } },
  { name: "Graphite", look: { pageBg: "#111315", surfaceBg: "#1a1d21", textColor: "#e5e7eb", borderColor: "#2b3036", accent: "#38bdf8", headerBg: "#262b32", headerText: "#e5e7eb", cardBg: "#20242a", cardBorder: "#2f353d", fontFamily: "IBM Plex Sans", radius: "soft", cardShadow: "none" } },
  { name: "Corporate blue", look: { accent: "#1d4ed8", headerBg: "#1e3a8a", headerText: "#eff6ff", pageBg: "#f8fafc", surfaceBg: "#ffffff", borderColor: "#dbe3ef", fontFamily: "Manrope", headingWeight: 700, radius: "soft", cardShadow: "soft" } },
  { name: "Clean white", look: { pageBg: "#ffffff", surfaceBg: "#ffffff", borderColor: "#e5e7eb", accent: "#111827", headerBg: "#f3f4f6", headerText: "#374151", headerCase: "normal", fontFamily: "Inter", columnTint: 3, cardShadow: "none", gridLines: false, radius: "soft" } },
  { name: "Pastel", look: { pageBg: "#f6f3ff", surfaceBg: "#fffdff", accent: "#8b5cf6", headerBg: "#c4b5fd", headerText: "#3b0764", columnTint: 14, fontFamily: "Quicksand", bodyWeight: 500, radius: "round", cardRadius: 18, cardShadow: "soft" } },
  { name: "High contrast", look: { pageBg: "#ffffff", surfaceBg: "#ffffff", textColor: "#000000", borderColor: "#000000", accent: "#000000", headerBg: "#000000", headerText: "#ffffff", buttonText: "#ffffff", bodyWeight: 500, headingWeight: 800, gridLines: true, cardBorder: "#000000", radius: "sharp", cardShadow: "none" } },
  { name: "Big & comfy", look: { rowText: 14, rowHeight: 60, headerSize: 12, cardText: 14, cardPadding: 20, filterHeight: 40, filterText: 14, columnTitleSize: 13, fontFamily: "Lexend", radius: "round" } },
  { name: "Spreadsheet", look: { fontFamily: "Roboto", rowText: 12, rowHeight: 32, stripes: true, gridLines: true, headerBg: "#e2e8f0", headerText: "#0f172a", headerCase: "normal", radius: "sharp", cardRadius: 2, cardShadow: "none" } },
  { name: "Compact mono", look: { fontFamily: "JetBrains Mono", rowHeight: 30, rowText: 11, headerSize: 10, headerCase: "normal", gridLines: true, stripes: true, cardPadding: 8, cardRadius: 4, radius: "sharp", filterHeight: 28 } },
];
