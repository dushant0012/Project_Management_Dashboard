const RAIL_TONES = [
  { pill: "bg-indigo-100 dark:bg-indigo-500/15", icon: "text-indigo-700 dark:text-indigo-300" },
  { pill: "bg-sky-100 dark:bg-sky-500/15", icon: "text-sky-700 dark:text-sky-300" },
  { pill: "bg-emerald-100 dark:bg-emerald-500/15", icon: "text-emerald-700 dark:text-emerald-300" },
  { pill: "bg-violet-100 dark:bg-violet-500/15", icon: "text-violet-700 dark:text-violet-300" },
  { pill: "bg-amber-100 dark:bg-amber-500/15", icon: "text-amber-700 dark:text-amber-300" },
  { pill: "bg-rose-100 dark:bg-rose-500/15", icon: "text-rose-700 dark:text-rose-300" },
  { pill: "bg-teal-100 dark:bg-teal-500/15", icon: "text-teal-700 dark:text-teal-300" },
  { pill: "bg-fuchsia-100 dark:bg-fuchsia-500/15", icon: "text-fuchsia-700 dark:text-fuchsia-300" },
];

export const toneOf = (name: string) => RAIL_TONES.find(tone => tone.pill.startsWith(`bg-${name}-`))!;

/* Workspaces keep a chosen colour, so they never change or collide. */
const WORKSPACE_TONES: Record<string, ReturnType<typeof toneOf>> = {
  "/orders": toneOf("indigo"), "/inventory": toneOf("emerald"), "/listing-workspace": toneOf("amber"), "/admin": toneOf("rose"),
  "/team-automation": toneOf("violet"), "/marketing": toneOf("fuchsia"), "/wholesale": toneOf("teal"), "/customers-support": toneOf("sky"),
};

/* Row states shared by the sidebar and the workspace panel. */
export const NAV_ROW_ACTIVE = "tdo-nav-active font-medium text-dark-text";
export const NAV_ROW_IDLE = "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text active:scale-[.98]";
export const NAV_RAIL_ACTIVE = "tdo-nav-active-rail ring-2 ring-dark-border2";

/** Stable tone for a route — same path, same colour, every session. */
export function railTone(path: string) {
  if (WORKSPACE_TONES[path]) return WORKSPACE_TONES[path];
  let hash = 0;
  for (let i = 0; i < path.length; i++) hash = (hash * 31 + path.charCodeAt(i)) >>> 0;
  return RAIL_TONES[hash % RAIL_TONES.length];
}

