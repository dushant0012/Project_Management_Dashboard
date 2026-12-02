// Pick Desk API client. The shared `request()` helper keeps only a message, but
// Pick Desk errors carry {code, message, field?} plus extras (`current` on a
// stale save, `stale_ids` on a bulk action), so this client keeps the full body.

export type Section = "warehouse" | "sale" | "wholesale" | "pickup";
export type Status = "open" | "picked" | "oos" | "hold" | "conf" | "done";
export type StatusFilter = "unfinished" | "all" | "oos" | "conf" | "hold";

export type PickLine = {
  id: string; store: string; section: Section; section_source: "rule" | "person";
  sku: string; style: string; color: string; size: string; order_ref: string; is_exchange: boolean;
  channel: string; qty: number; rack: string; rack_source: "typed" | "sku" | "memory" | "import" | null;
  status: Status; status_label: string; finished: boolean; notes: string; vendor_conf: string; vendor_code: string;
  pick_date: string; removed_after_pick: boolean; is_closeout: boolean; age_days?: number;
  version: number; archived_at: string | null; created_at: string; updated_at: string;
};

export type SectionSummary = { open: number; total: number; finished: number; oos: number; confirmed: number; exchange: number; closeout: number };
export type Summary = Record<Section, SectionSummary>;
export type LineEvent = { id: number; line_id: string; actor: string; action: string; field: string | null; old_value: string | null; new_value: string | null; at: string };
export type PickLineContent = Partial<Record<"subtasks" | "files" | "tags", Record<string, unknown>>>;
export type Me = { user_id: number; picker: boolean; lead: boolean; owner: boolean };
export type PickDeskSettings = { sale_style_prefixes: string[]; style_overrides: string[]; channels: string[]; sections: Section[]; statuses: Record<Section, Record<string, string>>; today: string };
export type LinePreview = {
  section: Section; section_source: string; style: string; color: string; size: string; rack: string;
  rack_source: string | null; is_closeout: boolean; is_exchange: boolean; vendor_code: string; duplicate_of: string | null;
};
export type NewLine = { sku: string; order: string; channel?: string; qty?: number | string | null; rack?: string; section?: string | null; notes?: string; force_duplicate?: boolean; reason?: string };

export type ImportColumnMap = { blocks: Record<string, number>[] };
export type ImportCounts = {
  read: number; added: number; duplicates: number; no_sku: number; invalid: number; fulfilled: number; finished: number;
  rack_memory: number; sections: Record<Section, number>;
};
export type ImportRow = {
  row: number; result: "add" | "duplicate" | "no_sku" | "invalid" | "fulfilled" | "finished"; sku: string; order: string; error: string;
  channel: string; qty: number | null; rack: string; rack_source: string | null; section: Section | null; is_closeout: boolean; is_exchange: boolean;
};
export type ImportPreview = {
  format: string; format_label: string; has_header: boolean; headers: string[]; width: number; column_map: ImportColumnMap;
  blocks_found: number; counts: ImportCounts; rows: ImportRow[]; problems: { row: number; sku: string; message: string }[]; message: string | null;
};
export type ImportRequest = {
  kind: "csv" | "paste"; file_name?: string; content_b64?: string; text?: string; column_map?: ImportColumnMap | null;
  default_channel?: string; force_section?: Section | null; expected?: Partial<ImportCounts> | null;
};
export type ImportBatch = { id: string; kind: string; file_name: string | null; detected_format: string | null; rows_read: number; rows_added: number; created_at: string };
export type ImportResult = { batch: ImportBatch; counts: ImportCounts; format_label: string };

export type SheetLine = {
  id: string; section: Section; sku: string; style: string; qty: number; order_ref: string; is_exchange: boolean; is_closeout: boolean;
  rack: string; vendor_code: string; channel: string; vendor_conf: string; finished: boolean; status_label: string; removed_after_pick: boolean;
};
export type SheetGroup = { key: string; label: string; section: Section | null; lines: SheetLine[] };
export type Sheet = {
  title: string; date: string; group: "section" | "order"; section: Section | null; order_ref: string | null; include_finished: boolean;
  line_count: number; order_count: number; groups: SheetGroup[];
};
export type SheetRequest = { section?: Section | ""; group?: "section" | "order"; order_ref?: string; include_finished?: boolean };

export type IngestStoreCode = "tdo" | "wdo" | "kos" | "ia";
export type IngestStore = {
  store: IngestStoreCode; name: string; domain: string; enabled: boolean; since: string | null;
  ready: { credentials?: boolean; token?: boolean; webhook_secret?: boolean };
  last_webhook_at: string | null; queue_pending: number; queue_failed: number;
  last_backstop: OrderCheckRun | null;
  check_in_progress?: OrderCheckRun | null;
  shopify_linked_lines?: number;
  backstop_changed_24h: number; alert: boolean;
};
export type OrderCheckRun = {
  started_at: string; finished_at: string | null; orders_seen: number; lines_changed: number; error: string | null;
  orders_fetched: number; orders_total: number | null; lines_created: number | null; lines_linked: number | null;
};
export type BackstopResult = { store: string; skipped?: string; orders_seen?: number; lines_changed?: number; lines_created?: number; lines_linked?: number; error?: string | null };
export type RegisterResult = { callback: string; created: string[]; existing: string[]; errors: { topic: string; message: string }[] };

export type MigrationCounts = {
  closeout_styles: number; closeout_rows: number; rack_memory_styles: number; rack_rows: number; lines_to_create: number; by_section: Record<Section, number>;
  pick_list_rows: number; pickups_rows: number; combined: number; already_loaded: number; done_skipped: number; dividers: number; blank_rows: number;
  no_sku: number; invalid: number; unmatched: number; incomplete_loadable: number; incomplete_loaded: number;
};
export type MigrationRow = {
  tab: string; block: string; sheet_row: number; sku: string; order: string; channel: string; rack: string; notes_or_status: string;
  result: string; detail: string; pick_desk_line_id: string; pick_desk_section: string;
};
export type MigrationReport = {
  warnings: string[]; unknown_pickup_statuses: { row: number; sku: string; status: string }[]; racks_skipped_not_a_number: number; sheet_date: string | null;
  closeouts: { rows: number; styles: number; colors_merged: number; deleted: number; conflicting_prices: { style: string; field: string; values: number[] }[]; unreadable_prices: { row: number; style: string; field: string; value: string }[] };
  pick_list: { blocks: string[] };
};
export type MigrationPlan = { counts: MigrationCounts; report: MigrationReport; rows: MigrationRow[] };
export type MigrationLoad = MigrationPlan & { batch: ImportBatch; closeouts: { added: number; updated: number; skipped_blank: number }; rack_memory: { styles: number; skipped: number } };
export type MigrationSource = { sheet_url?: string; xlsx_b64?: string };
export type MigrationStatus = { sheet_url: string; loads: { id: string; created_at: string; created_by: string; rows_added: number; undone_at: string | null }[] };

export class PickDeskError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  readonly body: Record<string, any>;
  constructor(status: number, body: Record<string, any>) {
    super(String(body.message || "Something went wrong. Try again."));
    this.name = "PickDeskError";
    this.status = status;
    this.code = String(body.code || "error");
    this.field = body.field;
    this.body = body;
  }
  get current(): PickLine | undefined { return this.body.current; }
  get staleIds(): string[] { return this.body.stale_ids || []; }
}

const token = () => { try { return localStorage.getItem("tdo_token"); } catch { return null; } };

async function call<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const t = token();
  if (t) headers.Authorization = `Bearer ${t}`;
  let res: Response;
  try {
    res = await fetch(`/api/pick-desk${path}`, {
      method: init.method || "GET", headers, signal: init.signal,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (error) {
    if ((error as Error)?.name === "AbortError") throw error;
    throw new PickDeskError(0, { code: "network", message: "Cannot reach the server. Check your connection and try again." });
  }
  if (res.ok) return res.json() as Promise<T>;
  const raw = await res.json().catch(() => ({} as Record<string, any>));
  // Permission errors arrive as {detail: {code, message}}; validation errors as {detail: [...]}.
  const body = raw?.detail && typeof raw.detail === "object" && !Array.isArray(raw.detail) ? raw.detail
    : typeof raw?.detail === "string" ? { code: "error", message: raw.detail }
      : Array.isArray(raw?.detail) ? { code: "invalid", message: "Check the values and try again." }
        : raw;
  throw new PickDeskError(res.status, body);
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export const pickDeskApi = {
  me: () => call<Me>("/me"),
  settings: () => call<PickDeskSettings>("/settings"),
  summary: () => call<{ sections: Summary; today: string }>("/pick-lines/summary"),
  /** Loads every page (500 each) for the status filter; other filters apply in the browser. */
  async listAll(status: StatusFilter, signal?: AbortSignal): Promise<{ lines: PickLine[]; today: string }> {
    const lines: PickLine[] = [];
    let cursor: string | null | undefined;
    let today = "";
    for (let page = 0; page < 20; page += 1) {
      const out: { lines: PickLine[]; next_cursor: string | null; today: string } =
        await call(`/pick-lines${qs({ status, cursor, limit: 500 })}`, { signal });
      lines.push(...out.lines);
      today = out.today;
      cursor = out.next_cursor;
      if (!cursor) break;
    }
    return { lines, today };
  },
  preview: (body: NewLine) => call<LinePreview>("/pick-lines/preview", { method: "POST", body }),
  add: (body: NewLine) => call<{ line: PickLine; filled_count: number }>("/pick-lines", { method: "POST", body }),
  patch: (id: string, version: number, changes: Partial<Pick<PickLine, "status" | "notes" | "rack" | "qty" | "section">>) =>
    call<{ line: PickLine; filled_count: number }>(`/pick-lines/${id}`, { method: "PATCH", body: { version, ...changes } }),
  bulk: (items: { id: string; version: number }[], action: "picked" | "oos" | "move" | "archive", section?: Section) =>
    call<{ lines: PickLine[]; count: number }>("/pick-lines/bulk", { method: "POST", body: { items, action, section } }),
  archive: (id: string, version: number) => call<{ line: PickLine }>(`/pick-lines/${id}?version=${version}`, { method: "DELETE" }),
  restore: (id: string) => call<{ line: PickLine }>(`/pick-lines/${id}/restore`, { method: "POST" }),
  events: (id: string) => call<{ events: LineEvent[] }>(`/pick-lines/${id}/events`),
  lineContent: (id: string) => call<{ items: PickLineContent }>(`/pick-lines/${encodeURIComponent(id)}/content`),
  saveLineContent: (id: string, items: PickLineContent) => call<{ ok: boolean }>(`/pick-lines/${encodeURIComponent(id)}/content`, { method: "PUT", body: { items } }),
  orderLines: (orderRef: string) => call<{ lines: PickLine[] }>(`/orders/${encodeURIComponent(orderRef)}/lines`),
  previewImport: (body: ImportRequest, signal?: AbortSignal) => call<ImportPreview>("/imports/preview", { method: "POST", body, signal }),
  commitImport: (body: ImportRequest) => call<ImportResult>("/imports", { method: "POST", body }),
  pickSheet: (p: SheetRequest, signal?: AbortSignal) => call<Sheet>(`/pick-sheet${qs({
    section: p.section || undefined, group: p.group, order_ref: p.order_ref, include_finished: p.include_finished ? "true" : undefined })}`, { signal }),
  /** Call when a person prints: writes one 'printed' audit row per line on the paper. */
  markPrinted: (line_ids: string[], title: string) => call<{ logged: number }>("/pick-sheet/printed", { method: "POST", body: { line_ids, title } }),
  ingest: () => call<{ stores: IngestStore[] }>("/ingest"),
  enableIngestStores: (stores: IngestStoreCode[]) => call<{ stores: { store: IngestStoreCode; enabled: boolean; changed: boolean }[] }>("/ingest", { method: "PUT", body: { stores } }),
  setIngest: (store: IngestStoreCode, enabled: boolean) => call<{ store: string; enabled: boolean; changed: boolean }>(`/ingest/${store}`, { method: "PUT", body: { enabled } }),
  registerWebhooks: (store: IngestStoreCode, base_url: string) => call<RegisterResult>(`/ingest/${store}/register-webhooks`, { method: "POST", body: { base_url } }),
  checkIngestNow: (store: IngestStoreCode) => call<BackstopResult>(`/ingest/${store}/check-now`, { method: "POST" }),
  migrationStatus: () => call<MigrationStatus>("/migration/sheet"),
  planSheet: (src: MigrationSource) => call<MigrationPlan>("/migration/sheet/plan", { method: "POST", body: src }),
  loadSheet: (src: MigrationSource, expected: Partial<MigrationCounts>, allowIncomplete = false) => call<MigrationLoad>("/migration/sheet/load", { method: "POST", body: { ...src, expected, allow_incomplete: allowIncomplete } }),
  undoImport: (id: string) => call<{ lines_removed: number }>(`/imports/${id}/undo`, { method: "POST" }),
};

/** File contents as base64 for the import request (the server decodes UTF-8 or Windows-1252). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.readAsDataURL(file);
  });
}

/** Server-sent events. EventSource cannot set headers, so the login token goes in ?token=. */
export function openPickDeskStream(): EventSource {
  const t = token();
  return new EventSource(`/api/pick-desk/stream${t ? `?token=${encodeURIComponent(t)}` : ""}`);
}

/** Save text as a file in the browser (used for the parity report). */
export function saveTextFile(name: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob(["\uFEFF", text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The parity report of a finished load, from the server. */
export async function downloadMigrationReport(batchId: string) {
  const t = token();
  const res = await fetch(`/api/pick-desk/migration/sheet/${batchId}/report.csv`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
  if (!res.ok) throw new Error("The parity report could not be downloaded.");
  saveTextFile(`pick-desk-parity-${batchId.slice(0, 8)}.csv`, await res.text());
}

const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** The same columns as the server's report, made in the browser from a check (before anything is loaded). */
export function migrationRowsToCsv(rows: MigrationRow[]): string {
  const cols: (keyof MigrationRow)[] = ["tab", "block", "sheet_row", "sku", "order", "channel", "rack", "notes_or_status", "result", "detail", "pick_desk_line_id", "pick_desk_section"];
  return [cols.join(","), ...rows.map(r => cols.map(c => csvCell(r[c])).join(","))].join("\n");
}
