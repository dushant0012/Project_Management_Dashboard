import ColorableTable from "../table/ColorableTable";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ImageOff } from "lucide-react";
import { ColumnPill } from "../ColumnPill";
import { Modal } from "../panel/Modal";
import { inventoryHistoryApi, type InventoryAssignees, type InventoryCheck, type InventoryEntry, type InventoryGroup, type InventoryPage, type InventoryProduct, type InventoryWorkspace, type CheckDestination, type UpdateInventoryCheck } from "../../lib/inventoryHistoryApi";
import { button, cell, control, EntryTable, HeadingCell, linkButton, Loading, Message, Pagination, quantity, recorded, day, recordSurface, safeLink, safeOrigin, SourceLink, Tabs, timestamp, headerBadge, sectionTitle } from "./presentation";

export type WorkspaceTab = "overview" | "variants" | "product" | "check";
const tabs = [{ key: "overview", label: "Overview" }, { key: "variants", label: "Variant history" }, { key: "product", label: "Product details" }, { key: "check", label: "Assign a check" }] as const;
const panel = `${recordSurface} p-4`;
const heading = "text-sm font-semibold text-dark-text sm:text-xs";
const factGrid = "grid min-w-0 gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))]";

function ProductImage({ product, compact = false }: { product: NonNullable<InventoryProduct["product"]>; compact?: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = safeLink(product.image_url);
  const size = compact ? "h-20 w-16" : "h-40 w-32";
  return src && !failed ? (
    <img src={src} alt={product.title} onError={() => setFailed(true)} loading="lazy" className={`${size} max-w-full shrink-0 rounded-md bg-dark-bg3 object-contain`} />
  ) : (
    <div className={`${size} flex max-w-full shrink-0 flex-col items-center justify-center gap-2 rounded-md bg-dark-bg3 p-2 text-center text-dark-text2`}>
      <ImageOff size={20} aria-hidden="true" />
      <span className={compact ? "sr-only" : "text-xs"}>Product image unavailable</span>
    </div>
  );
}

function ProductDetails({ data, compact = false, onDetails }: { data: InventoryProduct; compact?: boolean; onDetails?: () => void }) {
  const [page, setPage] = useState(1);
  const product = data.product;
  if (!product) return (
    <section className={panel}>
      <h3 className="mb-3 min-w-0"><span className={sectionTitle}>Product details</span></h3>
      <p className={heading}>No confirmed product match</p>
      <p className="mt-2 text-dark-text2">{data.status === "ambiguous" ? "More than one product may match these variants. The recorded history remains available." : "Product details will appear when these variants have a confirmed match."}</p>
    </section>
  );
  return (
    <section className={panel}>
      <h3 className="mb-3 min-w-0"><span className={sectionTitle}>Product details</span></h3>
      <div className={`flex min-w-0 items-start gap-4 ${compact ? "" : "flex-wrap"}`}>
        <ProductImage key={product.image_url} product={product} compact={compact} />
        <div className={`min-w-0 flex-1 ${compact ? "" : "basis-56"}`}>
          <h4 className={heading}>{product.title}</h4>
          <div className="mt-1 text-dark-text2">{product.store}{product.vendor ? ` · ${product.vendor}` : ""}</div>
          {compact ? (
            <button type="button" className={`${linkButton} mt-2`} onClick={onDetails}>View product details</button>
          ) : <>
            {product.message && <p role="status" className="mt-2 text-dark-text2">{product.message}</p>}
            <dl className={`${factGrid} mt-3`}>
              {product.options.map(option => <div key={option.name} className="min-w-0">
                <dt className="font-medium text-dark-text2">{option.name}</dt>
                <dd className="mt-1 break-words">{option.values.join(", ") || "Unknown"}</dd>
              </div>)}
            </dl>
            {!product.options.length && <p className="mt-2 text-dark-text2">Product options are unavailable.</p>}
          </>}
          {/* Admin, storefront and TDO dashboard links in both the overview card and the full tab (guide p.5). */}
          <div className="mt-2 flex flex-wrap gap-x-3">
            <SourceLink href={product.links.storefront}>Storefront</SourceLink>
            <SourceLink href={product.links.admin}>Shopify admin</SourceLink>
            <SourceLink href={product.links.dashboard}>Product dashboard</SourceLink>
          </div>
        </div>
      </div>
      {!compact && <section className="mt-4 min-w-0 border-t border-dark-border pt-4">
        <h4 className="mb-3 min-w-0"><span className={sectionTitle}>Current Shopify quantities</span></h4>
        <div role="region" aria-label="Current Shopify variant quantities" tabIndex={0} className="min-w-0 max-w-full overflow-x-auto rounded-md border border-dark-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent">
          <ColorableTable id="InventoryStyleWorkspace-1"><table className="w-full min-w-[640px] text-xs">
            <thead><tr><HeadingCell tone="indigo">Variant / options</HeadingCell><HeadingCell tone="emerald" numeric>Current Shopify quantity</HeadingCell><HeadingCell tone="slate">Store / location / fetched</HeadingCell></tr></thead>
            <tbody>{product.variants.slice((page - 1) * 10, page * 10).map(variant => (
              <tr key={variant.variant_id || variant.sku} className="border-b border-dark-border/50 last:border-0 h-10">
                <td className={`${cell} text-center`}>
                  <div className="break-all font-medium">{variant.sku}</div>
                  {variant.options.map(option => <div key={option.name} className="mt-1 text-dark-text2">{option.name}: {option.value}</div>)}
                </td>
                <td className={`${cell} text-center tabular-nums`}>{quantity(variant.current_quantity)}</td>
                <td className={`${cell} text-center`}>{product.store}<div className="mt-1 text-dark-text2">{recorded(variant.location)}</div><div className="mt-1 text-dark-text2">{timestamp(variant.fetched_at)}</div></td>
              </tr>
            ))}</tbody>
          </table></ColorableTable>
        </div>
        {!product.variants.length && <p className="mt-2 text-dark-text2">Current variant quantities are unavailable.</p>}
        {product.variants.length > 10 && <Pagination page={page} pageSize={10} total={product.variants.length} onChange={setPage} noun="Shopify variants" />}
      </section>}
    </section>
  );
}

export function CheckForm({ style, group, entry, existing, canCreate, origin, onSaved, onBusy }: { style: string; group: InventoryGroup | null; entry?: InventoryEntry | null; existing?: InventoryCheck | null; canCreate: boolean; origin?: string | null; onSaved: (check: InventoryCheck) => void; onBusy: (busy: boolean) => void }) {
  const [directory, setDirectory] = useState<InventoryAssignees | null>(null);
  const [directoryError, setDirectoryError] = useState(false), [retry, setRetry] = useState(0);
  const [destination, setDestination] = useState<CheckDestination>(existing?.destination || "inventory_check");
  const [owner, setOwner] = useState(existing?.assignee_id ? String(existing.assignee_id) : "");
  const [description, setDescription] = useState(existing?.description || "");
  const [note, setNote] = useState(existing?.note || "");
  const options = existing?.skus || (entry ? [entry.sku] : group?.skus || []);
  const [skus, setSkus] = useState<string[]>(options);
  const [saving, setSaving] = useState(false), [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const requestId = useRef(crypto.randomUUID()), pending = useRef(false), mounted = useRef(true);
  // The values this form was filled from. Only fields the user changed from this
  // baseline are sent, so a newer server value in an untouched field is never overwritten.
  const baseline = useRef(existing);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController(); let ignore = false;
    setDirectoryError(false);
    inventoryHistoryApi.assignees(controller.signal).then(result => { if (!ignore) setDirectory(result); }).catch(() => { if (!ignore) setDirectoryError(true); });
    return () => { ignore = true; controller.abort(); };
  }, [retry]);
  const editable = existing ? existing.can_edit : canCreate && Boolean(directory?.can_create_checks);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !editable) return;
    if (!description.trim() || !owner || !skus.length || (!existing && !group && !entry)) { setError("Choose an assignee, describe the check and select its affected variants."); return; }
    pending.current = true; setSaving(true); onBusy(true); setError("");
    try {
      let result: InventoryCheck;
      if (existing) {
        const base = baseline.current ?? existing, changed: UpdateInventoryCheck = {};
        if (Number(owner) !== base.assignee_id) changed.assignee_id = Number(owner);
        if (description.trim() !== base.description) changed.description = description.trim();
        if (note !== base.note) changed.note = note;
        if (destination !== base.destination) changed.destination = destination;
        result = Object.keys(changed).length ? await inventoryHistoryApi.updateCheck(existing.id, changed) : existing;
      } else {
        result = await inventoryHistoryApi.createCheck({ request_id: requestId.current, style, group_id: entry?.group_id || group?.id, event_ids: entry ? [entry.id] : [], skus, destination, assignee_id: Number(owner), description: description.trim(), note, ...(safeOrigin(origin) ? { origin_url: safeOrigin(origin)! } : {}) });
      }
      if (mounted.current) { setUnconfirmed(false); onSaved(result); }
    } catch (failure) {
      if (mounted.current) {
        const rejected = typeof failure === "object" && failure !== null && "status" in failure && [400, 403, 404, 422].includes(Number(failure.status));
        setUnconfirmed(!rejected);
        if (rejected) requestId.current = crypto.randomUUID();
        setError(rejected ? "The check could not be saved. Review the assignee and details, then try again." : "We could not confirm this save. Retry to confirm the same request; your details are preserved.");
      }
    }
    finally { pending.current = false; if (mounted.current) { setSaving(false); onBusy(false); } }
  }

  const originLink = safeOrigin(existing?.origin_url || origin);
  return (
    <form onSubmit={save} className={`${panel} space-y-4 text-sm sm:text-xs`}>
      <h3 className="min-w-0"><span className={sectionTitle}>{existing ? "Assigned check" : "Check this recorded update"}</span></h3>
      {entry && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dark-border2 bg-dark-bg3 p-2.5">
        <div className="min-w-0"><div className="break-all font-medium">{entry.sku}</div><div className="mt-1 text-dark-text2">Recorded date: {day(entry.recorded_date) || recorded(entry.recorded_date_raw)}</div></div>
        <SourceLink href={entry.source_url}>Original Slack instruction</SourceLink>
      </div>}
      {originLink && <SourceLink href={originLink}>Open originating work</SourceLink>}
      {directoryError && <Message retry={() => setRetry(value => value + 1)}>The team directory could not be loaded.</Message>}
      {!editable && <p role="status" className="text-dark-text2">{directory === null && !directoryError ? "Loading assignment options…" : "Your account can view this check. Editing requires assignment access."}</p>}
      <div className={factGrid}>
        <label className="block min-w-0 font-medium">Send to
          <select className={`${control} mt-1.5 w-full`} value={destination} disabled={!editable || saving || unconfirmed} onChange={event => setDestination(event.target.value as CheckDestination)}>
            {(directory?.destinations || [{ key: "inventory_check", label: "Inventory check" }, { key: "listings", label: "Listings" }, { key: "out_of_stock", label: "Out of Stock investigation" }]).map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select>
        </label>
        <label className="block min-w-0 font-medium">Assign to
          <select required className={`${control} mt-1.5 w-full`} value={owner} disabled={!editable || saving || unconfirmed || !directory?.items.length || (existing ? !existing.can_assign : !directory?.can_assign_checks)} onChange={event => setOwner(event.target.value)}>
            <option value="">Choose a team member</option>
            {existing?.assignee_id && !directory?.items.some(item => item.id === existing.assignee_id) && <option value={existing.assignee_id}>{existing.assignee_name}</option>}
            {directory?.items.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
      </div>
      <div className={factGrid}>
        <label className="block min-w-0 font-medium">What needs checking?
          <textarea required rows={3} maxLength={5000} className={`${control} mt-1.5 w-full font-normal`} value={description} disabled={!editable || saving || unconfirmed} onChange={event => setDescription(event.target.value)} />
        </label>
        <label className="block min-w-0 font-medium">Internal note
          <textarea rows={3} maxLength={10000} className={`${control} mt-1.5 w-full font-normal`} value={note} disabled={!editable || saving || unconfirmed} onChange={event => setNote(event.target.value)} />
        </label>
      </div>
      <fieldset className="min-w-0" disabled={!editable || saving || unconfirmed || Boolean(existing)}>
        <legend className="mb-2 font-medium">Affected variants ({skus.length.toLocaleString()})</legend>
        <div className="max-h-44 overflow-y-auto rounded-md border border-dark-border p-1.5">
          <div className="grid [grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))]">
            {options.map(sku => <label key={sku} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-dark-bg3 sm:min-h-8 [@media(pointer:coarse)]:min-h-11">
              <input type="checkbox" checked={skus.includes(sku)} onChange={event => setSkus(current => event.target.checked ? [...current, sku] : current.filter(value => value !== sku))} className="h-4 w-4 shrink-0 accent-dark-accent focus-visible:ring-2 focus-visible:ring-dark-accent" />
              <span className="min-w-0 break-all font-medium">{sku}</span>
            </label>)}
          </div>
          {!options.length && <p className="p-2 text-dark-text2">Open a recorded source group to choose its variants.</p>}
        </div>
      </fieldset>
      {error && <p role="alert" className="rounded-md border border-dark-border2 bg-dark-bg3 p-2.5">{error}</p>}
      <button type="submit" disabled={!editable || saving || !description.trim() || !owner || !skus.length} className={`${button} border-dark-accent text-dark-accent`} aria-busy={saving}>{saving ? "Saving…" : existing ? "Save changes" : "Save check"}</button>
      {existing && <dl className={`${factGrid} border-t border-dark-border pt-3 text-dark-text2`}>
        <div><dt>Created by {existing.created_by_name}</dt><dd className="mt-1">{timestamp(existing.created_at)}</dd></div>
        <div><dt>Updated by {existing.updated_by_name}</dt><dd className="mt-1">{timestamp(existing.updated_at)}</dd></div>
      </dl>}
    </form>
  );
}

export default function InventoryStyleWorkspace({ style, groupId, initialTab = "overview", existingCheck, origin, onClose, onChanged }: { style: string; groupId?: string; initialTab?: WorkspaceTab; existingCheck?: InventoryCheck | null; origin?: string | null; onClose: () => void; onChanged: () => void }) {
  const tabsId = useId();
  const [data, setData] = useState<InventoryWorkspace | null>(null), [error, setError] = useState(false), [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<WorkspaceTab>(initialTab), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<InventoryCheck | null>(existingCheck || null), [focusedEntry, setFocusedEntry] = useState<InventoryEntry | null>(null);
  const [feedback, setFeedback] = useState("");
  const [checkLoadError, setCheckLoadError] = useState(false);
  const [sku, setSku] = useState(""), [variantPage, setVariantPage] = useState(1), [snapshotPage, setSnapshotPage] = useState(1);
  const [variants, setVariants] = useState<InventoryPage<InventoryEntry> | null>(null), [variantError, setVariantError] = useState(false), [variantLoading, setVariantLoading] = useState(false);
  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    const controller = new AbortController(); let ignore = false;
    setCheckLoadError(false);
    inventoryHistoryApi.check(editingId, controller.signal).then(check => { if (!ignore) setEditing(check); }).catch(() => { if (!ignore) setCheckLoadError(true); });
    return () => { ignore = true; controller.abort(); };
  }, [editingId, revision]);
  useEffect(() => {
    const controller = new AbortController(); let ignore = false;
    setError(false);
    inventoryHistoryApi.workspace(style, groupId, controller.signal).then(result => { if (!ignore) setData(result); }).catch(() => { if (!ignore) setError(true); });
    return () => { ignore = true; controller.abort(); };
  }, [style, groupId, revision]);
  useEffect(() => {
    if (tab !== "variants" || !data) return;
    const controller = new AbortController(); let ignore = false;
    setVariantLoading(true); setVariantError(false);
    inventoryHistoryApi.variants(style, { sku, page: variantPage, page_size: 10 }, controller.signal).then(result => { if (!ignore) setVariants(result); }).catch(() => { if (!ignore) setVariantError(true); }).finally(() => { if (!ignore) setVariantLoading(false); });
    return () => { ignore = true; controller.abort(); };
  }, [style, sku, variantPage, tab, data, revision]);
  const group = data?.selected_group || null;
  function requestCheck(entry?: InventoryEntry) { setEditing(null); setFocusedEntry(entry || null); setFeedback(""); setTab("check"); }
  function saved(check: InventoryCheck) { setEditing(check); setFeedback("Check saved."); onChanged(); setRevision(value => value + 1); }


  return (
    <Modal title={<span className="block"><span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Inventory history</span><span className="flex items-center gap-2"><span className="text-lg font-bold">{style}</span>{data && <span className={headerBadge}>{data.log_entry_count.toLocaleString()} log entries</span>}</span><span className="mt-0.5 block text-xs font-normal text-dark-text3">All variants in this prefix group · historical records from Sheet1</span></span>} width={1760} formDialog workspace busy={busy} ariaLabel={`${style} inventory history`} onClose={onClose}
      toolbar={<Tabs id={tabsId} variant="workspace" items={tabs} value={tab} onChange={setTab} label="Style workspace" disabled={busy} />}>
      <div role="tabpanel" id={`${tabsId}-panel-${tab}`} aria-labelledby={`${tabsId}-tab-${tab}`} tabIndex={0}
        className="min-w-0 space-y-4 p-4 text-sm text-dark-text [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent sm:p-5 sm:text-xs">
        {safeOrigin(origin) && <SourceLink href={safeOrigin(origin)}>Return to originating work</SourceLink>}
        {feedback && <p role="status" className="rounded-md border border-dark-border2 bg-dark-bg3 p-2.5">{feedback}</p>}
        {checkLoadError && <Message retry={() => setRevision(value => value + 1)}>The check's original records could not be loaded. Please try again.</Message>}
        {error && <Message retry={() => setRevision(value => value + 1)}>{editing ? "The current source group is unavailable. The check's original records are preserved below." : "This style history could not be loaded. Please try again."}</Message>}
        {!data && !error && <Loading label="Loading style history…" kind="record" />}
        {data && tab === "overview" && <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            {group && <section className={panel}>
              <h3 className="mb-3 min-w-0"><span className={sectionTitle}>Latest recorded update</span></h3>
              <dl className="divide-y divide-dark-border">
                {([["Date", day(group.recorded_date) || recorded(group.recorded_date_raw)], ["Requested by", group.requested_by.map(recorded).join(", ") || "Unknown"], ["What / why", group.reasons.map(recorded).join("; ") || "Unknown"]] as const).map(([label, value]) =>
                  <div key={label} className="flex min-w-0 justify-between gap-4 py-2"><dt className="shrink-0 text-dark-text2">{label}</dt><dd className="min-w-0 text-right font-medium tabular-nums">{value}</dd></div>)}
              </dl>
              <p className="mt-3 text-dark-text2">{group.variant_count.toLocaleString()} variants in this source group · {group.log_entry_count.toLocaleString()} historical log entries</p>
              <p className="mt-1 text-dark-text3">Date-only source: this group is one of any updates on that date, not a proven last timestamp.</p>
              <div className="mt-2"><SourceLink href={group.source_url}>Original Slack instruction</SourceLink></div>
            </section>}
            <section className={panel}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0"><span className={sectionTitle}>Recent variant entries</span></h3>
                <button type="button" className={linkButton} onClick={() => setTab("variants")}>See all variant updates</button>
              </div>
              {data.recent_entries.length ? <EntryTable entries={data.recent_entries.slice(0, 5)} selectedGroup={group?.id} onCheck={data.can_create_checks ? requestCheck : undefined} /> : <Message>No variant entries are available for this style.</Message>}
            </section>
          </div>
          <div className="min-w-0 space-y-4">
            <ProductDetails data={data.product} compact onDetails={() => setTab("product")} />
            <section className={panel}>
              <h3 className="min-w-0"><span className={sectionTitle}>Something looks wrong?</span></h3>
              <p className="mb-3 mt-1 text-dark-text2">Request an inventory or listing check.</p>
              <div className="space-y-1.5">
                {group?.checks.map(check => <button type="button" key={check.id} className={`${linkButton} w-full text-left`} onClick={() => { setEditing(check); setTab("check"); }}>{check.description} · {check.assignee_name}</button>)}
                <button type="button" className={`${button} !border-indigo-600 !bg-indigo-600 !text-white hover:!bg-indigo-700`} disabled={!data.can_create_checks || !group} onClick={() => requestCheck()}>Assign a check</button>
              </div>
            </section>
          </div>
        </div>}
        {data && tab === "variants" && <section className={panel}>
          <label className="mb-3 block min-w-0 font-medium sm:max-w-md">Variant
            <select className={`${control} mt-1.5 w-full`} value={sku} onChange={event => { setSku(event.target.value); setVariantPage(1); }}>
              <option value="">All variants</option>
              {data.variant_skus.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          {variantLoading ? <Loading label="Loading variant changes…" /> : variantError ? <Message retry={() => setRevision(value => value + 1)}>Variant history could not be loaded.</Message> : variants?.items.length ? <>
            <EntryTable entries={variants.items} selectedGroup={group?.id} onCheck={data.can_create_checks ? requestCheck : undefined} />
            <Pagination page={variants.page} pageSize={variants.page_size} total={variants.total} onChange={setVariantPage} noun="variant entries" />
          </> : <Message>No recorded changes match this variant.</Message>}
        </section>}
        {data && tab === "product" && <ProductDetails data={data.product} />}
        {tab === "check" && (data || editing) && <CheckForm key={editing ? `check-${editing.id}` : focusedEntry?.id || group?.id || style} style={style} group={group} entry={focusedEntry} existing={editing} canCreate={Boolean(data?.can_create_checks)} origin={origin} onSaved={saved} onBusy={setBusy} />}
        {editing && <section className={panel}>
          <h3 className="mb-3 min-w-0"><span className={sectionTitle}>Original records attached to this check</span></h3>
          {editing.source_snapshot.length ? <>
            <EntryTable entries={editing.source_snapshot.slice((snapshotPage - 1) * 10, snapshotPage * 10)} />
            <Pagination page={snapshotPage} pageSize={10} total={editing.source_snapshot.length} onChange={setSnapshotPage} noun="attached records" />
          </> : <Message>The original recorded details are unavailable.</Message>}
        </section>}
      </div>
    </Modal>
  );
}
