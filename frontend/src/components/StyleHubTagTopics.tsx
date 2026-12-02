import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import BodySkeleton from "./loading/BodySkeleton";
import { useEffect, useRef, useState } from "react";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { TagSheetNote } from "./TagSheetNote";
import { styleHubRequest } from "../lib/stylehubApi";

type Topic = { id: string; title: string; tags: string[] };
const key = (value: string) => value.trim().toLowerCase();
const unique = (values: string[]) => Array.from(new Map(values.filter(value => value.trim()).map(value => [key(value), value.trim()])).values());
const MAX_TOPICS = 50;
type TagCatalog = { topics: Topic[]; revision: string; sheet_url: string; tab_name: string };
const control = "h-8 min-w-0 rounded-md border border-dark-border bg-dark-bg2 px-2 text-xs text-dark-text transition-colors focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/15";
const icon = "grid h-8 w-8 shrink-0 place-items-center rounded-md border border-dark-border text-dark-text2 transition-colors hover:border-teal-500/40 hover:bg-teal-500/10 hover:text-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-40 dark:hover:text-teal-300";

export function StyleHubTagTopics({ selected, onSave, onNotice, canApplyTags = true, canManageTopics = true, canCreateTags = true }: {
  canApplyTags?: boolean;
  canManageTopics?: boolean;
  canCreateTags?: boolean;
  selected: string[];
  onSave: (tags: string[]) => Promise<void>;
  onNotice: (message: string) => void;
}) {
  const mountedRef = useRef(true);
  const accessRef = useRef({ canApplyTags, canManageTopics, canCreateTags });
  accessRef.current = { canApplyTags, canManageTopics, canCreateTags };
  const allowed = (kind: "apply" | "topics" | "create") => mountedRef.current && (kind === "apply" ? accessRef.current.canApplyTags : kind === "create" ? accessRef.current.canCreateTags : accessRef.current.canManageTopics);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [catalog, setCatalog] = useState<TagCatalog | null>(null);
  const revisionRef = useRef("");
  const loadVersion = useRef(0);
  const editingRef = useRef(false);
  const applyCatalog = (result: TagCatalog) => {
    setTopics(result.topics);
    setCatalog(result);
    revisionRef.current = result.revision;
  };
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    const load = async (force = false) => {
      if (!force && (locked.current || editingRef.current)) return;
      const version = ++loadVersion.current;
      try {
        const result = await styleHubRequest<TagCatalog>("/tag-topics", { cacheMs: 0 });
        if (!cancelled && version === loadVersion.current && !locked.current) {
          applyCatalog(result);
          setLoadError("");
        }
      } catch (error) {
        if (!cancelled && version === loadVersion.current) setLoadError(error instanceof Error ? error.message : "Unable to load tag sheet");
      } finally { if (!cancelled) setLoading(false); }
    };
    void load(true);
    const refresh = () => { if (!document.hidden) void load(); };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [retry, canManageTopics]);
  const persistTopics = async (next: Topic[]) => {
    if (!allowed("topics")) throw new Error("Tag topic editing is not available.");
    ++loadVersion.current;
    const result = await styleHubRequest<TagCatalog>("/tag-topics", {
      method: "PUT", body: JSON.stringify({ topics: next, revision: revisionRef.current }),
    });
    if (allowed("topics")) applyCatalog(result);
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [heading, setHeading] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [topicName, setTopicName] = useState("");
  editingRef.current = editing !== null || deleting !== null;
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const run = async (action: () => Promise<void>, kind: "apply" | "topics" = "topics") => {
    if (!allowed(kind) || locked.current || loading || loadError) return;
    locked.current = true;
    setBusy(true);
    try { await action(); }
    catch (error) { if (allowed(kind)) onNotice(error instanceof Error ? error.message : "Unable to save tag"); }
    finally { locked.current = false; if (mountedRef.current) setBusy(false); }
  };
  useEffect(() => {
    if (!canManageTopics) { setEditing(null); setDeleting(null); setDrafts({}); setTopicName(""); }
  }, [canManageTopics]);
  const options = (topic: Topic) => topic.tags;
  const removeTag = (id: string, tag: string) => {
    if (!allowed("create") || !allowed("topics")) return;
    void run(() => persistTopics(topics.map(topic => topic.id === id ? { ...topic, tags: topic.tags.filter(item => key(item) !== key(tag)) } : topic)));
  };
  const rename = (id: string) => {
    const title = heading.trim();
    if (!title) return;
    if (topics.some(topic => topic.id !== id && key(topic.title) === key(title))) {
      onNotice("A topic with this name already exists.");
      return;
    }
    void run(async () => {
      await persistTopics(topics.map(topic => topic.id === id ? { ...topic, title } : topic));
      setEditing(null);
    });
  };
  const removeTopic = (id: string) => {
    const removed = topics.find(topic => topic.id === id);
    if (!removed) return;
    void run(async () => {
      await persistTopics(topics.filter(topic => topic.id !== id));
      setDeleting(null);
      setEditing(current => current === id ? null : current);
      setDrafts(current => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    });
  };
  const createTag = async (name: string) => {
    if (!allowed("create") || !allowed("topics")) throw new Error("Creating tags is not available.");
    return name.trim();
  };
  const addTag = (id: string) => {
    const name = drafts[id]?.trim();
    if (!name) return;
    void run(async () => {
      const saved = await createTag(name);
      await persistTopics(topics.map(topic => ({
        ...topic,
        tags: topic.id === id ? unique([...topic.tags, saved]) : topic.tags.filter(tag => key(tag) !== key(saved)),
      })));
      setDrafts(current => ({ ...current, [id]: "" }));
    });
  };
  const addTopic = () => {
    const title = topicName.trim();
    if (!title || topics.length >= MAX_TOPICS) return;
    if (topics.some(topic => key(topic.title) === key(title))) {
      onNotice("A topic with this name already exists.");
      return;
    }
    void run(async () => {
      await persistTopics([...topics, { id: crypto.randomUUID(), title, tags: [] }]);
      setTopicName("");
    });
  };
  if (loading) return <PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="tags" kind="list" rows={3} />}>{null}</PageLoadingBoundary>;
  if (loadError) return <PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="tags" kind="list" rows={3} />}>{<div role="alert" className="p-3 text-xs text-rose-600">{loadError}<button type="button" className="ml-3 underline" onClick={() => setRetry(value => value + 1)}>Retry</button></div>}</PageLoadingBoundary>;
  return (
    <div className="flex h-full min-h-0 min-w-0 w-full flex-1 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <TagSheetNote catalog={catalog} connected className="min-w-0 flex-[1_1_20rem]" />
        {canManageTopics && topics.length < MAX_TOPICS && <div className="flex min-w-0 flex-[0_1_22rem] items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 p-2">
          <input aria-label="New category" placeholder="New category" maxLength={50} disabled={busy} value={topicName} onChange={event => setTopicName(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTopic(); } }} className={control + " min-w-0 flex-1"} />
          <button type="button" disabled={busy || !topicName.trim()} onClick={addTopic} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-indigo-600 px-3 text-xs font-semibold text-white disabled:opacity-40"><Plus size={13} />Add category</button>
        </div>}
      </div>
      {selected.some(tag => !topics.some(topic => topic.tags.some(item => key(item) === key(tag)))) && <div className="flex shrink-0 flex-wrap items-center gap-1 text-xs text-dark-text3">
        <span>Applied tags outside this catalog:</span>{selected.filter(tag => !topics.some(topic => topic.tags.some(item => key(item) === key(tag)))).map(tag => <span key={tag} className="inline-flex items-center gap-1 rounded border border-dark-border px-2 py-1">{tag}<button type="button" disabled={busy || !canApplyTags} aria-label={`Remove applied ${tag}`} onClick={() => void run(() => onSave(selected.filter(item => key(item) !== key(tag))), "apply")}><X size={12} /></button></span>)}
      </div>}
      <div className="flex shrink-0 items-center justify-between gap-2 text-[11px] text-dark-text3">
        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300"><Check size={12} />{selected.length} applied</span>
        <div className="flex items-center gap-3">
          <span>{topics.length} categories</span><button type="button" disabled={busy} onClick={() => { setEditing(null); setDeleting(null); setRetry(value => value + 1); }} className="underline disabled:opacity-40">Refresh</button>
          {selected.length > 0 && <button type="button" disabled={busy || !canApplyTags} onClick={() => void run(() => onSave([]), "apply")} className="text-rose-600 disabled:opacity-40">Clear all</button>}
        </div>
      </div>
      <div className="flex min-h-0 min-w-0 w-full flex-1 items-stretch gap-3 overflow-x-auto overflow-y-hidden pb-1 theme-scrollbar">
        {topics.slice(0, MAX_TOPICS).map((topic, index) => (
          <section key={topic.id} className="flex h-full max-h-full min-h-0 w-52 min-w-52 shrink-0 flex-col overflow-hidden border-r border-dark-border pr-3 last:border-r-0">
            <div className={`mb-2 flex min-h-11 items-center gap-1 rounded-md border-b px-2 py-1.5 ${index === 0 ? "border-emerald-500/20 bg-emerald-500/5" : index === 1 ? "border-sky-500/20 bg-sky-500/5" : "border-amber-500/20 bg-amber-500/5"}`}>
              {editing === topic.id && canManageTopics ? <>
                <input disabled={!canManageTopics || busy} autoFocus aria-label="Column header" maxLength={50} value={heading} onChange={event => setHeading(event.target.value)} onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); rename(topic.id); }
                  if (event.key === "Escape") { event.stopPropagation(); setEditing(null); }
                }} className={control + " w-full"} />
                <button disabled={!canManageTopics || busy} type="button" className={icon} title="Save header" aria-label="Save header" onClick={() => rename(topic.id)}><Check size={14} /></button>
                <button disabled={!canManageTopics || busy} type="button" className={icon} title="Cancel edit" aria-label="Cancel edit" onClick={() => setEditing(null)}><X size={14} /></button>
              </> : <>
                <span aria-hidden="true" className={`h-4 w-1 shrink-0 rounded-sm ${index === 0 ? "bg-emerald-500" : index === 1 ? "bg-sky-500" : "bg-amber-500"}`} />
                <h3 className={`min-w-0 flex-1 break-words text-xs font-semibold ${index === 0 ? "text-emerald-700 dark:text-emerald-300" : "text-dark-text"}`}>{topic.title}</h3>
                <span className="px-1 text-[10px] font-medium tabular-nums text-dark-text3" title="Available tags">{options(topic).length}</span>
                <button disabled={!canManageTopics || busy} type="button" className={icon} title="Edit column header" aria-label={`Edit ${topic.title} header`} onClick={() => { if (allowed("topics")) { setEditing(topic.id); setHeading(topic.title); } }}><Pencil size={13} /></button>
                {canManageTopics && <button type="button" disabled={busy || !canManageTopics} className={icon + " hover:text-rose-600"} title="Delete topic card" aria-label={`Delete ${topic.title} topic`} onClick={() => { if (allowed("topics")) setDeleting(topic.id); }}><Trash2 size={13} /></button>}
              </>}
            </div>
            {deleting === topic.id && canManageTopics && (
              <div role="alert" className="mb-2 rounded-md border border-rose-300 p-2 text-xs text-dark-text">
                <p>Remove this category from the tag sheet? Tags already applied to assets will stay applied.</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy || !canManageTopics} onClick={() => removeTopic(topic.id)} className="flex items-center gap-1 rounded-md bg-rose-600 px-2 py-1 text-white disabled:opacity-40"><Trash2 size={12} />Delete</button>
                  <button type="button" disabled={busy || !canManageTopics} onClick={() => setDeleting(null)} className="rounded-md border border-dark-border px-2 py-1 disabled:opacity-40">Cancel</button>
                </div>
              </div>
            )}
            <div className="mb-2 flex gap-1">
              <input aria-label={`New tag in ${topic.title}`} placeholder="New tag" maxLength={100} disabled={busy || !canManageTopics || !canCreateTags} value={drafts[topic.id] || ""} onChange={event => setDrafts(current => ({ ...current, [topic.id]: event.target.value }))} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTag(topic.id); } }} className={control + " w-full"} />
              <button type="button" disabled={busy || !canManageTopics || !canCreateTags || !drafts[topic.id]?.trim()} title="Add tag" aria-label={`Add tag to ${topic.title}`} className={icon} onClick={() => addTag(topic.id)}><Plus size={14} /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1 theme-scrollbar">
              {options(topic).map(tag => {
                const checked = selected.some(value => key(value) === key(tag));
                return <label key={key(tag)} className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-xs transition-colors focus-within:ring-2 focus-within:ring-emerald-500/25 ${checked ? "border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/15" : "border-dark-border bg-dark-bg2 hover:border-teal-500/35 hover:bg-teal-500/5"}`}>
                  <input type="checkbox" checked={checked} disabled={busy || !canApplyTags} onChange={() => void run(() => onSave(checked ? selected.filter(value => key(value) !== key(tag)) : [...selected, tag]), "apply")} className="h-3.5 w-3.5 shrink-0 accent-emerald-600" />
                  <span className={`min-w-0 flex-1 break-words ${checked ? "font-semibold text-emerald-800 dark:text-emerald-200" : "text-dark-text"}`}>{tag}</span>{checked && <button type="button" title="Remove from selected assets" aria-label={`Remove ${tag} from selected assets`} onClick={event => { event.preventDefault(); event.stopPropagation(); void run(() => onSave(selected.filter(value => key(value) !== key(tag))), "apply"); }} className="grid h-6 w-6 place-items-center rounded border border-rose-300 text-rose-600 hover:bg-rose-50"><X size={12} /></button>}{canManageTopics && canCreateTags && <button type="button" disabled={busy} title="Remove tag from sheet catalog" aria-label={`Remove ${tag} from sheet catalog`} onClick={event => { event.preventDefault(); event.stopPropagation(); removeTag(topic.id, tag); }} className="grid h-6 w-6 shrink-0 place-items-center rounded border border-rose-300 text-rose-600 hover:bg-rose-50 disabled:opacity-40"><Trash2 size={12} /></button>}
                </label>;
              })}
            </div>
          </section>
        ))}

      </div>
    </div>
  );
}
