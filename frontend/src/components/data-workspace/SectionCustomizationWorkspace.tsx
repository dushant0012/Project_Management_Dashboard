import { useState } from "react";
import type { ConnectionRefreshExpectation } from "../shipping-cost-control/ShippingConnectionManager";
import {
  DashboardSheetConnectionManager,
  getDashboardSheetConnectionClient,
  getShippingSheetConnectionClient,
} from "../shipping-cost-control/ShippingConnectionManager";
import { resolveSectionCustomization } from "../../features/sectionCustomizationRegistry";
import { SectionDataWorkspace } from "./SectionDataWorkspace";

export type SectionCustomizationWorkspaceProps = {
  sectionKey: string;
  mode?: "connections" | "database";
  fallbackSheetUrl?: string;
  className?: string;
  onSheetsChanged?: (expectation?: ConnectionRefreshExpectation) => void | Promise<void>;
};

/**
 * Plug-in surface shared by built-in dashboards.
 *
 * The registry selects the correct scoped Sheet adapter. Google Sheets remain
 * separate from database Sheet/API imports, while every section uses the
 * same connection manager, empty states and database workspace.
 */
export function SectionCustomizationWorkspace({ sectionKey, mode = "connections", fallbackSheetUrl = "", className = "", onSheetsChanged }: SectionCustomizationWorkspaceProps) {
  const registration = resolveSectionCustomization(sectionKey);
  const [connectionView, setConnectionView] = useState<"sheets" | "data">("sheets");
  const sheetClient = registration.sheetConnections === "shipping"
    ? getShippingSheetConnectionClient()
    : getDashboardSheetConnectionClient(registration.dashboardId);

  if (mode === "database") {
    return <div className={`h-full min-h-0 ${className}`}><SectionDataWorkspace sectionKey={registration.workspaceKey} mode="inline" /></div>;
  }

  return <div className={`space-y-3 ${className}`}>
    <div className="inline-flex rounded-xl border border-dark-border bg-dark-bg2 p-1">
      <button type="button" onClick={() => setConnectionView("sheets")} className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${connectionView === "sheets" ? "bg-dark-accent text-white" : "text-dark-text2 hover:bg-dark-bg3"}`}>Google Sheets</button>
      <button type="button" onClick={() => setConnectionView("data")} className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${connectionView === "data" ? "bg-emerald-500 text-slate-950" : "text-dark-text2 hover:bg-dark-bg3"}`}>Database / Sheet / API</button>
    </div>
    {connectionView === "sheets"
      ? <DashboardSheetConnectionManager client={sheetClient} fallbackSheetUrl={fallbackSheetUrl} onChanged={onSheetsChanged} />
      : <div className="h-[calc(100vh-250px)] min-h-[620px] overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-4"><SectionDataWorkspace sectionKey={registration.workspaceKey} mode="inline" view="connections" connectionKinds={["sheet", "api"]} /></div>}
  </div>;
}
