import ColorableTable from "../../table/ColorableTable";
/*
 * The pop-up tabs that tasks, steps and audit checks share: comment box,
 * checklist, tags, activity and files. Each takes plain data plus callbacks,
 * so the same tab works whichever record it belongs to.
 */
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { ConfirmDialog } from "../../customer-master/ConfirmDialog";
import { Check, ExternalLink, FileSpreadsheet, FileText, Film, Folder, Image as ImageIcon, Link2, Pencil, Plus, Send, Trash2, LayoutGrid, Rows3, Sheet } from "lucide-react";
import { RowMenu, type MenuItem } from "../RowMenu";
import { Avatar, ViewSwitch } from "../ui";
import { appliedDesign } from "../../task_template/design/design";
import {
  APPROVAL_STATUSES, approvalKey, newClientId, percent, timeAgo, workAssets,
  type ActivityEntry, type Approval, type Asset, type AssetKind, type Assets, type ChecklistItem, type StepFile,
} from "../model";

// ---------------------------------------------------------------- small inputs
/** One-line input that adds an item on Enter (and keeps Escape to itself). */
const IMAGE_LINK = /\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i;
const VIDEO_LINK = /\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i;
/** What is wrong with a pasted link. Links without a file ending (Drive, Dropbox) are allowed in any slot. */
function linkProblem(text: string, kind: "source" | "images" | "videos"): string | null {
  let url: URL;
  try { url = new URL(text); } catch { return "Enter a valid link starting with http:// or https://"; }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) return "Enter a valid link starting with http:// or https://";
  if (kind === "images" && VIDEO_LINK.test(url.pathname)) return "This is a video link. Add it under Work videos.";
  if (kind === "videos" && IMAGE_LINK.test(url.pathname)) return "This is an image link. Add it under Work images.";
  return null;
}

const COMMENT_MAX = 5000; // the server's limit

export function AddInput({ placeholder, onAdd, icon = <Plus size={15} />, disabled, validate }: {
  placeholder: string; onAdd: (text: string) => void | Promise<unknown>; icon?: ReactNode; disabled?: boolean;
  /** Returns an error message to show instead of adding (the text stays so it can be fixed). */
  validate?: (text: string) => string | null;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const submit = () => {
    const text = value.trim();
    if (!text) return;
    const problem = validate?.(text);
    if (problem) { setError(problem); return; }
    setValue("");
    void onAdd(text);
  };
  if (disabled) return null;
  return (
    <>
    <label className={`tm-inline-add ${error ? "bad" : ""}`}>
      {icon}
      <input data-esc-local autoComplete="off" value={value} placeholder={placeholder} aria-label={placeholder} aria-invalid={Boolean(error)}
        onChange={(e) => { setValue(e.target.value); setError(""); }}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") { e.nativeEvent.stopPropagation(); if (value) setValue(""); else e.currentTarget.blur(); } }} />
      {value.trim() && <button type="button" className="tm-btn sm" onClick={submit}>Add</button>}
    </label>
    {error && <p role="alert" className="tm-fielderr">{error}</p>}
    </>
  );
}

/** Text that turns into an input on demand (rename in place). */
export function InlineRename({ value, onSave, onCancel, placeholder, max = 80 }: { value: string; onSave: (text: string) => void; onCancel: () => void; placeholder?: string; max?: number }) {
  const [text, setText] = useState(value);
  const finish = () => {
    const next = text.trim();
    if (next && next !== value) onSave(next); else onCancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") finish();
    if (event.key === "Escape") { event.nativeEvent.stopPropagation(); onCancel(); }
  };
  return (
    <input data-esc-local autoComplete="off" autoFocus value={text} onChange={(e) => setText(e.target.value)} onBlur={finish} onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()} aria-label={placeholder || "New name"} placeholder={placeholder} maxLength={max}
      className="h-8 min-w-0 flex-1 rounded-md border border-dark-accent/60 bg-dark-bg2 px-2 text-xs text-dark-text outline-none" />
  );
}

// ---------------------------------------------------------------- comment box
export function CommentBox({ onPost }: { onPost: (body: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const post = async () => {
    const body = value.trim();
    if (!body || busy || body.length > COMMENT_MAX) return;
    setBusy(true);
    const ok = await onPost(body);
    setBusy(false);
    if (ok) { setValue(""); setOpen(false); }
  };
  return (
    <div className={`tm-comment ${open ? "open" : ""}`}>
      <textarea data-esc-local rows={open ? 4 : 1} value={value} placeholder="Write a comment…" aria-label="Write a comment"
        onFocus={() => setOpen(true)} onBlur={() => { if (!value.trim()) setOpen(false); }} onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void post();
          if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setValue(""); e.currentTarget.blur(); }
        }} />
      {open && (
        <div className="tm-cbar">
          {value.trim().length > COMMENT_MAX
            ? <span role="alert" className="tm-fielderr">Too long: {value.trim().length.toLocaleString()} characters. A comment can be {COMMENT_MAX.toLocaleString()} at most.</span>
            : <span>Ctrl + Enter to post</span>}
          <button type="button" className="tm-btn sm" disabled={!value.trim() || busy || value.trim().length > COMMENT_MAX} onMouseDown={(e) => e.preventDefault()} onClick={() => void post()}>
            <Send size={13} />{busy ? "Posting…" : "Comment"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- checklist
/** The server keeps each checklist item / subtask to 500 characters. */
const ITEM_MAX = 500;
export function ChecklistTab({ items, canEdit, onToggle, onAdd, onRename, onMove, onDelete, title = "Rules", hint = "Simple ticks, separate from subtasks", placeholder = "Add a rule, then Enter" }: {
  items: ChecklistItem[]; canEdit: boolean; title?: string; hint?: string; placeholder?: string;
  onToggle: (item: ChecklistItem) => void; onAdd: (text: string, id: string) => void; onRename: (item: ChecklistItem, text: string) => void;
  onMove: (item: ChecklistItem, index: number) => void; onDelete: (item: ChecklistItem) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  // Deleting a rule asks first; it then goes to Settings › Recycle Bin.
  const [deleting, setDeleting] = useState<ChecklistItem | null>(null);
  const [view, setView] = useState<"sheet" | "table" | "board">(() => {
    try { const saved = localStorage.getItem("tdo.task_management.checklist_view"); return saved === "board" || saved === "sheet" ? saved : appliedDesign().views?.checklist ?? "sheet"; } // Grouping hidden (Loom review): a saved one falls back to Sheet.
    catch { return "sheet"; }
  });
  const done = items.filter((item) => item.done).length;
  const groups = [{ label: "Open", done: false, items: items.filter(item => !item.done) }, { label: "Done", done: true, items: items.filter(item => item.done) }];
  const text = (item: ChecklistItem) => renaming === item.id
    ? <InlineRename value={item.text} onSave={(value) => { setRenaming(null); onRename(item, value); }} onCancel={() => setRenaming(null)} />
    : <span className="tm-cktext">{item.text}</span>;
  const tick = (item: ChecklistItem) => <button type="button" className={`tm-ckb ${item.done ? "on" : ""}`} disabled={!canEdit} aria-pressed={item.done}
    aria-label={item.done ? `Untick ${item.text}` : `Tick ${item.text}`} onClick={() => onToggle(item)}>{item.done && <Check size={13} strokeWidth={3} />}</button>;
  const menu = (item: ChecklistItem) => {
    const index = items.findIndex(candidate => candidate.id === item.id);
    const actions: MenuItem[] = [
      { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(item.id) },
      { label: "Move up", onSelect: () => onMove(item, index - 1), disabled: index === 0 },
      { label: "Move down", onSelect: () => onMove(item, index + 1), disabled: index === items.length - 1 },
      { separator: true },
      { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeleting(item) },
    ];
    return canEdit ? <RowMenu items={actions} label={`Actions for ${item.text}`} alwaysVisible /> : null;
  };
  return <div className="space-y-3">
    {deleting && <ConfirmDialog open title={`Delete this ${title === "Rules" ? "rule" : "item"}?`}
      detail={`“${deleting.text}” is removed from this task. An admin can restore it from Settings › Recycle Bin.`}
      confirmLabel="Delete" cancelLabel="Cancel" confirmVariant="solid" size="md"
      onCancel={() => setDeleting(null)} onConfirm={() => { const item = deleting; setDeleting(null); onDelete(item); }} />}
    <div className="tm-head2">
      <div><b>{title}</b><small>{items.length ? `${done} of ${items.length} done` : hint}</small></div>
      {items.length > 0 && <span className="tm-prog"><span className="tm-bar" style={{ width: 120 }}><span style={{ width: `${percent(done, items.length)}%` }} /></span>{percent(done, items.length)}%</span>}
    </div>
    <div className="tm-vbar"><ViewSwitch label="Rules view" value={view} onChange={next => {
      setView(next); try { localStorage.setItem("tdo.task_management.checklist_view", next); } catch { /* Storage is optional. */ }
    }} options={[
      { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
      // Hidden for now, kept for later: { key: "table", label: "Grouping", icon: <Rows3 size={15} /> },
      { key: "board", label: "Board", icon: <LayoutGrid size={15} /> },
    ]} /></div>
    {view === "sheet" ? <div className="tm-sheet tm-checklist-sheet"><ColorableTable id="popup-parts-1"><table aria-label="Rules sheet">
      <thead><tr><th className="w-14">Done</th><th>Rule</th><th className="w-28">Status</th><th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{items.map(item => <tr key={item.id} className={item.done ? "tm-checklist-done" : ""}>
        <td>{tick(item)}</td><td>{text(item)}</td><td>{item.done ? "Done" : "Open"}</td><td>{menu(item)}</td>
      </tr>)}{!items.length && <tr><td colSpan={4} className="tm-muted">No rules.</td></tr>}</tbody>
    </table></ColorableTable></div> : <div className={view === "board" ? "tm-checklist-board" : "tm-checklist-groups"}>
      {groups.map(group => <section key={group.label} className="tm-checklist-group" aria-label={`${group.label} rules`}
        onDragOver={event => { if (canEdit && view === "board") event.preventDefault(); }}
        onDrop={event => {
          if (!canEdit || view !== "board") return;
          event.preventDefault();
          const item = items.find(candidate => candidate.id === event.dataTransfer.getData("application/x-task-checklist"));
          if (item && item.done !== group.done) onToggle(item);
        }}>
        <div className="tm-sh"><b>{group.label}</b><span className="tm-n">{group.items.length}</span></div>
        <ul className="tm-cklist">{group.items.map(item => <li key={item.id} className={item.done ? "done" : ""}
          draggable={canEdit && view === "board" && renaming !== item.id}
          onDragStart={event => event.dataTransfer.setData("application/x-task-checklist", item.id)}>
          {tick(item)}{text(item)}{menu(item)}
        </li>)}</ul>
        {!group.items.length && <p className="tm-muted py-4 text-xs">No {group.label.toLowerCase()} items.</p>}
      </section>)}
    </div>}
    <AddInput placeholder={placeholder} disabled={!canEdit} onAdd={(value) => onAdd(value, newClientId("c"))}
      validate={(value) => (value.length > ITEM_MAX ? `Too long: ${value.length.toLocaleString()} characters. Keep it to ${ITEM_MAX} or fewer.` : null)} />
  </div>;
}

// ---------------------------------------------------------------- tags
export function TagsTab({ tags, suggestions, canEdit, onAdd, onRemove, max = 40 }: {
  tags: string[]; suggestions: string[]; canEdit: boolean; onAdd: (tag: string) => void; onRemove: (tag: string) => void;
  /** The server's tag length limit (Task Management 40, Audit 60). */
  max?: number;
}) {
  const all = useMemo(() => {
    const seen = new Map<string, string>();
    for (const tag of [...tags, ...suggestions]) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [tags, suggestions]);
  const has = (tag: string) => tags.some((t) => t.toLowerCase() === tag.toLowerCase());
  return (
    <>
      <div className="tm-sh"><b>Tags</b><small>{tags.length} selected{canEdit ? " · click to add or remove" : ""}</small></div>
      {all.length > 0 && (
        <div className="tm-taggrid">
          {all.map((tag) => (
            <button key={tag} type="button" className={`tm-tagcell ${has(tag) ? "on" : ""}`} disabled={!canEdit} aria-pressed={has(tag)}
              onClick={() => (has(tag) ? onRemove(tag) : onAdd(tag))}>
              <span className="tm-tcb">{has(tag) && <Check size={11} strokeWidth={3} />}</span>{tag}
            </button>
          ))}
        </div>
      )}
      {!all.length && <div className="tm-empty">No tags yet.{canEdit ? " Type one below." : ""}</div>}
      <AddInput placeholder="New tag, then Enter" disabled={!canEdit} onAdd={onAdd}
        validate={(tag) => (tag.length > max ? `Too long: ${tag.length.toLocaleString()} characters. A tag can be ${max} at most.`
          : has(tag) ? `“${tag}” is already added` : null)} />
    </>
  );
}

// ---------------------------------------------------------------- activity
export function ActivityTab({ entries, onEdit, onDelete }: {
  entries: ActivityEntry[]; onEdit: (entry: ActivityEntry, body: string) => void; onDelete: (entry: ActivityEntry) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // Each starts from what Task Template › Customize published.
  const [filter, setFilter] = useState<"all" | "comments" | "changes">(() => appliedDesign().views?.activity ?? "all");
  const [query, setQuery] = useState("");
  const [oldestFirst, setOldestFirst] = useState(() => appliedDesign().views?.order === "oldest");
  const shown = entries.filter(entry => (filter === "all" || (filter === "comments" ? entry.kind === "comment" : entry.kind !== "comment"))
    && `${entry.actor} ${entry.body}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (oldestFirst ? 1 : -1) * ((Date.parse(a.created_at || "") || 0) - (Date.parse(b.created_at || "") || 0)));
  return (
    <>
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <ViewSwitch label="Activity filter" value={filter} onChange={setFilter} options={[
        { key: "all", label: "All", icon: null }, { key: "comments", label: "Comments", icon: null }, { key: "changes", label: "Changes", icon: null },
      ]} />
      <input type="search" aria-label="Search activity" placeholder="Search activity or person..." className="input-field w-64 max-w-full text-xs" value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label="Activity order" className="input-field !w-auto text-xs" value={oldestFirst ? "oldest" : "newest"} onChange={event => setOldestFirst(event.target.value === "oldest")}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select>
      <span className="text-xs text-dark-text3">{shown.length} of {entries.length}</span>
    </div>
    {!shown.length && <div className="tm-empty">{entries.length ? "No matching activity." : "No activity yet. Comments and changes show here."}</div>}
    <ul className="tm-feed">
      {shown.map((entry) => entry.kind === "comment" ? (
        <li key={entry.id} className="tm-cmt">
          <div className="tm-ch">
            <Avatar name={entry.actor} /><b className="font-medium">{entry.actor}</b>
            <span className="tm-muted text-[12px]">{timeAgo(entry.created_at)}{entry.edited_at ? " · edited" : ""}</span>
            <span className="flex-1" />
            {entry.can_edit && editing !== entry.id && (
              <RowMenu label="Comment actions" items={[
                { label: "Edit", icon: <Pencil size={14} />, onSelect: () => { setEditing(entry.id); setDraft(entry.body); } },
                { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => onDelete(entry) },
              ]} />
            )}
          </div>
          {editing === entry.id ? (
            <div className="flex flex-col gap-2">
              <textarea data-esc-local className="tm-desc !min-h-[72px]" value={draft} autoFocus onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setEditing(null); } }} aria-label="Edit comment" />
              <div className="flex justify-end gap-2">
                <button type="button" className="tm-btn ghost sm" onClick={() => setEditing(null)}>Cancel</button>
                <button type="button" className="tm-btn sm" disabled={!draft.trim()} onClick={() => { onEdit(entry, draft.trim()); setEditing(null); }}>Save</button>
              </div>
            </div>
          ) : <p>{entry.body}</p>}
        </li>
      ) : (
        <li key={entry.id} className="tm-ev"><span className="tm-evd" /><span className="min-w-0 break-words"><b>{entry.actor}</b> {entry.body}
          {entry.report?.tool_name && <small className="tm-muted mt-1 block break-all">Tool: {entry.report.tool_name}</small>}
        </span><span className="tm-muted whitespace-nowrap">{timeAgo(entry.created_at)}</span></li>
      ))}
    </ul>
    </>
  );
}

// ---------------------------------------------------------------- files
const KIND_STYLE: Record<AssetKind, { color: string; label: string }> = {
  source: { color: "#7B68EE", label: "Links & files" },
  images: { color: "#FFAB00", label: "Work images" },
  videos: { color: "#A25DDC", label: "Work videos" },
};

function fileIcon(url: string, kind: AssetKind) {
  if (url.includes("docs.google.com/spreadsheets")) return { icon: <FileSpreadsheet size={17} />, color: "#0F9D58", type: "Google Sheet" };
  if (url.includes("docs.google.com/document")) return { icon: <FileText size={17} />, color: "#4285F4", type: "Google Doc" };
  if (url.includes("drive.google.com/drive/folders")) return { icon: <Folder size={17} />, color: "#87909E", type: "Drive folder" };
  if (kind === "videos") return { icon: <Film size={17} />, color: "#A25DDC", type: "Video" };
  if (kind === "images") return { icon: <ImageIcon size={17} />, color: "#FFAB00", type: "Image" };
  return { icon: <Link2 size={17} />, color: "#7B68EE", type: "Link" };
}

/** Legacy uploads live inside the task row; they are fetched with the user's
 *  token only when shown, never shipped with the board. */
function useAuthedBlob(url: string, enabled: boolean) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let made: string | null = null;
    fetch(url, { headers: { Authorization: `Bearer ${localStorage.getItem("tdo_token") || ""}` } })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => { if (alive && blob) { made = URL.createObjectURL(inert(blob)); setBlobUrl(made); } })
      .catch(() => undefined);
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [url, enabled]);
  return blobUrl;
}

/** Files that could run script in our origin (SVG, HTML, XML) open as a download instead. */
const inert = (blob: Blob) => (/svg|html|xml|javascript/i.test(blob.type) ? new Blob([blob], { type: "application/octet-stream" }) : blob);

/** A work file's picture: legacy inline files load with the user's token. */
export function AssetPreview({ asset }: { asset: Asset }) {
  const blob = useAuthedBlob(asset.url, Boolean(asset.inline));
  const src = asset.inline ? blob : asset.url;
  if (asset.kind === "videos" || asset.isVideo) return src ? <video src={src} muted preload="metadata" className="h-full w-full object-cover" /> : <Film size={22} aria-hidden />;
  return src ? <img src={src} alt={asset.name} loading="lazy" decoding="async" /> : <ImageIcon size={22} aria-hidden />;
}

function FileRow({ asset, approval, review, canEdit, canReview = canEdit, onRemove, onRename, onApproval }: {
  asset: Asset | StepFile; approval?: Approval; review: boolean; canEdit: boolean; canReview?: boolean;
  onRemove: () => void; onRename: (name: string) => void; onApproval?: (patch: Partial<Approval>) => void;
}) {
  const kind = ("kind" in asset ? asset.kind : "source") as AssetKind;
  const inline = "inline" in asset && Boolean(asset.inline);
  // Only image thumbnails load up front; other inline files load when opened.
  const blob = useAuthedBlob(asset.url, inline && kind === "images");
  const href = inline ? blob : asset.url;
  const openInline = () => {
    const tab = window.open("", "_blank");
    fetch(asset.url, { headers: { Authorization: `Bearer ${localStorage.getItem("tdo_token") || ""}` } })
      .then((response) => (response.ok ? response.blob() : Promise.reject()))
      .then((file) => { if (tab) tab.location.href = URL.createObjectURL(inert(file)); })
      .catch(() => tab?.close());
  };
  const look = fileIcon(asset.url, kind);
  const [renaming, setRenaming] = useState(false);
  const added = "addedAt" in asset ? asset.addedAt : "added_at" in asset ? asset.added_at : undefined;
  const thumb = kind === "images" ? (inline ? blob : asset.url) : null;
  const menu: MenuItem[] = [
    { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(true) },
    { separator: true },
    { label: "Remove", icon: <Trash2 size={14} />, danger: true, onSelect: onRemove },
  ];
  return (
    <div className="tm-fx-row">
      <span className="tm-fx-name">
        <span className="tm-fx-ic" style={{ ["--c" as string]: look.color }}>
          {thumb ? <img src={thumb} alt="" loading="lazy" decoding="async" /> : look.icon}
        </span>
        <span className="min-w-0">
          {renaming
            ? <InlineRename value={asset.name} onSave={(name) => { setRenaming(false); onRename(name); }} onCancel={() => setRenaming(false)} />
            : <b title={asset.name}>{asset.name}</b>}
          <small>{look.type}{added ? ` · ${timeAgo(added)}` : ""}</small>
        </span>
      </span>
      <span>
        {review && approval && onApproval ? (
          <span className="tm-approve">
            <label><input type="checkbox" checked={approval.m1} disabled={!canReview} onChange={(e) => onApproval({ m1: e.target.checked })} />M1</label>
            <label><input type="checkbox" checked={approval.m2} disabled={!canReview} onChange={(e) => onApproval({ m2: e.target.checked })} />M2</label>
            <span className="tm-spill" style={{ ["--c" as string]: approval.status === "Approved" ? "#00B884" : approval.status === "Rejected" ? "#E5484D" : approval.status === "Changes Requested" ? "#F7A41D" : "#87909E" }}>{approval.status}</span>
          </span>
        ) : <span className="tm-muted text-[12px]">{KIND_STYLE[kind].label}</span>}
      </span>
      <span>
        {href
          ? <a className="tm-ibtn" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${asset.name}`} title="Open"><ExternalLink size={15} /></a>
          : inline
            ? <button type="button" className="tm-ibtn" onClick={openInline} aria-label={`Open ${asset.name}`} title="Open"><ExternalLink size={15} /></button>
            : <span className="tm-ibtn opacity-40" aria-hidden><ExternalLink size={15} /></span>}
      </span>
      <span>{canEdit && <RowMenu items={menu} label={`Actions for ${asset.name}`} alwaysVisible />}</span>
    </div>
  );
}

/** Task-level files: the existing task_assets lists and their approvals. */
export function TaskFilesTab({ files, approvals, canEdit, canReview, onAdd, onRemove, onRename, onApproval, onApproveAll, recordLabel = "this task" }: {
  files: Assets; approvals: Record<string, Approval>; canEdit: boolean; canReview: boolean;
  onAdd: (kind: AssetKind, url: string, id: string) => void; onRemove: (asset: Asset) => void; onRename: (asset: Asset, name: string) => void;
  onApproval: (key: string, patch: Partial<Approval>, asset: Asset) => void; onApproveAll: (status: (typeof APPROVAL_STATUSES)[number]) => void;
  recordLabel?: string;
}) {
  const work = workAssets(files);
  const total = files.source.length + work.length;
  const approved = work.filter((asset, position) => approvals[approvalKey(asset, position)]?.status === "Approved").length;
  return (
    <>
      <div className="tm-head2">
        <div><b>Files & Google Sheets</b><small>{total} linked to {recordLabel}</small></div>
      </div>
      {(["source", "images", "videos"] as AssetKind[]).map((kind) => {
        const list = files[kind];
        if (!list.length && kind !== "source" && !canEdit) return null;
        return (
          <section key={kind} className="flex flex-col gap-2">
            <div className="tm-head2">
              <div className="tm-sh"><b>{KIND_STYLE[kind].label}</b><span className="tm-n">{list.length}</span></div>
              {kind !== "source" && work.length > 0 && kind === "images" && canReview && (
                <div className="tm-row">
                  <span className="tm-muted text-[12px]">{approved}/{work.length} approved</span>
                  <button type="button" className="tm-btn sm ok" onClick={() => onApproveAll("Approved")}>Approve all</button>
                  <button type="button" className="tm-btn sm warn" onClick={() => onApproveAll("Changes Requested")}>Request changes</button>
                  <button type="button" className="tm-btn sm bad" onClick={() => onApproveAll("Rejected")}>Reject</button>
                </div>
              )}
            </div>
            {list.length > 0 && (
              <div className="tm-fx-list">
                <div className="tm-fx-row th"><span>Name</span><span>{kind === "source" ? "Type" : "Review"}</span><span>Open</span><span /></div>
                {list.map((asset) => {
                  const position = work.indexOf(asset);
                  const key = position >= 0 ? approvalKey(asset, position) : "";
                  return (
                    <FileRow key={asset.id} asset={asset} review={kind !== "source"} canEdit={canEdit} canReview={canReview}
                      approval={key ? approvals[key] ?? { m1: false, m2: false, status: "Pending" } : undefined}
                      onApproval={key ? (patch) => onApproval(key, patch, asset) : undefined}
                      onRemove={() => onRemove(asset)} onRename={(name) => onRename(asset, name)} />
                  );
                })}
              </div>
            )}
            <AddInput validate={(url) => linkProblem(url, kind)} placeholder={kind === "source" ? "Paste a Google Sheet, Doc, Drive or any link, then Enter" : `Paste ${kind === "images" ? "an image" : "a video"} link, then Enter`}
              icon={<Link2 size={15} />} disabled={!canEdit} onAdd={(url) => onAdd(kind, url, newClientId("f"))} />
          </section>
        );
      })}
    </>
  );
}

/** The Overview's little files area (owner's Loom): the latest few files, opened, renamed or removed
 *  in place, and a box to paste one more. Everything else stays in the Files & Sheets tab. */
const MINI_FILES = 5;
export function FilesMini({ files, canEdit, onAdd, onRemove, onRename, onSeeAll }: {
  files: Assets; canEdit: boolean; onAdd: (url: string, id: string) => void; onRemove: (asset: Asset) => void; onRename: (asset: Asset, name: string) => void;
  /** Opens the Files & Sheets tab (left out when that tab is hidden). */
  onSeeAll?: () => void;
}) {
  const all = [...files.source, ...files.images, ...files.videos];
  const shown = all.slice(-MINI_FILES).reverse();
  return (
    <section className="tm-ov-files" aria-label="Files">
      <div className="tm-sh"><b>Files</b><span className="tm-n">{all.length}</span>
        {onSeeAll && all.length > 0 && <button type="button" className="tm-link ml-auto text-xs" onClick={onSeeAll}>{all.length > MINI_FILES ? `See all ${all.length}` : "Open Files & Sheets"}</button>}</div>
      {shown.length > 0 && (
        <div className="tm-fx-list tm-fx-mini">
          {shown.map((asset) => <FileRow key={asset.id} asset={asset} review={false} canEdit={canEdit} onRemove={() => onRemove(asset)} onRename={(name) => onRename(asset, name)} />)}
        </div>
      )}
      {!all.length && !canEdit && <p className="tm-muted text-xs">No files yet.</p>}
      <AddInput validate={(url) => linkProblem(url, "source")} placeholder="Paste a Google Sheet, Doc, Drive or any link, then Enter" icon={<Link2 size={15} />}
        disabled={!canEdit} onAdd={(url) => onAdd(url, newClientId("f"))} />
    </section>
  );
}

/** Step-level files: a simple list kept inside the step. */
export function StepFilesTab({ files, canEdit, onAdd, onRemove, onRename }: {
  files: StepFile[]; canEdit: boolean; onAdd: (url: string, id: string) => void; onRemove: (file: StepFile) => void; onRename: (file: StepFile, name: string) => void;
}) {
  return (
    <>
      <div className="tm-head2"><div><b>Files & Google Sheets</b><small>{files.length} linked to this step</small></div></div>
      {files.length > 0 && (
        <div className="tm-fx-list">
          <div className="tm-fx-row th"><span>Name</span><span>Type</span><span>Open</span><span /></div>
          {files.map((file) => <FileRow key={file.id} asset={file} review={false} canEdit={canEdit} onRemove={() => onRemove(file)} onRename={(name) => onRename(file, name)} />)}
        </div>
      )}
      {!files.length && !canEdit && <div className="tm-empty">No files yet.</div>}
      <AddInput validate={(url) => linkProblem(url, "source")} placeholder="Paste a Google Sheet, Doc, Drive or any link, then Enter" icon={<Link2 size={15} />} disabled={!canEdit} onAdd={(url) => onAdd(url, newClientId("f"))} />
    </>
  );
}
