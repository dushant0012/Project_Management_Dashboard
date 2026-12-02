import { useCallback, useEffect, useState } from "react";
import { Database, Loader2, RefreshCw } from "lucide-react";
import { api } from "../../lib/api";
import { CustomPageRenderer } from "../../pages/CustomPageRenderer";

export type DataWorkspaceColumn = {
  name: string;
  type: "text" | "number" | "date" | "url" | "boolean";
  required?: boolean;
  filterable?: boolean;
};

export type DataWorkspaceHostProps = {
  workspaceKey: string;
  title: string;
  columns: DataWorkspaceColumn[];
  connectionOnly?: boolean;
  connectionKinds?: Array<"sheet" | "api" | "webhook">;
};

const workspaceTitle = (workspaceKey: string, title: string) => `[Workspace:${workspaceKey}] ${title}`;
const pendingWorkspaceIds = new Map<string, Promise<string>>();

export function ensureDataWorkspace(workspaceKey: string, title: string, columns: DataWorkspaceColumn[]) {
  const cached = pendingWorkspaceIds.get(workspaceKey);
  if (cached) return cached;
  const request = (async () => {
    const canonicalTitle = workspaceTitle(workspaceKey, title);
    const pages = await api.customPages.list();
    const workspaceMarker = `[Workspace:${workspaceKey}]`;
    const existing = pages.find(page => page.source_type === "database" && (page.title === workspaceMarker || page.title.startsWith(`${workspaceMarker} `)));
    if (existing) return existing.id;
    const created = await api.customPages.create({
      title: canonicalTitle,
      icon: "Database",
      source_type: "database",
      database_config: {
        columns: columns.map(column => ({ ...column, required: column.required ?? false, filterable: column.filterable ?? true })),
        default_filters: {},
      },
      tools_config: { search: true, filter: true, table: true, columns: true, sorting: true, pagination: true },
    });
    return created.id;
  })();
  pendingWorkspaceIds.set(workspaceKey, request);
  request.catch(() => pendingWorkspaceIds.delete(workspaceKey));
  return request;
}

/**
 * Reusable database workspace host.
 *
 * It provisions one database-backed Custom Page dataset, then renders the same
 * table, connections, columns, filters, row modal and tool system used by
 * standalone Custom Pages. Other dashboard sections can opt in with only a
 * stable key, title and initial schema.
 */
export function DataWorkspaceHost({ workspaceKey, title, columns, connectionOnly = false, connectionKinds }: DataWorkspaceHostProps) {
  const [pageId, setPageId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const provision = useCallback(async () => {
    setLoading(true); setError("");
    try {
      setPageId(await ensureDataWorkspace(workspaceKey, title, columns));
    } catch (reason: any) {
      setError(reason?.message || "Could not prepare this database workspace.");
    } finally { setLoading(false); }
  }, [columns, title, workspaceKey]);

  useEffect(() => { void provision(); }, [provision]);

  if (loading) return <div className="flex min-h-64 items-center justify-center rounded-lg border border-slate-200 bg-white text-xs text-slate-500 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3"><Loader2 size={16} className="mr-2 animate-spin" />Preparing database workspace…</div>;
  if (error) return <div className="flex min-h-64 flex-col items-center justify-center rounded-lg border border-red-200 bg-red-50 p-6 text-center dark:border-red-500/25 dark:bg-red-500/10"><Database size={22} className="text-red-500" /><div className="mt-2 text-xs font-bold text-red-700 dark:text-red-300">Database workspace unavailable</div><p className="mt-1 max-w-md text-[10px] text-red-600/80 dark:text-red-300/70">{error}</p><button type="button" onClick={() => void provision()} className="btn-secondary mt-3 h-8 text-[10px]"><RefreshCw size={11} />Retry</button></div>;
  return <CustomPageRenderer pageId={pageId} embedded titleOverride={title} connectionOnly={connectionOnly} connectionKinds={connectionKinds} />;
}
