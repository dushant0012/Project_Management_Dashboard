import type { LucideIcon } from "lucide-react";
import type { PipelineItem } from "../designer/pipelineShared";

export type PipelineStage = {
  id: number;
  name: string;
  stage_order: number;
  stage_type: string;
};

/** Everything a widget is allowed to read. Handed down by PanelHost so widgets
    never fetch on their own — one query serves the whole panel. */
export type PanelData = {
  items: PipelineItem[];
  stages: PipelineStage[];
  connectionKey: string;
};

export type WidgetSettings = Record<string, unknown>;

/** One widget as it exists in a user's panel. `uid` is per placement, so the
    same widget can be added twice with different settings. */
export type WidgetInstance = {
  uid: string;
  id: string;
  title?: string;
  settings: WidgetSettings;
};

export type PanelLayout = {
  v: 1;
  open: boolean;
  width: number;
  items: WidgetInstance[];
  /** When this copy was last written, epoch ms. Two stores hold a layout — the
      browser's and the server's — and the server one can be the stale one, so
      "which is newer" has to be a fact carried by the value itself. Optional:
      a layout saved before this existed simply reads as oldest. */
  t?: number;
};

export const PANEL_PREF_KEY = "task-tracker.panel";

export const DEFAULT_LAYOUT: PanelLayout = {
  v: 1,
  open: false,
  width: 340,
  items: [
    { uid: "w-progress", id: "progress", settings: { view: "overview" } },
    { uid: "w-chart", id: "chart", settings: { groupBy: "stage", chartType: "bar" } },
  ],
};

/* ---- settings schema ---------------------------------------------------- */

export type SettingOption = { value: string; label: string };

export type SettingField =
  | { key: string; type: "select"; label: string; options: SettingOption[]; help?: string }
  | { key: string; type: "toggle"; label: string; help?: string }
  | { key: string; type: "text"; label: string; placeholder?: string; help?: string }
  | { key: string; type: "chips"; label: string; options: SettingOption[]; help?: string }
  | { key: string; type: "links"; label: string; help?: string };

export type WidgetBodyProps = {
  settings: WidgetSettings;
  data: PanelData;
  /** Widgets that let the user change their own value write back through this. */
  onSettingsChange: (patch: WidgetSettings) => void;
};

export type WidgetCategory = "FILTERS" | "MEDIA & ASSETS" | "ACTIONS" | "DATA" | "INSIGHTS" | "NOTES";

export type RolePreset = "Designer" | "Manager";

export const ROLE_PRESETS: Record<RolePreset, WidgetInstance[]> = {
  Designer: [
    { uid: "w-date-filter", id: "date", settings: { field: "due_date", preset: "week" } },
    /* Prompt Fields used to sit here; it is no longer in the registry, so a
       preset that still named it would hand the panel a widget it cannot draw. */
    { uid: "w-sheet", id: "sheet", settings: {} },
    /* "Tools" used to sit here too; it is out of the registry now (every button
       in it was inert), so the preset points at the checklist instead. */
    { uid: "w-checklist", id: "checklist", settings: { rows: [] } },
    { uid: "w-approvals", id: "approvals", settings: {} },
  ],
  Manager: [
    { uid: "w-progress", id: "progress", settings: { view: "overview" } },
    { uid: "w-assignee", id: "assignee", settings: {} },
    { uid: "w-chart", id: "chart", settings: { groupBy: "stage", chartType: "bar" } },
  ],

};

export type WidgetDef = {
  id: string;
  label: string;
  blurb: string;
  /** Lucide icon. Deliberately not an emoji — emoji render differently on every
      OS, cannot be recoloured to match state, and read as decoration rather
      than as an affordance. */
  Icon: LucideIcon;
  category: WidgetCategory;
  /** Tailwind text-colour class, and the tint used for the icon chip. */
  accent: string;
  tint: string;
  defaults: WidgetSettings;
  fields: SettingField[];
  Body: React.FC<WidgetBodyProps>;
};

export const uid = () => `w-${Math.random().toString(36).slice(2, 9)}`;
