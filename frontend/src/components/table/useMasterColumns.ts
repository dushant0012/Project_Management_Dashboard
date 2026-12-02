import { useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import { masterLinkedPage, useMasterLook } from "../../lib/masterShared";
import { usePanelColumns, type PanelCustomColumn } from "../panelColumns/usePanelColumns";
import { useMasterTableFilters } from "./MasterTableFilters";

/** Sections for Master-linked routes that are not dashboard catalog entries. */
const ROUTE_SECTIONS: Record<string, string> = { "/inventory/oos": "product_errors", "/inventory/wholesale-oos": "w_list", "/orders/chargeback-risk": "chargeback_risk", "/bot-management": "bot_management" };
const NO_COLUMNS: PanelCustomColumn[] = [];

function currentUserId(): string | null {
  try { const user = JSON.parse(localStorage.getItem("tdo_user") || "null"); return user?.id != null ? String(user.id) : null; } catch { return null; }
}

/** Short, stable key part for a table id (the backend allows 60 characters). */
function tableSlug(id: string) {
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (slug.length <= 56) return slug;
  let hash = 0;
  for (let index = 0; index < slug.length; index += 1) hash = (hash * 31 + slug.charCodeAt(index)) >>> 0;
  return `${slug.slice(0, 46)}_${hash.toString(36)}`;
}

/**
 * Columns, filters and pills added on Master Template, for one table on a Master-linked page.
 * Each table keeps its own values. Returns no columns on pages that are not linked to the Master.
 */
export function useMasterColumns(tableId: string, { skip = false }: { skip?: boolean } = {}) {
  const location = useLocation();
  const { dashboards } = useDashboardMenu();
  const look = useMasterLook();
  const linkedPage = masterLinkedPage(location.pathname, location.search);
  const section = !skip && linkedPage && !look?.excludedPages?.includes(linkedPage.path)
    ? ROUTE_SECTIONS[location.pathname]
      || (location.pathname.startsWith("/custom-sheet") || location.pathname.startsWith("/custom-page") ? "custom_pages" : null)
      || [...dashboards].sort((a, b) => b.path.length - a.path.length).find(item => { const base = item.path.split("/:")[0]; return item.section && (location.pathname === base || location.pathname.startsWith(`${base}/`)); })?.section
      || null
    : null;
  const panelKey = section ? `${section}.mt_${tableSlug(tableId)}` : "";
  const store = usePanelColumns(panelKey || "none", currentUserId(), Boolean(panelKey));
  const columns = useMemo(() => { const list = panelKey ? store.state.columns.filter(column => column.inherited) : []; return list.length ? list : NO_COLUMNS; }, [panelKey, store.state.columns]);
  const filter = useMasterTableFilters(columns, store.state.values);
  return { columns, values: store.state.values, canEdit: store.canEdit, setValue: store.setValue, setOptions: store.setOptions, filter };
}
