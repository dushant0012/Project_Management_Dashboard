/**
 * The gold check: this screen is drawn by an official AI template that Farzan
 * approved. Only the shared templates (and the shared pop-up) render it, so a
 * page or pop-up built some other way simply has no gold check.
 */
import { Link } from "react-router-dom";

/** The templates that carry the gold check, by their names in the Dashboards list. */
// Only the template Farzan approved. The audit template is not it (yet).
export const OFFICIAL_TEMPLATES = ["AI master template"] as const;
export const isOfficialTemplate = (name: string) => (OFFICIAL_TEMPLATES as readonly string[]).includes(name);

const TIP = "Official template: built on the AI template Farzan approved. Change the template and every screen with this gold check changes with it.";

/** The gold check on its own, for a table cell or next to a name. */
export function GoldCheck({ size = 16 }: { size?: number }) {
  return (
    <span
      aria-label="Official template"
      title={TIP}
      className="inline-grid shrink-0 place-items-center rounded-full font-bold text-white shadow-sm"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.62), background: "linear-gradient(135deg,#f5d36b,#c9971c)", boxShadow: "0 0 0 1px rgba(161,118,10,.35)" }}
    >
      ✓
    </span>
  );
}

/** The gold pill: "✓ Official template", with which one. Links to where the template is changed. */
export function OfficialBadge({ template, to = "/master-template-v2", compact, iconOnly }: { template?: string; to?: string; compact?: boolean; iconOnly?: boolean }) {
  // Just the gold check: the words live in its tooltip.
  if (iconOnly) return <Link to={to} title={TIP} aria-label="Official template" className="inline-flex shrink-0 rounded-full hover:scale-110 transition-transform"><GoldCheck size={20} /></Link>;
  const body = (
    <>
      <GoldCheck size={compact ? 14 : 16} />
      <span className="font-semibold text-amber-900 dark:text-amber-200">Official template</span>
      {template && !compact && <span className="text-amber-800/80 dark:text-amber-200/70">· {template}</span>}
    </>
  );
  const cls = `inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-400/70 bg-amber-300/15 ${compact ? "px-2 py-0.5 text-[13px]" : "px-2.5 py-1 text-[13px]"} hover:bg-amber-300/25`;
  return to ? <Link to={to} className={cls} title={TIP}>{body}</Link> : <span className={cls} title={TIP}>{body}</span>;
}
