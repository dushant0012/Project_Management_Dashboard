/* Tasks · Team · Activity. ("mine" is a section too, opened from the left panel's My Tasks.) */
import { Activity, Rows3, Users } from "lucide-react";

export type Section = "tasks" | "mine" | "team" | "activity";
export const SECTIONS: readonly string[] = ["tasks", "mine", "team", "activity"];

const TABS = [["tasks", "Tasks", Rows3], ["team", "Team", Users], ["activity", "Activity", Activity]] as const;

export function SectionTabs({ label, value, onChange, counts }: {
  label: string; value: Section; onChange: (section: Section) => void;
  /** The number beside a tab; a tab without one shows none. */
  counts: Partial<Record<Section, number>>;
}) {
  return (
    <div className="tm-sectabs" role="tablist" aria-label={label}>
      {TABS.map(([key, text, Icon]) => (
        <button key={key} type="button" role="tab" aria-selected={value === key} className={value === key ? "on" : ""} onClick={() => onChange(key)}>
          <Icon size={16} />{text}{counts[key] !== undefined && <span className="tm-n">{counts[key]}</span>}
        </button>
      ))}
    </div>
  );
}
