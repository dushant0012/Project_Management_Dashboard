import ColorableTable from "../table/ColorableTable";
import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type CSSProperties, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ExternalLink, MoreVertical, UserPlus } from "lucide-react";
import { styleHubPermanentLink, styleHubRequest } from "../../lib/stylehubApi";
import { ColumnPill, type HeaderTone } from "../ColumnPill";
import { StyleHubVideoThumbnail } from "../StyleHubVideo";
import { effectiveAssetName, effectiveAssetType, type StyleHubAsset as Asset, type StyleHubStyle as Style } from "../../lib/stylehubTypes";
import { styleHubMetadataApi, type StyleHubCustomColumn } from "../../lib/stylehubMetadataApi";
import { useStyleHubColumns } from "./StyleHubColumnManager";
import { AdjustableColumnsProvider, AdjustableCol, FiltersColumnsDropdown, PinnedColumnsDropdown, PinnedTableRow, FilterToolbar, ProductTableSortButton } from "../custom-pages/Filters";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import { OrdersToolbar } from "../orders/OrdersToolbar";
import { useTableControlsTarget, type TableToolbarControls } from "../table/TableControlsWorkspace";
import "../table/productTableView.css";
import { StyleHubColorCombo, StyleHubVendorCombo } from "./StyleHubOptionCombo";
import { StyleHubStoreLinks } from "./StyleHubStoreLinks";
import { StyleHubAddColumn, StyleHubCustomColumnHeader, StyleHubCustomColumnCell, STYLEHUB_COLUMNS_CHANGED } from "./StyleHubCustomColumns";

interface Row { style: Style; asset: Asset | null; key: string }
interface Column { key: string; label: string; tone: HeaderTone; width: string; pinned?: boolean; removable?: boolean; render: (row: Row) => ReactNode; header?: ReactNode }
interface Props {
  styles: Style[];
  loading: boolean;
  userKey: string;
  selectedRows: Set<string>;
  setSelectedRows: Dispatch<SetStateAction<Set<string>>>;
  canFeature: (feature: string) => boolean;
  sort: "asc" | "desc";
  onSort: () => void;
  onOpen: (style: Style, asset: Asset | null) => void;
  onPreview: (asset: Asset, rect: DOMRect) => void;
  onPreviewEnd: () => void;
  onLightbox: (asset: Asset) => void;
  onAssign: (style: Style, asset: Asset | null) => void;
  onEditStyle: (style: Style) => void;
  onSync: () => void;
  onDelete: (style: Style, asset: Asset | null) => void;
  onVendor: (style: Style, asset: Asset | null, value: string) => Promise<void>;
  onColor: (style: Style, asset: Asset, value: string) => Promise<void>;
  onCustomValue: (asset: Asset, column: StyleHubCustomColumn, value: string) => Promise<void>;
  formatDate: (date?: string) => string;
  /** Bulk-selection controls drawn on the same row as Add column / Columns. */
  toolbarStart?: ReactNode;
}

const permanentAssetLink = styleHubPermanentLink;

/** Fallback for data loaded before share links existed: open a fresh 15-minute URL. */
async function openAssetLink(asset: Asset) {
  // Open the tab inside the click so popup blockers allow it, then point it at the media.
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  let url = asset.url;
  try {
    const fresh = await styleHubRequest<{ url: string }>(`/assets/${encodeURIComponent(asset.id)}/preview`, { cacheMs: 0 });
    if (fresh.url) url = fresh.url;
  } catch { /* the stored URL is still worth trying */ }
  if (tab) tab.location.href = url;
  else window.open(url, "_blank", "noopener,noreferrer");
}

export function StyleHubAssetGrid(props: Props) {
  const { styles, selectedRows, setSelectedRows, canFeature } = props;
  const [customColumns, setCustomColumns] = useState<StyleHubCustomColumn[]>([]);
  const [columnError, setColumnError] = useState("");
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [columnVersion, setColumnVersion] = useState(0);
  const [menu, setMenu] = useState<{ row: Row; left: number; top: number } | null>(null);
  useEffect(() => {
    let active = true;
    setColumnError("");
    void styleHubMetadataApi.listColumns(columnVersion > 0).then(({ columns }) => { if (active) setCustomColumns(columns); })
      .catch(error => { if (active) setColumnError(error instanceof Error ? error.message : "Unable to load columns"); });
    return () => { active = false; };
  }, [props.userKey, columnVersion]);
  // Fields added from the asset modal are the same custom columns; reload so the sheet shows them.
  useEffect(() => {
    const reload = () => setColumnVersion(version => version + 1);
    window.addEventListener(STYLEHUB_COLUMNS_CHANGED, reload);
    return () => window.removeEventListener(STYLEHUB_COLUMNS_CHANGED, reload);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", escape);
    };
  }, [menu]);
  // A custom column sort, when set, takes over from the Created at order (same page-level scope).
  const [customSort, setCustomSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const rows = useMemo(() => styles.flatMap(style => (style.assets.length ? style.assets : [null]).map(asset => ({ style, asset, key: `${style.id}:${asset?.id || "empty"}` })))
    .sort((a, b) => {
      if (customSort) {
        const value = (row: Row) => {
          if (customSort.key === "name") return row.asset ? effectiveAssetName(row.asset, row.style.styleNo) : row.style.styleNo;
          if (customSort.key === "color") return row.asset?.color || "";
          if (customSort.key === "vendor") return row.asset?.vendor || row.style.vendor || "";
          if (customSort.key === "type") return row.asset ? effectiveAssetType(row.asset) : "";
          return row.asset?.customColumns?.[customSort.key] || "";
        };
        const left = value(a);
        const right = value(b);
        if (!left || !right) return left ? -1 : right ? 1 : 0; // blanks last either way
        const order = left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
        return customSort.dir === "asc" ? order : -order;
      }
      const left = Date.parse(a.asset?.date || "") || 0;
      const right = Date.parse(b.asset?.date || "") || 0;
      return props.sort === "asc" ? left - right : right - left;
    }), [styles, props.sort, customSort]);
  const selectAll = () => setSelectedRows(current => {
    const all = rows.length > 0 && rows.every(row => current.has(row.key));
    const next = new Set(current);
    rows.forEach(row => all ? next.delete(row.key) : next.add(row.key));
    return next;
  });
  const columns: Column[] = [
    { key: "edit", label: "Edit", tone: "indigo", width: "w-16", pinned: true,
      header: <button type="button" disabled={!canFeature("delete")} onClick={selectAll} aria-label="Select or deselect all rows on this page" className="cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-45"><ColumnPill label="Edit" tone="indigo" /></button>,
      render: row => <input type="checkbox" checked={selectedRows.has(row.key)} disabled={!canFeature("delete")} onChange={() => setSelectedRows(current => { const next = new Set(current); if (!next.delete(row.key)) next.add(row.key); return next; })} aria-label={`Select ${row.asset ? effectiveAssetName(row.asset, row.style.styleNo) : row.style.styleNo}`} className="h-4 w-4 cursor-pointer rounded border-dark-border accent-indigo-600 disabled:cursor-not-allowed" /> },
    { key: "image", label: "Image", tone: "indigo", width: "w-24",
      render: ({ style, asset }) => asset ? <div className="flex items-center justify-center gap-1.5">
        {canFeature("viewer") && (style.assets.length > 1 && permanentAssetLink(style)
          ? <a href={permanentAssetLink(style)!} target="_blank" rel="noopener noreferrer"
            title={`Open all ${style.assets.length} files of ${style.styleNo} (permanent link)`} aria-label={`Open all ${style.assets.length} images and videos of style ${style.styleNo} in a new tab`}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-indigo-700 transition-colors hover:bg-indigo-500/10 focus-visible:ring-2 focus-visible:ring-dark-accent dark:text-indigo-300">
            <ExternalLink size={13} aria-hidden="true" />
          </a>
          : <a href={permanentAssetLink(asset) || asset.url} target="_blank" rel="noopener noreferrer" onClick={event => { if (permanentAssetLink(asset)) return; event.preventDefault(); void openAssetLink(asset); }}
          title={`Open ${asset.type === "image" ? "image" : "video"} in a new tab (permanent link)`} aria-label={`Open ${asset.type === "image" ? "image" : "video"} for ${effectiveAssetName(asset, style.styleNo)} in a new tab`}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-indigo-700 transition-colors hover:bg-indigo-500/10 focus-visible:ring-2 focus-visible:ring-dark-accent dark:text-indigo-300">
          <ExternalLink size={13} aria-hidden="true" />
        </a>)}
        <div className="group/asset relative mx-auto h-11 w-9" onMouseEnter={event => props.onPreview(asset, event.currentTarget.getBoundingClientRect())} onMouseLeave={props.onPreviewEnd}>
          <button type="button" disabled={!canFeature("viewer")} onClick={() => props.onLightbox(asset)} aria-label={`Preview ${effectiveAssetName(asset, style.styleNo)}`} className="block h-11 w-9 cursor-pointer overflow-hidden rounded-md border border-dark-border bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent">
            {asset.type === "image" ? <img src={asset.thumbnailUrl || asset.url} alt={effectiveAssetName(asset, style.styleNo)} loading="lazy" decoding="async" className="h-full w-full object-cover" /> : <StyleHubVideoThumbnail src={asset.url} alt={effectiveAssetName(asset, style.styleNo)} className="h-full w-full object-cover" />}
          </button>
          <button type="button" disabled={!canFeature("assign_task")} onClick={() => props.onAssign(style, asset)} aria-label={`Assign work for ${effectiveAssetName(asset, style.styleNo)}`} className="absolute -right-2 -top-1 grid h-6 w-6 cursor-pointer place-items-center rounded-md bg-dark-bg2 text-dark-text opacity-0 shadow-sm transition-colors group-hover/asset:opacity-100 focus:opacity-100"><UserPlus size={12} /></button>
        </div>
      </div> : <span className="text-dark-text3">No media</span> },
    { key: "name", label: "Style", tone: "indigo", width: "min-w-[144px] max-w-[260px]",
      render: ({ style, asset }) => <button type="button" disabled={!canFeature(asset ? "viewer" : "add_media")} onClick={() => props.onOpen(style, asset)} title={asset ? effectiveAssetName(asset, style.styleNo) : style.styleNo} className="max-w-[260px] cursor-pointer break-words text-xs font-semibold text-indigo-700 transition-colors hover:underline dark:text-indigo-300">{asset ? effectiveAssetName(asset, style.styleNo) : style.styleNo}</button> },
    { key: "color", label: "Color", tone: "indigo", width: "min-w-[168px]",
      render: ({ style, asset }) => asset ? <StyleHubColorCombo value={asset.color || ""} colors={style.colors || []} canEdit={canFeature("edit_asset_fields")} compact onSave={value => props.onColor(style, asset, value)} /> : "—" },
    { key: "storeLinks", label: "Store link", tone: "indigo", width: "min-w-[112px]",
      render: ({ style }) => <StyleHubStoreLinks style={style} /> },
    { key: "type", label: "Type", tone: "indigo", width: "min-w-[112px]",
      render: ({ asset }) => asset ? <span className="inline-flex rounded-md bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold capitalize text-sky-700 dark:text-sky-300">{effectiveAssetType(asset)}</span> : "—" },
    { key: "vendor", label: "Vendor Name", tone: "indigo", width: "min-w-[200px]",
      render: ({ style, asset }) => <StyleHubVendorCombo styleId={style.id} value={asset?.vendor || style.vendor || ""} canEdit={canFeature("edit_vendor") && (Boolean(asset) || canFeature("save_style"))} compact onSave={value => props.onVendor(style, asset, value)} /> },
    { key: "date", label: "Created at", tone: "indigo", width: "min-w-[144px]",
      header: <button type="button" onClick={() => { setCustomSort(null); props.onSort(); }} aria-label={`Sort by created date, currently ${props.sort === "desc" ? "newest first" : "oldest first"}`} className="cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent"><ColumnPill label="Created at" tone="indigo" icon={props.sort === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />} /></button>,
      render: ({ asset }) => <span className="whitespace-nowrap text-dark-text2">{props.formatDate(asset?.date)}</span> },
    ...customColumns.map((column): Column => ({ key: column.key, label: column.label, tone: "teal", width: "w-[220px] min-w-[220px] max-w-[220px]", removable: canFeature("edit_asset_fields"),
      header: <StyleHubCustomColumnHeader column={column} canEdit={canFeature("edit_asset_fields")}
        sort={customSort?.key === column.key ? customSort.dir : null} onSort={dir => setCustomSort(dir ? { key: column.key, dir } : null)} onUpdated={updated => setCustomColumns(current => current.map(item => item.id === updated.id ? updated : item))} onArchived={() => setCustomColumns(current => current.filter(item => item.id !== column.id))} />,
      render: ({ asset }) => asset ? <StyleHubCustomColumnCell column={column} value={asset.customColumns?.[column.key] || ""} canEdit={canFeature("edit_asset_fields")} onSave={value => props.onCustomValue(asset, column, value)} /> : "—" })),
    { key: "actions", label: "Actions", tone: "slate", width: "w-16",
      render: row => <button type="button" disabled={![row.asset ? "viewer" : "add_media", "assign_task", "edit_style", "sync_shopify", "delete"].some(canFeature)} onClick={event => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); setMenu(menu?.row.key === row.key ? null : { row, left: Math.max(8, Math.min(window.innerWidth - 216, rect.right - 208)), top: Math.max(8, Math.min(window.innerHeight - 236, rect.bottom + 6)) }); }} aria-label={`Actions for ${row.asset ? effectiveAssetName(row.asset, row.style.styleNo) : row.style.styleNo}`} className="cursor-pointer rounded-md p-2 text-dark-text2 transition-colors hover:bg-dark-bg3"><MoreVertical size={16} /></button> },
  ];
  const layout = useStyleHubColumns(columns);
  const [pins, setPins] = useUserPreferenceState<string[]>("stylehub.assets.pinnedColumns", []);
  const [columnAppearance, setColumnAppearance] = useUserPreferenceState<Record<string, { emoji?: string; color?: string }>>("stylehub.assets.columnAppearance", {});
  const columnByKey = new Map(columns.map(column => [column.key, column]));
  const visibleColumns = layout.visibleColumns.map(column => columnByKey.get(column.key)!);
  const keys = visibleColumns.map(column => column.key);
  const activePins = pins.filter(key => keys.includes(key)).slice(0, 2);
  const moveColumns = (next: string[]) => { const current = [...keys]; next.forEach((key, index) => { if (current[index] === key) return; layout.move(key, current[index]); current.splice(current.indexOf(key), 1); current.splice(index, 0, key); }); };
  const controls = useTableControlsTarget("assets", "Styles");
  const toolbarControls: TableToolbarControls = {
    actions: <>
      {props.toolbarStart}
      {props.toolbarStart && <span aria-hidden className="mx-0.5 h-6 w-px bg-dark-border" />}
      {columnError && <span role="alert" className="text-xs text-rose-700 dark:text-rose-300">{columnError} <button type="button" onClick={() => setColumnVersion(value => value + 1)} className="cursor-pointer underline">Retry</button></span>}
    </>,
    columns: <FiltersColumnsDropdown config={{
        canAddColumn: canFeature("edit_asset_fields"),
        onAddColumn: () => setAddColumnOpen(true),
        columns: layout.orderedColumns.map(column => column.label),
        visibleColumns: visibleColumns.map(column => column.label),
        lockedColumns: columns.filter(column => column.pinned || activePins.includes(column.key)).map(column => column.label),
        onToggleColumn: label => { const column = columns.find(column => column.label === label); if (column) layout.toggle(column.key); },
        onShowAll: () => { layout.deletedColumns.forEach(column => layout.restore(column.key)); columns.filter(column => !layout.isVisible(column.key)).forEach(column => layout.toggle(column.key)); },
        onReset: () => { layout.reset(); setPins([]); setColumnAppearance({}); },
        onReorder: (source, target) => { const from = columns.find(column => column.label === source), to = columns.find(column => column.label === target); if (from && to && !activePins.includes(from.key) && !activePins.includes(to.key)) layout.move(from.key, to.key); },
        columnOverrides: Object.fromEntries(columns.map(column => [column.label, columnAppearance[column.key] || {}])),
        onUpdateOverride: (label, patch) => { const column = columns.find(column => column.label === label); if (column) setColumnAppearance(previous => ({ ...previous, [column.key]: { ...previous[column.key], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } })); },
        canDeleteColumn: label => !columns.find(column => column.label === label)?.pinned,
        onDeleteColumn: label => { const column = columns.find(column => column.label === label); if (column) layout.remove(column.key); },
        deletedColumns: layout.deletedColumns.map(column => column.label),
        onRestoreColumn: label => { const column = columns.find(column => column.label === label); if (column) layout.restore(column.key); },
        manageExistingColumns: {
          destinations: [{ id: "assets", label: "Images" }], destinationId: "assets", onDestinationChange: () => {},
          columns: columns.map(column => ({ key: column.key, label: column.label, disabled: column.pinned })),
          addedColumns: keys,
          onToggle: (key, added) => { if (added) layout.toggle(key); else if (layout.deletedColumns.some(column => column.key === key)) { layout.restore(key); if (!layout.isVisible(key)) layout.toggle(key); } else layout.toggle(key); },
        },
    }} />,
    pinned: <PinnedColumnsDropdown tabs={[{ value: "assets", label: "Images" }]} selectedTab="assets" columns={visibleColumns.filter(column => !["edit", "actions"].includes(column.key))} pinned={activePins} onTabChange={() => {}} onToggle={key => setPins(previous => previous.includes(key) ? previous.filter(item => item !== key) : previous.length < 2 ? [...previous, key] : previous)} onClear={() => setPins([])} />,
    csvExport: { tableIds: ["StyleHubAssetGrid-1"], filename: "stylehub-current-page.csv" },
  };
  const toolbar = controls.renderToolbar ? controls.renderToolbar(toolbarControls) : <FilterToolbar {...toolbarControls} />;
  return <AdjustableColumnsProvider scope="stylehub.assets" columns={visibleColumns.map(column => ({ key: column.key, label: column.label }))} order={keys} onOrderChange={moveColumns} locked={["edit", "actions", ...activePins]}>
    <StyleHubAddColumn hideTrigger open={addColumnOpen} onOpenChange={setAddColumnOpen} canEdit={canFeature("edit_asset_fields")} onCreated={column => setCustomColumns(current => [...current.filter(item => item.id !== column.id), column])} />
    {controls.selected && (controls.target ? createPortal(toolbar, controls.target) : controls.standalone && <OrdersToolbar>{toolbar}</OrdersToolbar>)}
    <div role="region" aria-label="Pic Bank asset table" tabIndex={0} className="relative min-h-0 w-full min-w-0 max-w-full flex-1 overflow-x-auto overflow-y-scroll overscroll-contain rounded-t-md border border-b-0 border-dark-border bg-dark-bg2 theme-scrollbar" style={{ scrollbarGutter: "stable", "--asset-table-min-width": `${112 + Math.max(0, keys.length - 1) * 160}px` } as CSSProperties}>
      <ColorableTable id="StyleHubAssetGrid-1" className="product-table-view stylehub-asset-table"><table data-fixed-columns className="w-full table-fixed border-separate border-spacing-0 text-center text-xs">
        <colgroup>{[...activePins, ...keys.filter(key => !activePins.includes(key))].map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={160} />)}</colgroup>
        <thead><PinnedTableRow columnKeys={keys} order={keys} pinned={activePins} appearance={columnAppearance}>{visibleColumns.map(column => <th key={column.key} scope="col" className="sticky top-0 z-20 border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 font-semibold">
          {column.header || (["name", "color", "vendor", "type"].includes(column.key) ? <ProductTableSortButton direction={customSort?.key === column.key ? customSort.dir : undefined} onSort={() => setCustomSort(previous => ({ key: column.key, dir: previous?.key === column.key && previous.dir === "asc" ? "desc" : "asc" }))}>{column.label}</ProductTableSortButton> : <ColumnPill label={column.label} tone={column.tone} />)}
        </th>)}</PinnedTableRow></thead>
        <tbody>{rows.map(row => <PinnedTableRow columnKeys={keys} order={keys} pinned={activePins} appearance={columnAppearance} key={row.key} aria-selected={selectedRows.has(row.key)} className={`h-[52px] transition-colors ${selectedRows.has(row.key) ? "bg-indigo-500/10" : "hover:bg-dark-bg3/50"}`}>
          {visibleColumns.map(column => <td key={column.key} className="border-b border-dark-border/50 px-2 py-2 text-center align-middle">{column.render(row)}</td>)}
        </PinnedTableRow>)}{!rows.length && <tr><td colSpan={visibleColumns.length} className="py-16 text-dark-text3">{props.loading ? "Loading Pic Bank..." : "No styles match the current search and filters."}</td></tr>}</tbody>
      </table></ColorableTable>
    </div>
    {menu && createPortal(<div role="menu" onClick={event => event.stopPropagation()} style={{ top: menu.top, left: menu.left }} className="fixed z-[13000] w-52 rounded-md border border-dark-border bg-dark-bg2 p-1.5 shadow-xl">
      {([
        ["Open Image", menu.row.asset ? "viewer" : "add_media", () => props.onOpen(menu.row.style, menu.row.asset)],
        ["Create Task", "assign_task", () => props.onAssign(menu.row.style, menu.row.asset)],
        ["Edit Style", "edit_style", () => props.onEditStyle(menu.row.style)],
        ["Sync Shopify Media", "sync_shopify", props.onSync],
        ["Delete", "delete", () => props.onDelete(menu.row.style, menu.row.asset)],
      ] as const).map(([label, feature, action]) => <button key={label} type="button" role="menuitem" disabled={!canFeature(feature)} onClick={() => { if (canFeature(feature)) action(); setMenu(null); }} className="block w-full cursor-pointer rounded-md px-3 py-2 text-left text-xs text-dark-text transition-colors hover:bg-dark-bg3 disabled:opacity-40">{label}</button>)}
    </div>, document.body)}
  </AdjustableColumnsProvider>;
}
