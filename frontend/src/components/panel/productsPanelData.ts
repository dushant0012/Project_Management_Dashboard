import type { PipelineItem } from "../designer/pipelineShared";
import type { PanelData } from "./types";

/* The panel's widgets all read one shape: PipelineItem. On the Task Tracker
   that shape is the board. On Products the rows are products, so they are
   projected onto the same shape here rather than teaching nineteen widgets a
   second one.

   Only fields with an honest product equivalent are filled. Anything a product
   genuinely has no answer for (a pipeline stage, a due date) is left null, so
   a widget shows "none" rather than an invented value. */

const PIPELINE_STAGES_FOR_PRODUCTS = [
  { id: 1, name: "Draft", stage_order: 1, stage_type: "work" },
  { id: 2, name: "Active", stage_order: 2, stage_type: "work" },
  { id: 3, name: "Archived", stage_order: 3, stage_type: "done" },
];

/** The store status a product is in, collapsed to one word for the widgets. */
function productStatus(p: ProductLike): string {
  const live = [p.tdo_status, p.wdo_status, p.kos_status, p.im_status]
    .map((s) => (s || "").toLowerCase())
    .filter(Boolean);
  if (live.some((s) => s === "active")) return "Active";
  if (live.some((s) => s === "draft")) return "Draft";
  if (live.length) return "Archived";
  return "Draft";
}

/** Sold-through as a 0-100 number, so progress widgets have something real. */
function sellThrough(p: ProductLike): number | null {
  const sold = Number(p.units_sold_90d ?? 0);
  const stock = Number(p.total_inventory ?? 0);
  const total = sold + stock;
  if (!total) return null;
  return Math.max(0, Math.min(100, Math.round((sold / total) * 100)));
}

type ProductLike = {
  id: number;
  style_number: string;
  vendor?: string | null;
  first_image_url?: string;
  date_created?: string | null;
  last_updated?: string | null;
  listing_notes?: string | null;
  units_sold_90d?: number | null;
  total_inventory?: number | null;
  monitoring_status?: string | null;
  frank_approval?: string | null;
  tdo_status?: string | null;
  wdo_status?: string | null;
  kos_status?: string | null;
  im_status?: string | null;
};

export function productToPanelItem(p: ProductLike): PipelineItem {
  const status = productStatus(p);
  return {
    id: p.id,
    image_url: p.first_image_url || "",
    /* Widgets label a row by image_label; on this dashboard the style number
       is the name everyone uses. */
    image_label: p.style_number,
    style: p.style_number,
    current_stage_order: status === "Active" ? 2 : status === "Archived" ? 3 : 1,
    status: status === "Archived" ? "completed" : "in_progress",
    manual_status: status,
    created_at: p.date_created || "",
    updated_at: p.last_updated ?? null,
    /* A product has no owner column, so it is honestly unassigned rather than
       borrowed from an unrelated field. */
    assigned_user: null,
    priority: null,
    progress: sellThrough(p),
    due_date: null,
    start_date: p.date_created ?? null,
    end_date: null,
    note: p.listing_notes ?? null,
    content_type: p.vendor ?? null,
  };
}

/** The whole Products view as panel data, memo-friendly. */
export function productsToPanelData(products: ProductLike[], connectionKey = ""): PanelData {
  return {
    items: products.map(productToPanelItem),
    stages: PIPELINE_STAGES_FOR_PRODUCTS,
    connectionKey,
  };
}
