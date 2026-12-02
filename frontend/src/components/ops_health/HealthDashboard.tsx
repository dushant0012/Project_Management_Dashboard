/*
 * Inventory Health, Customer Service Health, Product Listings Health and Returns Health: reads
 * the page from the server (backend/services/ops_health works out every rule) and draws it in
 * the shared Audit layout (HealthHub). The bots do the work; what people add here (subtasks, their
 * own names for items, items from a column's +) is kept on the dashboard: see hubExtras.
 */
import { useMemo, useState, type ReactNode } from "react";
import { request } from "../../lib/api";
import { useGetOpsHealthQuery, useRefreshOpsHealthMutation } from "../../store/merchandisingApi";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import { PageLoadError } from "../ui/PageLoader";
import { calendarDateFilters, TemplateDateControls } from "../custom-pages/Filters";
import HealthHub, { type HubModel } from "./HealthHub";
import { useHubExtras } from "./hubExtras";
import type { HealthPage, OpsHealthKind } from "../../types/opsHealth";

const POLL_MS = 5 * 60_000; // the owner's pages refreshed every 5 minutes
// What a card's tag holds on each page, and what the sheet calls its main rules.
const TAG_LABEL: Record<OpsHealthKind, string> = { inventory: "Vendor", "customer-service": "Store", listings: "Vendor", returns: "Store", oos: "Store", images: "Vendor", "order-shipping": "Owner", "order-shipping-requests": "Owner", "order-shipping-exceptions": "Owner", "order-shipping-vchecks": "Owner", "order-shipping-vendors": "Owner", "order-shipping-runs": "Owner", "order-shipping-ignore": "Owner" };
const CORE_AREA: Record<OpsHealthKind, string> = { inventory: "Vendors", "customer-service": "Cases", listings: "Listings", returns: "Returns", oos: "Out of stock", images: "Styles", "order-shipping": "Orders", "order-shipping-requests": "Rows", "order-shipping-exceptions": "Rows", "order-shipping-vchecks": "Rows", "order-shipping-vendors": "Rows", "order-shipping-runs": "Rows", "order-shipping-ignore": "Rows" };
const AREA: Record<string, string> = { system: "System", bot: "Bots", run: "Bot runs", case: "Cases", issue: "Issues" };

function errorText(error: unknown) {
  const data = (error as { data?: { detail?: unknown } } | undefined)?.data;
  return typeof data?.detail === "string" ? data.detail : undefined;
}

function toHubModel(page: HealthPage, kind: OpsHealthKind): HubModel {
  return {
    overall: page.overall, headline: page.headline, summary: page.summary, nums: page.nums, bots: page.bots,
    sheetHeads: page.sheet_heads?.length ? page.sheet_heads : undefined,
    sheetOptions: page.sheet_options && Object.keys(page.sheet_options).length ? page.sheet_options : undefined,
    columns: page.columns.map(({ key, title, hint, ok, tone }) => ({ key, title, hint, ok, tone })),
    items: page.columns.flatMap(column => column.cards.map(card => ({ ...card, column: column.key }))),
    checks: page.checks.map(check => ({
      id: check.id, name: check.name, status: check.status, value: check.label, limit: `${check.flag_at}${check.unit}`,
      area: AREA[check.kind] ?? CORE_AREA[kind], todo: check.todo, detail: check.detail,
    })),
    sections: page.sections?.length ? page.sections : page.footer.length ? [{ title: page.footer_summary || "On the sheet", chips: page.footer.map(item => ({ text: `${item.name} · ${item.status}`, tone: item.tone })) }] : [],
    checksNote: page.footer_summary,
  };
}

export default function HealthDashboard({ kind, dataKind, skeletonKey, title, sheetName, embedded = false, headerActions, facets, nestedUnder, categoriesInPanel, sheetEdit = false }: {
  /** The Sheet view's cells are editable and saved to the sheet (and rows can be added) through `/ops-health/<kind>/cell` and `/rows`. */
  sheetEdit?: boolean;
  nestedUnder?: string;
  categoriesInPanel?: boolean;
  /** Dropdowns built from each card's `facets` (Store, Type, Owner…). */
  facets?: string[];
  kind: OpsHealthKind;
  /** Read the page from this source instead (Order Shipping's example data); the page keeps `kind` for its audit items and subtasks. */
  dataKind?: string;
  headerActions?: ReactNode;
  skeletonKey: string;
  title: string;
  sheetName: string;
  /** Inside a page that already pads its tabs (Returns), so the hub adds none of its own. */
  embedded?: boolean;
}) {
  const { data, error, isFetching, refetch } = useGetOpsHealthQuery((dataKind ?? kind) as OpsHealthKind, { pollingInterval: POLL_MS, skipPollingIfUnfocused: true, refetchOnFocus: true });
  const [refresh, { isLoading: refreshing, error: refreshError, reset }] = useRefreshOpsHealthMutation();
  const [activityRange, setActivityRange] = useState<{ start: string; end: string }>();
  const activity = kind === "inventory" ? data?.inventory_activity : undefined;
  const start = activityRange?.start ?? activity?.today ?? "";
  const end = activityRange?.end ?? activity?.today ?? "";
  const dates = activity && calendarDateFilters(start, end, (from, to) => setActivityRange({ start: from, end: to }), { today: activity.today, allowAll: true });
  // Subtasks, the team's names for items and the items they added: the same on every health page.
  const { subtasks, apply } = useHubExtras(kind);
  const model = useMemo(() => {
    if (!data) return null;
    const hub = toHubModel(data, kind);
    if (activity && (start !== activity.today || end !== activity.today)) {
      let files = 0;
      let succeeded = 0;
      let skusChanged = 0;
      for (const [day, totals] of Object.entries(activity.by_day)) {
        if ((start && day < start) || (end && day > end)) continue;
        files += totals.files;
        succeeded += totals.succeeded;
        skusChanged += totals.skus_changed;
      }
      hub.nums = [
        { value: String(files), label: start || end ? "files in range" : "files logged" },
        { value: String(succeeded), label: "succeeded" },
        { value: String(files - succeeded), label: "failed / partial" },
        { value: skusChanged.toLocaleString("en-US"), label: "SKUs changed" },
        ...hub.nums.slice(4),
      ];
    }
    return apply(hub);
  }, [data, kind, apply, activity, start, end]);
  const afterWrite = () => { void refresh((dataKind ?? kind) as OpsHealthKind); };
  const fail = (e: unknown) => (e instanceof Error ? e.message : "Couldn't save");
  const editCell = async (item: { id: string; cells?: string[] }, header: string, value: string) => {
    try {
      const row = Number(item.id.split(":")[1]);
      // The first column holds the row's ID; sent so a row that moved in the sheet is refused, not overwritten.
      await request(`/ops-health/${kind}/cell`, { method: "PATCH", body: JSON.stringify({ row, header, value, expected_key: kind === "order-shipping-runs" ? "" : item.cells?.[0] ?? "" }) });
      afterWrite();
      return null;
    } catch (e) { return fail(e); }
  };
  const addRow = async (values?: Record<string, string>) => {
    try { await request(`/ops-health/${kind}/rows`, { method: "POST", body: JSON.stringify({ values: values ?? {} }) }); afterWrite(); return null; }
    catch (e) { return fail(e); }
  };
  const failed = Boolean(error) && !data;
  const warning = data?.warning || (refreshError ? `Couldn't refresh (${errorText(refreshError) || "no answer from the server"}). Showing the last data loaded.` : null);
  return (
    <PageLoadingBoundary scope="page" skeletonKey={skeletonKey} name={title} loading={!data && !error} error={failed}>
      {failed ? <PageLoadError name={title} message={errorText(error)} onRetry={() => void refetch()} retrying={isFetching} />
        : data && model ? <HealthHub kind={kind} title={title} model={model} sheet={{ name: sheetName }} fetchedAt={data.fetched_at}
          tagLabel={TAG_LABEL[kind]} refreshing={refreshing} onRefresh={() => { reset(); void refresh((dataKind ?? kind) as OpsHealthKind); }} warning={warning} embedded={embedded}
          headerActions={<>{headerActions}{dates && <TemplateDateControls {...dates} dateRange={{ ...dates.dateRange, presetsInCalendar: true }} />}</>}
          subtasks={subtasks} facets={facets} nestedUnder={nestedUnder} categoriesInPanel={categoriesInPanel}
          onEditCell={sheetEdit ? editCell : undefined} onAddRow={sheetEdit ? addRow : undefined} /> : null}
    </PageLoadingBoundary>
  );
}
