/**
 * The font library the design editor offers: a curated slice of Google Fonts (name + kind). A font is only downloaded when it is
 * chosen (for the pages) or when the picker is opened (so every name can be shown in its own typeface).
 */
export type FontKind = "Sans" | "Serif" | "Display" | "Mono" | "Handwriting";
export const GOOGLE_FONTS: { name: string; kind: FontKind }[] = [
  { name: "Inter", kind: "Sans" }, { name: "Roboto", kind: "Sans" }, { name: "Open Sans", kind: "Sans" }, { name: "Lato", kind: "Sans" },
  { name: "Montserrat", kind: "Sans" }, { name: "Poppins", kind: "Sans" }, { name: "Nunito", kind: "Sans" }, { name: "Nunito Sans", kind: "Sans" },
  { name: "Work Sans", kind: "Sans" }, { name: "DM Sans", kind: "Sans" }, { name: "Manrope", kind: "Sans" }, { name: "Rubik", kind: "Sans" },
  { name: "Source Sans 3", kind: "Sans" }, { name: "IBM Plex Sans", kind: "Sans" }, { name: "Karla", kind: "Sans" }, { name: "Mulish", kind: "Sans" },
  { name: "Outfit", kind: "Sans" }, { name: "Plus Jakarta Sans", kind: "Sans" }, { name: "Figtree", kind: "Sans" }, { name: "Lexend", kind: "Sans" },
  { name: "Raleway", kind: "Sans" }, { name: "Quicksand", kind: "Sans" }, { name: "Barlow", kind: "Sans" }, { name: "Cabin", kind: "Sans" },
  { name: "Public Sans", kind: "Sans" }, { name: "Albert Sans", kind: "Sans" }, { name: "Be Vietnam Pro", kind: "Sans" }, { name: "Space Grotesk", kind: "Sans" },
  { name: "Merriweather", kind: "Serif" }, { name: "Playfair Display", kind: "Serif" }, { name: "Lora", kind: "Serif" }, { name: "PT Serif", kind: "Serif" },
  { name: "Source Serif 4", kind: "Serif" }, { name: "Libre Baskerville", kind: "Serif" }, { name: "Crimson Pro", kind: "Serif" }, { name: "EB Garamond", kind: "Serif" },
  { name: "Bitter", kind: "Serif" }, { name: "DM Serif Display", kind: "Display" }, { name: "Oswald", kind: "Display" }, { name: "Bebas Neue", kind: "Display" },
  { name: "Abril Fatface", kind: "Display" }, { name: "Archivo Black", kind: "Display" },
  { name: "JetBrains Mono", kind: "Mono" }, { name: "Fira Code", kind: "Mono" }, { name: "Roboto Mono", kind: "Mono" }, { name: "IBM Plex Mono", kind: "Mono" },
  { name: "Space Mono", kind: "Mono" }, { name: "Source Code Pro", kind: "Mono" },
  { name: "Caveat", kind: "Handwriting" }, { name: "Pacifico", kind: "Handwriting" }, { name: "Dancing Script", kind: "Handwriting" },
];

/** The weights offered everywhere a weight is chosen. */
export const FONT_WEIGHTS: { value: number; label: string }[] = [
  { value: 300, label: "Light" }, { value: 400, label: "Regular" }, { value: 500, label: "Medium" },
  { value: 600, label: "Semibold" }, { value: 700, label: "Bold" }, { value: 800, label: "Extra bold" },
];

const safe = (name: string) => /^[A-Za-z0-9 ]+$/.test(name);
const href = (names: string[]) =>
  `https://fonts.googleapis.com/css2?${names.filter(safe).map(name => `family=${name.replace(/ /g, "+")}:wght@300;400;500;600;700;800`).join("&")}&display=swap`;
const loaded = new Set<string>();

/** Add the stylesheet for these fonts once (no-op for ones already added or not in the library). */
export function loadGoogleFonts(names: string[]) {
  const fresh = names.filter(name => safe(name) && !loaded.has(name));
  if (!fresh.length || typeof document === "undefined") return;
  fresh.forEach(name => loaded.add(name));
  for (let index = 0; index < fresh.length; index += 25) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href(fresh.slice(index, index + 25));
    document.head.appendChild(link);
  }
}

export const fontStack = (name: string) => `'${name.replace(/[^A-Za-z0-9 ]/g, "")}', ui-sans-serif, system-ui, sans-serif`;
