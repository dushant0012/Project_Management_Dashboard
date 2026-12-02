import { ExternalLink } from "lucide-react";
import type { StyleHubStyle } from "../../lib/stylehubTypes";

export function StyleHubStoreLinks({ style }: { style: StyleHubStyle }) {
  const links = (style.storeLinks || []).filter(link => {
    try {
      const url = new URL(link.url);
      return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  });
  const link = links.find(link => link.store.trim().toUpperCase() === "TDO") || links[0];
  if (!link) return <span className="text-dark-text3" title="No store link available">—</span>;
  return <a href={link.url} target="_blank" rel="noopener noreferrer"
      aria-label={`Open ${style.styleNo} on ${link.store} (new tab)`} title={`Open ${style.styleNo} on ${link.store}`}
      className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/80 px-2 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25">
      {link.store}<ExternalLink size={11} aria-hidden="true" />
    </a>;
}
