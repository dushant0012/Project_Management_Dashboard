/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      keyframes: {
        "slide-in": { from: { transform: "translateX(100%)" }, to: { transform: "translateX(0)" } },
      },
      animation: { "slide-in": "slide-in 0.2s ease-out" },
      colors: {
        // Tokens resolve to CSS variables defined in index.css.
        // The triple-RGB format with <alpha-value> gives Tailwind full
        // opacity-modifier support (bg-dark-bg2/50, text-dark-text/80, etc.).
        // Token names keep their `dark-*` prefix for backwards compat —
        // existing classes throughout the app keep working unchanged.
        dark: {
          bg:      "rgb(var(--bg) / <alpha-value>)",
          bg2:     "rgb(var(--bg2) / <alpha-value>)",
          bg3:     "rgb(var(--bg3) / <alpha-value>)",
          border:  "rgb(var(--border) / <alpha-value>)",
          border2: "rgb(var(--border2) / <alpha-value>)",
          text:    "rgb(var(--text) / <alpha-value>)",
          text2:   "rgb(var(--text2) / <alpha-value>)",
          text3:   "rgb(var(--text3) / <alpha-value>)",
          accent:  "rgb(var(--accent) / <alpha-value>)",
        },
      },
    },
  },
  plugins: [],
};
