import ColorableTable from "./table/ColorableTable";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import BodySkeleton from "./loading/BodySkeleton";
import { Clock } from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ExternalLink, FileUp, Plus, Search, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import type { WorkflowItem } from "../pages/ViktorLogsPage";
import { buildInvoiceMatrixRows, isInvoiceQuantity, isNonNegativeInvoiceAmount, type InvoiceMatrixRow } from "./viktor/invoiceValues";
import { isRetryableError, isTerminalExecution, processOutputHref } from "./viktor/processTracking";

type StoreProfile = { key: string; name: string; logo_title: string; address: string; contact: string; terms: string; active: boolean };
type TemplateField = { key: string; label: string; type: "text" | "email" | "date" | "number" | "textarea"; placeholder?: string; required?: boolean; section?: string };
type TemplateItemColumn = { key: "title" | "sku" | "style" | "color" | "size" | "quantity" | "price" | "amount"; label: string };
type TemplateSchema = { title: string; subtitle?: string; fields: TemplateField[]; show_standard_fields?: boolean; show_addresses?: boolean; address_labels?: string[]; show_items?: boolean; items_title?: string; item_columns?: TemplateItemColumn[]; allow_item_changes?: boolean; show_charges?: boolean; show_notes?: boolean; show_totals?: boolean; total_label?: string; theme?: { color?: string; accent?: string } };
type TemplateProfile = { key: string; name: string; description: string; active: boolean; editor_type?: "matrix" | "line_item"; layout?: string; schema?: TemplateSchema; custom?: boolean };
type Address = { name?: string; company?: string; address1?: string; address2?: string; city?: string; province?: string; province_code?: string; zip?: string; country?: string; phone?: string };
type LineItem = { id?: string | number; title: string; sku: string; style: string; color: string; size: string; quantity: number; price: string };
type MatrixRow = InvoiceMatrixRow;
type ShopifyOrder = {
  id: string | number; name: string; created_at?: string; currency?: string; email?: string; phone?: string; note?: string;
  subtotal_price?: string; total_discounts?: string; total_tax?: string; total_price?: string;
  billing_address?: Address; shipping_address?: Address;
  line_items?: Array<{ id?: string | number; title?: string; sku?: string; variant_title?: string; quantity?: number; price?: string }>;
  shipping_lines?: Array<{ title?: string; price?: string }>;
};

const LETTER_SIZES = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL"];
const NUMBER_SIZES = ["0", "2", "4", "6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "26"];
const MATRIX_SIZES = [...LETTER_SIZES, ...NUMBER_SIZES];
const splitVariant = (sku = "", variant = "") => {
  const parts = sku.split("-").map((v) => v.trim()).filter(Boolean);
  const optionParts = variant.split("/").map((v) => v.trim()).filter(Boolean);
  return { style: parts[0] || "", color: parts[1] || optionParts[0] || "", size: parts[2] || optionParts[1] || "" };
};

function AddressFields({ title, value, onChange, accent = false }: { title: string; value: Address; onChange: (value: Address) => void; accent?: boolean }) {
  const field = (key: keyof Address, label: string) => (
    <label className="grid grid-cols-[118px_1fr] items-center border-t border-slate-200 px-4 py-2 first:border-t-0">
      <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</span>
      <input value={value[key] || ""} onChange={(e) => onChange({ ...value, [key]: e.target.value })} className="min-w-0 border-0 bg-transparent px-1 py-1 text-sm text-slate-950 outline-none placeholder:text-slate-300 focus:bg-slate-50" />
    </label>
  );
  return <div className={`border bg-white ${accent ? "border-teal-500 border-t-4" : "border-slate-300"}`}>
    <h4 className={`px-4 py-3 text-sm font-black uppercase tracking-[0.12em] ${accent ? "bg-teal-50 text-teal-800" : "bg-slate-100 text-slate-900"}`}>{title}</h4>
    <div>{field("name", "Name")}{field("company", "Company")}{field("address1", "Address")}{field("address2", "Address 2")}{field("city", "City")}{field("province", "State / Province")}{field("zip", "Postal code")}{field("country", "Country")}{field("phone", "Phone")}</div>
  </div>;
}

function MatrixEditor({ rows, onChange }: { rows: MatrixRow[]; onChange: (rows: MatrixRow[]) => void }) {
  const update = (index: number, patch: Partial<MatrixRow>) => onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row));
  const setQuantity = (index: number, size: string, quantity: number) => update(index, { quantities: { ...rows[index].quantities, [size]: Math.max(0, quantity || 0) } });
  const additionalSizes = [...new Set(rows.flatMap(row => Object.keys(row.quantities)))].filter(size => !MATRIX_SIZES.includes(size));
  const renderTable = (sizes: string[], title: string) => <div className="mb-6 overflow-x-auto">
    <h4 className="mb-2 text-[11px] font-black uppercase tracking-[0.16em] text-slate-500">{title}</h4>
    <ColorableTable id="ViktorInvoiceWorkflow-1"><table className="w-full min-w-[980px] border-collapse border border-slate-300 text-sm"><thead className="bg-slate-100"><tr className="text-left text-[10px] font-bold uppercase tracking-wide text-slate-600"><th className="p-2">Style</th><th className="p-2">Color</th>{sizes.map((size) => <th key={size} className="p-2 text-center">{size}</th>)}<th className="p-2 text-center">Total</th><th className="p-2">Unit price</th><th className="p-2 text-right">Amount</th><th /></tr></thead>
      <tbody>{rows.map((row, index) => {
        const quantity = Object.values(row.quantities).reduce((sum, quantity) => sum + Number(quantity || 0), 0);
        return <tr key={`${title}-${index}`} className="border-t border-slate-200"><td className="p-1"><input value={row.style} onChange={(e) => update(index, { style: e.target.value })} className="w-28 border-0 bg-transparent px-2 py-2 outline-none focus:bg-slate-50" /></td><td className="p-1"><input value={row.color} onChange={(e) => update(index, { color: e.target.value })} className="w-28 border-0 bg-transparent px-2 py-2 outline-none focus:bg-slate-50" /></td>{sizes.map((size) => <td key={size} className="border-l border-slate-200 p-1"><input aria-label={`${row.style || `row ${index + 1}`} ${size} quantity`} type="number" min="0" value={row.quantities[size] || ""} onChange={(e) => setQuantity(index, size, Number(e.target.value))} className="w-12 border-0 bg-transparent px-1 py-2 text-center outline-none focus:bg-slate-50" /></td>)}<td className="border-l border-slate-200 p-2 text-center font-bold">{quantity}</td><td className="border-l border-slate-200 p-1"><input type="number" min="0" step="0.01" value={row.price} onChange={(e) => update(index, { price: e.target.value })} className="w-24 border-0 bg-transparent px-2 py-2 outline-none focus:bg-slate-50" /></td><td className="border-l border-slate-200 p-2 text-right font-mono">{(quantity * Number(row.price || 0)).toFixed(2)}</td><td><button onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))} className="p-2 text-slate-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td></tr>;
      })}</tbody></table></ColorableTable>
  </div>;
  return <div><div className="mb-4 flex items-center justify-between"><h3 className="text-xs font-black uppercase tracking-[0.18em] text-slate-800">Invoice items — size matrix</h3><button onClick={() => onChange([...rows, { style: "", color: "", quantities: {}, price: "0" }])} className="inline-flex items-center gap-1 border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" /> Add row</button></div>{renderTable(LETTER_SIZES, "Letter sizes")}{renderTable(NUMBER_SIZES, "Numbered sizes")}{additionalSizes.length > 0 && renderTable(additionalSizes, "Additional sizes")}</div>;
}

function SchemaItemsEditor({ schema, rows, onChange, currency }: { schema: TemplateSchema; rows: LineItem[]; onChange: (rows: LineItem[]) => void; currency: string }) {
  const columns = schema.item_columns || [];
  const update = (index: number, key: TemplateItemColumn["key"], value: string) => {
    if (key === "amount") return;
    onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: key === "quantity" ? Number(value) : value } : row));
  };
  return <section className="border-t border-slate-300 pt-7">
    <div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-black uppercase tracking-[0.18em]" style={{ color: schema.theme?.color }}>{schema.items_title || "Items"}</h3>{schema.allow_item_changes !== false && <button onClick={() => onChange([...rows, { title: "", sku: "", style: "", color: "", size: "", quantity: 1, price: "0" }])} className="inline-flex items-center gap-1 border border-slate-300 px-3 py-1.5 text-xs font-bold"><Plus className="h-3.5 w-3.5" /> Add</button>}</div>
    <div className="overflow-x-auto"><ColorableTable id="ViktorInvoiceWorkflow-2"><table className="w-full min-w-[640px] border-collapse border border-slate-300 text-sm"><thead><tr style={{ backgroundColor: schema.theme?.accent }}>{columns.map((column) => <th key={column.key} className="border-r border-slate-300 p-3 text-left text-[10px] font-bold uppercase">{column.label}</th>)}{schema.allow_item_changes !== false && <th />}</tr></thead><tbody>{rows.map((row, index) => <tr key={`${row.id || "new"}-${index}`} className="border-t border-slate-200">{columns.map((column) => <td key={column.key} className="border-r border-slate-200 p-1">{column.key === "amount" ? <div className="px-2 py-2 text-right font-mono">{currency} {(Number(row.quantity || 0) * Number(row.price || 0)).toFixed(2)}</div> : <input type={["quantity", "price"].includes(column.key) ? "number" : "text"} min={["quantity", "price"].includes(column.key) ? 0 : undefined} step={column.key === "price" ? "0.01" : undefined} value={String(row[column.key] ?? "")} onChange={(event) => update(index, column.key, event.target.value)} className="w-full min-w-[90px] border-0 bg-transparent px-2 py-2 outline-none focus:bg-slate-50" />}</td>)}{schema.allow_item_changes !== false && <td><button onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))} className="p-2 text-slate-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td>}</tr>)}</tbody></table></ColorableTable></div>
  </section>;
}

function InvoiceField({ label, value, onChange, type = "text" }: { label: string; value: string; onChange: (value: string) => void; type?: string }) {
  return <label className="grid grid-cols-[110px_1fr] items-center gap-3 text-sm"><span className="text-xs font-semibold text-slate-600">{label}</span><input type={type} value={value} onChange={(e) => onChange(e.target.value)} className="min-w-0 border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-slate-700" /></label>;
}

function InvoiceDropdown({ label, value, placeholder, options, onChange }: { label: string; value: string; placeholder: string; options: Array<{ value: string; label: string; detail?: string }>; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  return <div className="relative">
    <div className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</div>
    <button type="button" onClick={() => setOpen((current) => !current)} className={`mt-1 flex w-full items-center justify-between rounded-md border bg-white px-3 py-2.5 text-left text-sm font-semibold shadow-sm outline-none transition ${open ? "border-indigo-500 ring-2 ring-indigo-500/10" : "border-slate-300 hover:border-slate-400"} dark:border-dark-border dark:bg-dark-bg3`}>
      <span className={selected ? "text-slate-900 dark:text-white" : "text-slate-400"}>{selected?.label || placeholder}</span>
      <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <div className="absolute z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl dark:border-dark-border dark:bg-dark-bg2">{options.map((option) => <button type="button" key={option.value} onClick={() => { onChange(option.value); setOpen(false); }} className={`w-full rounded-md px-3 py-2 text-left hover:bg-indigo-50 dark:hover:bg-indigo-950/30 ${option.value === value ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-300" : ""}`}><div className="text-sm font-semibold">{option.label}</div>{option.detail && <div className="mt-0.5 truncate text-[10px] text-slate-500">{option.detail}</div>}</button>)}</div>}
  </div>;
}

export default function ViktorInvoiceWorkflow({ workflow, canEdit, onClose, onQueued }: { workflow: WorkflowItem; canEdit: boolean; onClose: () => void; onQueued: () => void }) {
  const mainRef = useRef<HTMLElement>(null);
  const templateFileRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [templates, setTemplates] = useState<TemplateProfile[]>([]);
  const [storeKey, setStoreKey] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [orderQuery, setOrderQuery] = useState("");
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [orders, setOrders] = useState<ShopifyOrder[]>([]);
  const [order, setOrder] = useState<ShopifyOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingTemplate, setUploadingTemplate] = useState(false);
  const [deletingTemplate, setDeletingTemplate] = useState(false);
  const [templateNotice, setTemplateNotice] = useState<{ type: "success" | "warning"; text: string } | null>(null);
  const [confirmTemplateDelete, setConfirmTemplateDelete] = useState(false);
  const [error, setError] = useState("");
  const [requestId, setRequestId] = useState("");
  const [requestStatus, setRequestStatus] = useState("");
  const [trackingError, setTrackingError] = useState("");
  const [trackingRetryAvailable, setTrackingRetryAvailable] = useState(false);
  const [trackingAttempt, setTrackingAttempt] = useState(0);
  const [submittedDraft, setSubmittedDraft] = useState("");
  const [submittedAction, setSubmittedAction] = useState<"preview" | "finalize" | null>(null);
  const [editingRevision, setEditingRevision] = useState(false);
  const [outputLink, setOutputLink] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [poNumber, setPoNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [deliveryDate, setDeliveryDate] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [shipVia, setShipVia] = useState("");
  const [billing, setBilling] = useState<Address>({});
  const [shipping, setShipping] = useState<Address>({});
  const [items, setItems] = useState<LineItem[]>([]);
  const [matrixRows, setMatrixRows] = useState<MatrixRow[]>([]);
  const [shippingAmount, setShippingAmount] = useState("0");
  const [taxAmount, setTaxAmount] = useState("0");
  const [discountType, setDiscountType] = useState("");
  const [discountValue, setDiscountValue] = useState("0");
  const [notes, setNotes] = useState("");
  const [projectName, setProjectName] = useState("");
  const [customerReference, setCustomerReference] = useState("");
  const [salesRepresentative, setSalesRepresentative] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [fulfilmentInstructions, setFulfilmentInstructions] = useState("");
  const [eventName, setEventName] = useState("");
  const [sponsorContact, setSponsorContact] = useState("");
  const [sponsorEmail, setSponsorEmail] = useState("");
  const [sponsorshipPackage, setSponsorshipPackage] = useState("");
  const [eventDate, setEventDate] = useState("");
  const [boothLocation, setBoothLocation] = useState("");
  const [paymentDeadline, setPaymentDeadline] = useState("");
  const [sponsorDeliverables, setSponsorDeliverables] = useState("");
  const [templateValues, setTemplateValues] = useState<Record<string, Record<string, string>>>({});

  const selectedStore = stores.find((s) => s.key === storeKey);
  const selectedTemplate = templates.find((t) => t.key === templateKey);
  const selectedSchema = selectedTemplate?.schema;
  const selectedTemplateValues = templateValues[templateKey] || {};
  const matrixItems = useMemo<LineItem[]>(() => matrixRows.flatMap((row, rowIndex) => Object.keys(row.quantities)
    .filter((size) => Number(row.quantities[size] || 0) > 0)
    .map((size) => ({
      id: `matrix-${rowIndex}-${size}`,
      title: row.style,
      sku: [row.style, row.color, size].filter(Boolean).join("-"),
      style: row.style,
      color: row.color,
      size,
      quantity: Number(row.quantities[size]),
      price: row.price,
    }))), [matrixRows]);
  const isMatrixTemplate = selectedTemplate?.editor_type === "matrix" || templateKey === "matrix";
  const isModernLineItem = selectedTemplate?.layout === "modern_line_item";
  const isExecutiveModern = selectedTemplate?.layout === "executive_modern";
  const isProjectCustomOrder = selectedTemplate?.layout === "project_custom_order";
  const isEventSponsorship = selectedTemplate?.layout === "event_sponsorship";
  const usesModernLayout = isModernLineItem || isExecutiveModern;
  const requestItems = isMatrixTemplate ? matrixItems : items;
  const subtotal = useMemo(() => requestItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.price || 0), 0), [requestItems]);
  const total = subtotal + Number(shippingAmount || 0) + Number(taxAmount || 0) - Number(discountValue || 0);
  const dynamicInvoiceFields = Object.fromEntries((selectedSchema?.fields || []).map((field) => [field.key, selectedTemplateValues[field.key] || ""]));
  const invoiceData = { invoice_number: invoiceNumber, po_number: poNumber, invoice_date: invoiceDate, delivery_date: deliveryDate, payment_terms: paymentTerms, ship_via: shipVia, project_name: projectName, customer_reference: customerReference, sales_representative: salesRepresentative, due_date: dueDate, fulfilment_instructions: fulfilmentInstructions, event_name: eventName, sponsor_contact: sponsorContact, sponsor_email: sponsorEmail, sponsorship_package: sponsorshipPackage, event_date: eventDate, booth_location: boothLocation, payment_deadline: paymentDeadline, sponsor_deliverables: sponsorDeliverables, ...dynamicInvoiceFields, customer_email: order?.email || "", customer_phone: order?.phone || billing.phone || "", billing_address: billing, shipping_address: shipping, items: requestItems, shipping: shippingAmount, tax: taxAmount, discount_type: discountType, discount: discountValue, notes, subtotal, total, currency: order?.currency || "USD", store_profile: selectedStore };
  const draftFingerprint = JSON.stringify({ storeKey, templateKey, orderName: order?.name, invoiceData });
  const hasUnreviewedChanges = Boolean(requestId) && submittedDraft !== draftFingerprint;
  const canFinalize = submittedAction === "preview" && !hasUnreviewedChanges && requestStatus.trim().toLowerCase() === "needs review" && Boolean(outputLink);
  const schemaSections = useMemo(() => (selectedSchema?.fields || []).reduce<Record<string, TemplateField[]>>((groups, field) => {
    const section = field.section || "Details";
    (groups[section] ||= []).push(field);
    return groups;
  }, {}), [selectedSchema]);

  useEffect(() => {
    let cancelled = false;
    api.templateSheet.invoiceConfig().then((result) => {
      if (cancelled) return;
      setStores((result.stores || []).filter((s) => s.active));
      setTemplates((result.templates || []).filter((t) => t.active));
    }).catch((e) => { if (!cancelled) setError(e?.detail || e?.message || "Unable to load invoice configuration."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!templateNotice) return;
    const timer = window.setTimeout(() => setTemplateNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [templateNotice]);

  const uploadTemplate = async (file?: File) => {
    if (!file || !canEdit || uploadingTemplate) return;
    if (!file.name.toLowerCase().endsWith(".txt")) return setError("Only .txt invoice templates can be uploaded.");
    setUploadingTemplate(true);
    setError("");
    try {
      const result = await api.templateSheet.uploadInvoiceTemplate(file.name, await file.text());
      const uploadedTemplate = result.template as TemplateProfile;
      setTemplates((current) => [...current.filter((template) => template.key !== uploadedTemplate.key), uploadedTemplate]);
      setTemplateKey(uploadedTemplate.key);
      setTemplateNotice({ type: "success", text: `Template "${uploadedTemplate.name}" uploaded and selected.` });
    } catch (e: any) {
      setTemplateNotice({ type: "warning", text: e?.detail || e?.message || "Unable to upload invoice template." });
    } finally {
      setUploadingTemplate(false);
      if (templateFileRef.current) templateFileRef.current.value = "";
    }
  };

  const setTemplateField = (key: string, value: string) => setTemplateValues((current) => ({
    ...current,
    [templateKey]: { ...(current[templateKey] || {}), [key]: value },
  }));

  const deleteSelectedTemplate = async () => {
    if (!selectedTemplate?.custom || !canEdit || deletingTemplate) return;
    setDeletingTemplate(true);
    setError("");
    try {
      await api.templateSheet.deleteInvoiceTemplate(selectedTemplate.key);
      setTemplates((current) => current.filter((template) => template.key !== selectedTemplate.key));
      setTemplateKey("");
      setConfirmTemplateDelete(false);
      setTemplateNotice({ type: "success", text: `Template "${selectedTemplate.name}" was deleted.` });
    } catch (e: any) {
      setTemplateNotice({ type: "warning", text: e?.detail || e?.message || "Unable to delete invoice template." });
    } finally {
      setDeletingTemplate(false);
    }
  };

  useEffect(() => {
    const query = orderQuery.trim();
    setSearching(false);
    setOrders([]);
    if (!storeKey || !query || (order && query === order.name)) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setError("");
      try {
        const result = await api.templateSheet.invoiceOrders(storeKey, query, { signal: controller.signal });
        if (!cancelled) setOrders(result.orders || []);
      } catch (e: any) {
        if (!cancelled) {
          setOrders([]);
          setError(e?.detail || e?.message || "Unable to search Shopify orders.");
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [storeKey, orderQuery, order, searchAttempt]);

  useEffect(() => {
    if (!requestId) return;
    let cancelled = false;
    let failures = 0;
    let timer: ReturnType<typeof window.setTimeout> | undefined;
    const controller = new AbortController();
    setTrackingError("");
    setTrackingRetryAvailable(false);
    const poll = async () => {
      let keepPolling = true;
      let delayMs = 5000;
      try {
        const result = await api.templateSheet.forSheet("viktor_logs", "Invoice Requests").get({ signal: controller.signal });
        if (cancelled) return;
        failures = 0;
        setTrackingError("");
        setTrackingRetryAvailable(false);
        const row = result.rows.find(value => String(value["Request ID"] ?? "").trim() === requestId);
        if (row) {
          const status = String(row.Status || "Ready").trim();
          const output = [row["Output PDF"], row["Direct Link"], row["Output HTML"]]
            .map(value => processOutputHref(String(value || ""))).find(Boolean) || "";
          setRequestStatus(status);
          setOutputLink(output);
          setTrackingError(String(row.Error || ""));
          keepPolling = !isTerminalExecution(status) && !(status.toLowerCase() === "needs review" && output);
          if (["complete", "completed"].includes(status.toLowerCase()) && !output) {
            setTrackingError("The invoice completed, but its output is not available yet.");
            setTrackingRetryAvailable(true);
          }
        }
      } catch (cause) {
        if (cancelled) return;
        failures += 1;
        keepPolling = isRetryableError(cause) && failures < 5;
        delayMs = Math.min(5000 * 2 ** (failures - 1), 20_000);
        const message = cause instanceof Error ? cause.message : "Unable to refresh invoice progress.";
        setTrackingError(keepPolling ? `${message} Retrying…` : message);
        setTrackingRetryAvailable(!keepPolling);
      } finally {
        if (!cancelled && keepPolling) timer = window.setTimeout(() => { void poll(); }, delayMs);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [requestId, trackingAttempt]);

  const selectOrder = (value: ShopifyOrder) => {
    setOrder(value);
    setOrderQuery(value.name || "");
    setInvoiceNumber(value.name || "");
    setBilling(value.billing_address || {});
    setShipping(value.shipping_address || {});
    setShippingAmount(String((value.shipping_lines || []).reduce((sum, line) => sum + Number(line.price || 0), 0)));
    setTaxAmount(value.total_tax || "0");
    setDiscountValue(value.total_discounts || "0");
    setDiscountType(Number(value.total_discounts || 0) > 0 ? "Shopify order discount" : "");
    setNotes(value.note || "");
    const nextItems = (value.line_items || []).map((item) => ({
      id: item.id, title: item.title || "", sku: item.sku || "", ...splitVariant(item.sku, item.variant_title), quantity: Number(item.quantity || 0), price: item.price || "0",
    }));
    setItems(nextItems);
    setMatrixRows(buildInvoiceMatrixRows(nextItems));
  };

  const selectStore = (key: string) => {
    const store = stores.find((value) => value.key === key);
    setStoreKey(key);
    setOrder(null);
    setOrderQuery("");
    setOrders([]);
    setPaymentTerms(store?.terms || "");
    setError("");
  };

  const searchOrders = () => {
    if (!storeKey) return setError("Select a store first.");
    if (!orderQuery.trim()) return setError("Enter an order number to search.");
    setOrder(null);
    setSearchAttempt(attempt => attempt + 1);
  };

  const editInvoice = () => {
    setEditingRevision(true);
    setError("");
    window.requestAnimationFrame(() => mainRef.current?.scrollTo({ top: 0, behavior: "smooth" }));
  };

  const validate = () => {
    const problems: string[] = [];
    const requiresAddresses = selectedSchema?.show_addresses !== false;
    const requiresStandardFields = selectedSchema?.show_standard_fields !== false;
    if (!selectedStore) problems.push("Select an active store.");
    if (!selectedTemplate) problems.push("Select an active invoice template.");
    if (!order) problems.push("Select a Shopify order.");
    if (requiresAddresses && !billing.name?.trim() && !billing.company?.trim()) problems.push("Customer or business name is required.");
    if (requiresAddresses && !order?.email?.trim() && !order?.phone?.trim() && !billing.phone?.trim()) problems.push("Customer contact is required.");
    if (!invoiceNumber.trim()) problems.push("Invoice number is missing.");
    if (!invoiceDate.trim()) problems.push("Invoice date is required.");
    if (requiresStandardFields && !paymentTerms.trim()) problems.push("Payment terms are required.");
    if (requiresAddresses && !billing.address1?.trim()) problems.push("Customer billing address is missing.");
    if (requiresAddresses && !billing.city?.trim()) problems.push("Customer billing city is required.");
    if (requiresAddresses && !billing.zip?.trim()) problems.push("Customer billing postal code is required.");
    (selectedSchema?.fields || []).forEach((field) => {
      if (field.required && !selectedTemplateValues[field.key]?.trim()) problems.push(`${field.label} is required.`);
    });
    if (!requestItems.length) problems.push("No invoice items were provided.");
    if (isMatrixTemplate) {
      matrixRows.forEach((row, index) => {
        if (!row.style.trim()) problems.push(`Style is required for matrix row ${index + 1}.`);
        if (!row.color.trim()) problems.push(`Color is required for matrix row ${index + 1}.`);
        const quantities = Object.values(row.quantities);
        if (!quantities.some(isInvoiceQuantity) || quantities.some(quantity => quantity !== 0 && !isInvoiceQuantity(quantity))) problems.push(`Enter positive whole size quantities for matrix row ${index + 1}.`);
        if (Object.entries(row.quantities).some(([size, quantity]) => quantity > 0 && !size.trim())) problems.push(`Size is required for matrix row ${index + 1}.`);
        if (!isNonNegativeInvoiceAmount(row.price)) problems.push(`Unit price must be a valid non-negative amount for matrix row ${index + 1}.`);
      });
    } else {
      items.forEach((item, index) => {
        if (!item.style.trim()) problems.push(`Style is required for item ${index + 1}.`);
        if (!item.color.trim()) problems.push(`Color is required for item ${index + 1}.`);
        if (!item.size.trim()) problems.push(`Size is required for item ${index + 1}.`);
        if (!isInvoiceQuantity(item.quantity)) problems.push(`Enter a positive whole quantity for item ${index + 1}.`);
        if (!isNonNegativeInvoiceAmount(item.price)) problems.push(`Unit price must be a valid non-negative amount for ${item.style || item.sku || `item ${index + 1}`}.`);
      });
    }
    if (![shippingAmount, taxAmount, discountValue].every(isNonNegativeInvoiceAmount)) problems.push("Shipping, tax and discount must be valid non-negative amounts.");
    if (!Number.isFinite(subtotal) || !Number.isFinite(total)) problems.push("Invoice totals must be finite amounts.");
    if (Number(discountValue || 0) > 0 && !discountType.trim()) problems.push("Discount type is required when a discount value is provided.");
    return problems;
  };

  const submit = async (action: "preview" | "finalize") => {
    if (!canEdit || submittingRef.current) return;
    if (action === "finalize" && (!canFinalize || editingRevision)) {
      setError("Generate and review a preview of the current invoice before finalizing.");
      return;
    }
    const problems = validate();
    if (problems.length) { setError(problems.join(" ")); return; }
    submittingRef.current = true;
    setSubmitting(true); setError("");
    try {
      const result = await api.templateSheet.createInvoiceRequest({
        dashboard_row: workflow.sheetRow, store_key: storeKey, template_key: templateKey, order_name: order!.name,
        action, revision_of: requestId, discount_type: discountType, discount_value: discountValue, refresh_data: false,
        invoice_data: invoiceData,
      });
      setOutputLink("");
      setTrackingError("");
      setTrackingRetryAvailable(false);
      setSubmittedDraft(draftFingerprint);
      setSubmittedAction(action);
      setRequestId(result.request_id); setRequestStatus(result.status); setEditingRevision(false); onQueued();
    } catch (e: any) { setError(e?.detail || e?.message || "Unable to queue invoice request."); }
    finally { submittingRef.current = false; setSubmitting(false); }
  };

  const updateItem = (index: number, patch: Partial<LineItem>) => setItems((current) => current.map((item, i) => i === index ? { ...item, ...patch } : item));

  const currency = order?.currency || "USD";
  const money = (value: number | string) => `${currency} ${Number(value || 0).toFixed(2)}`;

  return <div className="tdo-dialog-scrim fixed inset-0 z-[10000] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    {templateNotice && <div role="status" className={`fixed right-5 top-5 z-[130] flex w-[min(92vw,430px)] items-start gap-3 border p-4 shadow-2xl ${templateNotice.type === "success" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-amber-300 bg-amber-50 text-amber-950"}`}><div className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${templateNotice.type === "success" ? "bg-emerald-600 text-white" : "bg-amber-500 text-white"}`}>{templateNotice.type === "success" ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}</div><div className="min-w-0 flex-1"><div className="text-xs font-black uppercase tracking-[0.14em]">{templateNotice.type === "success" ? "Template updated" : "Template not uploaded"}</div><p className="mt-1 text-sm leading-5">{templateNotice.text}</p></div><button type="button" onClick={() => setTemplateNotice(null)} className="p-1 opacity-60 hover:opacity-100" aria-label="Dismiss notification"><X className="h-4 w-4" /></button></div>}
    {confirmTemplateDelete && selectedTemplate?.custom && <div className="tdo-dialog-scrim fixed inset-0 z-[125] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm" onMouseDown={(event) => event.target === event.currentTarget && !deletingTemplate && setConfirmTemplateDelete(false)}><div role="dialog" aria-modal="true" aria-labelledby="delete-template-title" className="w-full max-w-md border border-slate-200 bg-white p-6 shadow-2xl"><div className="flex h-11 w-11 items-center justify-center rounded-full bg-red-100 text-red-700"><Trash2 className="h-5 w-5" /></div><h3 id="delete-template-title" className="mt-4 text-lg font-black text-slate-950">Delete uploaded template?</h3><p className="mt-2 text-sm leading-6 text-slate-600"><b>{selectedTemplate.name}</b> will be removed from the dropdown and its uploaded file will be deleted. This cannot be undone.</p><div className="mt-6 flex justify-end gap-2"><button type="button" disabled={deletingTemplate} onClick={() => setConfirmTemplateDelete(false)} className="border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button><button type="button" disabled={deletingTemplate} onClick={deleteSelectedTemplate} className="inline-flex items-center gap-2 bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50" aria-busy={deletingTemplate}>{<Trash2 className="h-4 w-4" />}  {deletingTemplate ? "Deleting…" : "Delete template"} </button></div></div></div>}
    <div role="dialog" aria-modal="true" aria-label="Wholesale invoice editor" className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 shadow-2xl">
      <header className="flex items-center justify-between border-b border-slate-300 bg-white px-5 py-3"><div><h2 className="text-sm font-black uppercase tracking-[0.16em] text-slate-900">Wholesale invoice editor</h2><p className="text-xs text-slate-500">Choose the source, then edit the invoice directly.</p></div><button onClick={onClose} className="p-2 text-slate-600 hover:bg-slate-100"><X className="h-5 w-5" /></button></header>
      <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-6xl">
          {editingRevision && <div className="mb-4 border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm font-semibold text-indigo-800">Editing a new revision. Update the invoice, then preview the revision below.</div>}
          {error && <div className="mb-4 flex items-start gap-2 border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
          {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Viktor Invoice Workflow" kind="fields" labels={["Store","Template","Shopify order","Invoice number","PO number","Invoice date","Delivery date","Payment terms","Ship via"]} rows={4} />}>{loading ? null : <>
            <section className="relative mb-5 border border-slate-300 bg-slate-50 px-4 py-3">
              <div className="mb-3 flex items-center justify-between gap-3">
                <div className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-500">Invoice setup</div>
                <div className="flex items-center gap-2">
                  <input ref={templateFileRef} type="file" accept=".txt,text/plain" className="hidden" onChange={(event) => uploadTemplate(event.target.files?.[0])} />
                  <button type="button" disabled={!canEdit || uploadingTemplate} onClick={() => templateFileRef.current?.click()} className="inline-flex items-center gap-1.5 border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50" aria-busy={uploadingTemplate}>{<FileUp className="h-3.5 w-3.5" />}  {uploadingTemplate ? "Uploading…" : "Upload .txt template"} </button>
                  {selectedTemplate?.custom && <button type="button" disabled={!canEdit || deletingTemplate} onClick={() => setConfirmTemplateDelete(true)} className="inline-flex items-center gap-1.5 border border-red-300 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /> Delete template</button>}
                </div>
              </div>
              <div className="grid gap-3 md:grid-cols-3"><InvoiceDropdown label="Store" value={storeKey} placeholder="Select store" options={stores.map((store) => ({ value: store.key, label: store.name, detail: store.address }))} onChange={selectStore} /><InvoiceDropdown label="Template" value={templateKey} placeholder="Select template" options={templates.map((template) => ({ value: template.key, label: template.name, detail: template.description }))} onChange={setTemplateKey} /><label className="relative text-xs font-bold uppercase tracking-wide text-slate-500">Shopify order<div className="mt-1 flex"><input disabled={!storeKey} value={orderQuery} onChange={(e) => { setOrderQuery(e.target.value); setOrder(null); setOrders([]); }} onKeyDown={(e) => e.key === "Enter" && searchOrders()} placeholder={storeKey ? "Enter order number" : "Select store first"} className="min-w-0 flex-1 border border-r-0 border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold outline-none focus:border-slate-700 disabled:bg-slate-100" /><button type="button" onClick={searchOrders} disabled={!storeKey || !orderQuery.trim() || searching} className="border border-slate-900 bg-slate-900 px-3 text-white disabled:border-slate-300 disabled:bg-slate-300" aria-busy={searching}>{<Search className="h-4 w-4" />}{searching && <span className="sr-only">Working…</span>}</button></div>{orders.length > 0 && !order && <div className="absolute z-30 mt-1 max-h-52 w-full overflow-y-auto border border-slate-300 bg-white p-1 shadow-xl">{orders.map((value) => <button type="button" key={value.id} onClick={() => selectOrder(value)} className="flex w-full items-center justify-between px-3 py-2 text-left normal-case hover:bg-slate-100"><span><b className="text-sm">{value.name}</b><small className="ml-2 text-slate-500">{value.billing_address?.name || value.email || "Customer"}</small></span><span className="text-xs text-slate-500">{value.currency} {value.total_price}</span></button>)}</div>}</label></div>
            </section>

            <article className={`overflow-hidden border bg-white text-slate-950 shadow-[0_12px_35px_rgba(15,23,42,0.08)] ${isExecutiveModern ? "border-slate-900" : isEventSponsorship ? "border-orange-500" : isProjectCustomOrder ? "border-violet-500 border-l-[10px] px-6 py-8 md:px-10" : "border-slate-300 px-5 py-8 md:px-10 md:py-10 lg:px-14"}`}>
              <div style={selectedSchema ? { backgroundColor: selectedSchema.theme?.color || "#334155", color: "white", padding: "2rem" } : undefined} className={`grid gap-8 border-b md:grid-cols-2 ${isExecutiveModern ? "border-slate-800 bg-slate-900 px-7 py-8 text-white md:px-10" : isEventSponsorship ? "border-pink-600 bg-gradient-to-r from-orange-600 to-pink-600 px-7 py-8 text-white md:px-10" : isProjectCustomOrder ? "border-violet-300 bg-violet-50 p-6" : "border-slate-400 pb-8"}`}>
                <div>{selectedSchema ? <><div className="text-xs font-black uppercase tracking-[0.28em] opacity-75">{selectedTemplate?.name}</div><h1 className="mt-2 text-4xl font-black tracking-tight md:text-5xl">{selectedSchema.title}</h1>{selectedSchema.subtitle && <p className="mt-3 text-sm opacity-80">{selectedSchema.subtitle}</p>}</> : <>{!usesModernLayout && !isProjectCustomOrder && !isEventSponsorship && <div className="text-xs font-black uppercase tracking-[0.28em] text-slate-700">Wholesale</div>}{isExecutiveModern && <div className="text-xs font-black uppercase tracking-[0.32em] text-teal-300">Wholesale</div>}{isProjectCustomOrder && <div className="text-xs font-black uppercase tracking-[0.28em] text-violet-700">Project / custom order</div>}{isEventSponsorship && <div className="text-xs font-black uppercase tracking-[0.28em] text-orange-100">Partnership / sponsorship</div>}<h1 className={`${usesModernLayout ? "mb-2" : "mt-2"} text-4xl font-black tracking-tight md:text-5xl`}>{isEventSponsorship ? eventName || "EVENT SPONSORSHIP" : isProjectCustomOrder ? projectName || "CUSTOM ORDER" : "INVOICE"}</h1>{usesModernLayout ? <p className={isExecutiveModern ? "text-sm text-slate-300" : "text-sm text-slate-600"}><b>{invoiceNumber || "Invoice number"}</b>{poNumber && <><br />PO: {poNumber}</>}</p> : <p className={`mt-3 text-sm ${isEventSponsorship ? "text-orange-100" : "text-slate-600"}`}>{isEventSponsorship ? `Partnership invoice ${invoiceNumber || "number pending"}` : isProjectCustomOrder ? `Invoice ${invoiceNumber || "number pending"}` : "Thank you for your business."}</p>}</>}</div>
                <div className="md:text-right">{selectedStore && <><h2 className={`text-2xl font-black ${isExecutiveModern ? "text-teal-300" : ""}`}>{selectedStore.logo_title || selectedStore.name}</h2><p className={`mt-3 whitespace-pre-line text-sm leading-6 ${selectedSchema || isExecutiveModern ? "text-white/80" : "text-slate-700"}`}>{selectedStore.address}</p><p className={`whitespace-pre-line text-sm leading-6 ${selectedSchema || isExecutiveModern ? "text-white/80" : "text-slate-700"}`}>{selectedStore.contact}</p></>}</div>
              </div>

              {!isEventSponsorship && selectedSchema?.show_standard_fields !== false && <div className={`grid gap-x-10 gap-y-3 border-b border-slate-300 py-7 md:grid-cols-2 lg:grid-cols-3 ${isExecutiveModern ? "mx-7 md:mx-10" : ""}`}>
                <InvoiceField label="Invoice number" value={invoiceNumber} onChange={setInvoiceNumber} />
                <InvoiceField label="PO number" value={poNumber} onChange={setPoNumber} />
                <InvoiceField label="Invoice date" value={invoiceDate} onChange={setInvoiceDate} type="date" />
                <InvoiceField label="Delivery date" value={deliveryDate} onChange={setDeliveryDate} type="date" />
                <InvoiceField label="Payment terms" value={paymentTerms} onChange={setPaymentTerms} />
                <InvoiceField label="Ship via" value={shipVia} onChange={setShipVia} />
              </div>}

              {selectedSchema && <div className="space-y-5 py-7">
                {Object.entries(schemaSections).map(([section, fields]) => <section key={section} className="border border-slate-300 p-5"><h3 className="mb-4 text-xs font-black uppercase tracking-[0.18em]" style={{ color: selectedSchema.theme?.color }}>{section}</h3><div className="grid gap-4 md:grid-cols-2">{fields.map((field) => field.type === "textarea" ? <label key={field.key} className="md:col-span-2 text-xs font-bold text-slate-600">{field.label}{field.required && " *"}<textarea rows={3} value={selectedTemplateValues[field.key] || ""} placeholder={field.placeholder} onChange={(event) => setTemplateField(field.key, event.target.value)} className="mt-1 w-full resize-y border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-950 outline-none" /></label> : <InvoiceField key={field.key} label={`${field.label}${field.required ? " *" : ""}`} value={selectedTemplateValues[field.key] || ""} onChange={(value) => setTemplateField(field.key, value)} type={field.type} />)}</div></section>)}
              </div>}

              {isEventSponsorship && <section className="m-7 border border-orange-300 bg-orange-50 p-5 md:m-10">
                <div className="mb-4 text-xs font-black uppercase tracking-[0.2em] text-orange-700">Event sponsorship details</div>
                <div className="grid gap-4 md:grid-cols-2">
                  <InvoiceField label="Event name" value={eventName} onChange={setEventName} />
                  <InvoiceField label="Sponsor contact" value={sponsorContact} onChange={setSponsorContact} />
                  <InvoiceField label="Sponsor email" value={sponsorEmail} onChange={setSponsorEmail} />
                  <InvoiceField label="Package" value={sponsorshipPackage} onChange={setSponsorshipPackage} />
                  <InvoiceField label="Event date" value={eventDate} onChange={setEventDate} type="date" />
                  <InvoiceField label="Booth / location" value={boothLocation} onChange={setBoothLocation} />
                  <InvoiceField label="Payment deadline" value={paymentDeadline} onChange={setPaymentDeadline} type="date" />
                  <InvoiceField label="Invoice number" value={invoiceNumber} onChange={setInvoiceNumber} />
                </div>
                <label className="mt-5 block text-xs font-bold uppercase tracking-wide text-pink-700">Sponsor deliverables<textarea value={sponsorDeliverables} onChange={(event) => setSponsorDeliverables(event.target.value)} rows={3} placeholder="Logo placement, booth, mentions, tickets..." className="mt-2 w-full resize-y border border-pink-300 bg-white px-3 py-2 text-sm normal-case text-slate-950 outline-none focus:border-pink-600" /></label>
              </section>}

              {isProjectCustomOrder && <section className="my-7 border border-violet-300 bg-violet-50 p-5">
                <div className="mb-4 text-xs font-black uppercase tracking-[0.2em] text-violet-700">Project / custom order details</div>
                <div className="grid gap-4 md:grid-cols-2">
                  <InvoiceField label="Project name" value={projectName} onChange={setProjectName} />
                  <InvoiceField label="Customer reference" value={customerReference} onChange={setCustomerReference} />
                  <InvoiceField label="Sales representative" value={salesRepresentative} onChange={setSalesRepresentative} />
                  <InvoiceField label="Due date" value={dueDate} onChange={setDueDate} type="date" />
                </div>
                <label className="mt-5 block text-xs font-bold uppercase tracking-wide text-violet-700">Fulfilment instructions<textarea value={fulfilmentInstructions} onChange={(event) => setFulfilmentInstructions(event.target.value)} rows={3} placeholder="Packaging, delivery window, special handling..." className="mt-2 w-full resize-y border border-violet-300 bg-white px-3 py-2 text-sm normal-case text-slate-950 outline-none focus:border-violet-600" /></label>
              </section>}

              {!isEventSponsorship && selectedSchema?.show_addresses !== false && <div className={`grid gap-5 py-7 lg:grid-cols-2 ${isExecutiveModern ? "mx-7 md:mx-10" : ""}`}><AddressFields title={selectedSchema?.address_labels?.[0] || (isProjectCustomOrder ? "Client" : usesModernLayout ? "Billing information" : "Bill to")} value={billing} onChange={setBilling} accent={isExecutiveModern} /><AddressFields title={selectedSchema?.address_labels?.[1] || (isProjectCustomOrder ? "Deliver to" : usesModernLayout ? "Shipping information" : "Ship to")} value={shipping} onChange={setShipping} accent={isExecutiveModern} /></div>}

              {!selectedSchema && <section className={`border-t pt-7 ${isExecutiveModern ? "mx-7 border-teal-600 md:mx-10" : isEventSponsorship ? "mx-7 border-orange-400 md:mx-10" : "border-slate-400"}`}>
                {isMatrixTemplate ? <MatrixEditor rows={matrixRows} onChange={setMatrixRows} /> : <div><div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-black uppercase tracking-[0.18em] text-slate-800">{isModernLineItem ? "Items" : "Invoice items"}</h3><button onClick={() => setItems((v) => [...v, { title: "", sku: "", style: "", color: "", size: "", quantity: 1, price: "0" }])} className="inline-flex items-center gap-1 border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" /> Add item</button></div><div className="overflow-x-auto"><ColorableTable id="ViktorInvoiceWorkflow-3"><table className="w-full min-w-[780px] border-collapse border border-slate-300 text-sm"><thead className="bg-slate-100"><tr className="text-left text-[10px] font-bold uppercase tracking-wide text-slate-600">{["SKU", "Style", "Color", "Size", "Quantity", "Unit price", ""].map((h) => <th key={h} className="border-r border-slate-300 p-3 last:border-r-0">{h}</th>)}</tr></thead><tbody>{items.map((item, index) => <tr key={`${item.id || "new"}-${index}`} className="border-t border-slate-200">{(["sku", "style", "color", "size"] as const).map((key) => <td key={key} className="border-r border-slate-200 p-1"><input value={item[key]} onChange={(e) => updateItem(index, { [key]: e.target.value })} className="w-full border-0 bg-transparent px-2 py-2 outline-none focus:bg-slate-50" /></td>)}<td className="border-r border-slate-200 p-1"><input type="number" min="1" value={item.quantity} onChange={(e) => updateItem(index, { quantity: Number(e.target.value) })} className="w-20 border-0 bg-transparent px-2 py-2 text-center outline-none focus:bg-slate-50" /></td><td className="border-r border-slate-200 p-1"><input type="number" min="0" step="0.01" value={item.price} onChange={(e) => updateItem(index, { price: e.target.value })} className="w-28 border-0 bg-transparent px-2 py-2 text-right outline-none focus:bg-slate-50" /></td><td><button onClick={() => setItems((v) => v.filter((_, i) => i !== index))} className="p-2 text-slate-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td></tr>)}</tbody></table></ColorableTable></div></div>}
              </section>}

              {selectedSchema && selectedSchema.show_items !== false && <SchemaItemsEditor schema={selectedSchema} rows={items} onChange={setItems} currency={currency} />}

              {!selectedSchema && <div className={`mt-7 grid gap-8 border-t border-slate-300 pt-7 lg:grid-cols-[1fr_360px] ${isExecutiveModern || isEventSponsorship ? "mx-7 mb-8 md:mx-10" : ""}`}>
                <div><div className="grid gap-3 sm:grid-cols-2"><InvoiceField label="Shipping" value={shippingAmount} onChange={setShippingAmount} type="number" /><InvoiceField label="Tax" value={taxAmount} onChange={setTaxAmount} type="number" /><InvoiceField label="Discount type" value={discountType} onChange={setDiscountType} /><InvoiceField label="Discount" value={discountValue} onChange={setDiscountValue} type="number" /></div>{(!requestId || editingRevision || notes.trim()) && <label className="mt-7 block"><span className="text-xs font-black uppercase tracking-[0.16em]">Notes</span><textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Add invoice notes" className="mt-2 w-full resize-y border-0 border-b border-slate-300 bg-transparent px-0 py-2 text-sm outline-none focus:border-slate-800" /></label>}</div>
                <div className="self-end text-sm"><div className="flex justify-between py-2"><span>Subtotal</span><span>{money(subtotal)}</span></div><div className="flex justify-between py-2"><span>Discount</span><span>{money(discountValue)}</span></div><div className="flex justify-between py-2"><span>Tax</span><span>{money(taxAmount)}</span></div><div className="flex justify-between py-2"><span>Shipping</span><span>{money(shippingAmount)}</span></div><div className="mt-2 flex justify-between border-t border-slate-500 py-4 text-lg font-black"><span>TOTAL DUE</span><span>{money(total)}</span></div></div>
              </div>}

              {selectedSchema && (selectedSchema.show_charges !== false || selectedSchema.show_notes !== false || selectedSchema.show_totals !== false) && <div className="mt-7 grid gap-8 border-t border-slate-300 pt-7 lg:grid-cols-[1fr_360px]">
                <div>{selectedSchema.show_charges !== false && <div className="grid gap-3 sm:grid-cols-2"><InvoiceField label="Shipping" value={shippingAmount} onChange={setShippingAmount} type="number" /><InvoiceField label="Tax" value={taxAmount} onChange={setTaxAmount} type="number" /><InvoiceField label="Discount type" value={discountType} onChange={setDiscountType} /><InvoiceField label="Discount" value={discountValue} onChange={setDiscountValue} type="number" /></div>}{selectedSchema.show_notes !== false && <label className="mt-6 block text-xs font-black uppercase tracking-[0.16em]">Notes<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className="mt-2 w-full resize-y border border-slate-300 px-3 py-2 text-sm font-normal normal-case outline-none" /></label>}</div>
                {selectedSchema.show_totals !== false && <div className="self-end text-sm"><div className="flex justify-between py-2"><span>Subtotal</span><span>{money(subtotal)}</span></div>{selectedSchema.show_charges !== false && <><div className="flex justify-between py-2"><span>Discount</span><span>{money(discountValue)}</span></div><div className="flex justify-between py-2"><span>Tax</span><span>{money(taxAmount)}</span></div><div className="flex justify-between py-2"><span>Shipping</span><span>{money(shippingAmount)}</span></div></>}<div className="mt-2 flex justify-between border-t border-slate-500 py-4 text-lg font-black"><span>{selectedSchema.total_label || "Total due"}</span><span>{money(total)}</span></div></div>}
              </div>}
            </article>

            <section className="mt-5 rounded-md border border-dark-border bg-dark-bg2 p-4 text-dark-text">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wide">Viktor request</h3>
                  {requestId ? <>
                    <div className="mt-2 font-mono text-xs text-dark-text2">{requestId}</div>
                    <div className="mt-1 text-sm">Status: <b>{requestStatus}</b></div>
                    {outputLink && <a href={outputLink} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-dark-accent">Open preview/output <ExternalLink className="h-4 w-4" /></a>}
                  </> : <p className="mt-1 text-sm text-dark-text2">Preview creates a draft for human review. Nothing is emailed.</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {requestId ? <>
                    {!editingRevision && !hasUnreviewedChanges && <button type="button" onClick={editInvoice} disabled={submitting || !canEdit} className="cursor-pointer rounded-md border border-dark-border px-4 py-2 text-sm font-semibold transition-colors duration-150 hover:bg-dark-bg3 disabled:opacity-50">Edit invoice</button>}
                    {(editingRevision || hasUnreviewedChanges) && <button type="button" onClick={() => void submit("preview")} disabled={submitting || !canEdit} className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-dark-accent px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 disabled:opacity-50" aria-busy={submitting}>{submitting && <Clock className="h-4 w-4" />} {submitting ? "Reviewing…" : "Preview new revision"} </button>}
                    <button type="button" onClick={() => void submit("finalize")} disabled={editingRevision || submitting || !canEdit || !canFinalize} className="cursor-pointer rounded-md bg-dark-accent px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40">Finalize</button>
                  </> : <button type="button" onClick={() => void submit("preview")} disabled={submitting || !canEdit} className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-dark-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors duration-150 disabled:opacity-50" aria-busy={submitting}>{submitting && <Clock className="h-4 w-4" />} {submitting ? "Reviewing…" : "Generate preview"} </button>}
                </div>
              </div>
              {trackingError && <div role="status" className="mt-3 flex items-center gap-2 text-xs text-dark-text2">
                <span>{trackingError}</span>
                {trackingRetryAvailable && <button type="button" onClick={() => setTrackingAttempt(attempt => attempt + 1)} className="cursor-pointer rounded-md border border-dark-border px-2 py-1 font-semibold text-dark-accent transition-colors duration-150 hover:bg-dark-bg3">Retry</button>}
              </div>}
              {hasUnreviewedChanges ? <p className="mt-3 text-xs text-dark-text2">The invoice has changed. Preview the new revision before finalizing.</p> : requestId && submittedAction === "preview" && !canFinalize && <p className="mt-3 text-xs text-dark-text2">Finalize unlocks when the preview has an output and status is Needs review.</p>}
              {!canEdit && <p className="mt-2 text-xs text-dark-text2">You have view-only access and cannot create invoice requests.</p>}
            </section>
          </>}</PageLoadingBoundary>}
        </div>
      </main>
      <footer className="flex justify-end border-t border-slate-300 bg-white px-5 py-3"><button onClick={onClose} className="border border-slate-300 px-4 py-2 text-sm font-bold hover:bg-slate-50">Close</button></footer>
    </div>
  </div>;
}
