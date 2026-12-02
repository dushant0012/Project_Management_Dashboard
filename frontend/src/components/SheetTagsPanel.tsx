import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { TagSheetNote } from "./TagSheetNote";
import { SkBlock } from "./ui/SkeletonPrimitives";

type ContentValue = Record<string, any>;
export type SheetTagCategory = { name: string; tags: string[] };
export type SheetTagCatalog = { exists: boolean; record_exists: boolean; tab_name: string; sheet_url?: string; source_id: string; categories: SheetTagCategory[]; selected_tags: string[]; revision?: string };

export const DEFAULT_SHEET_TAG_CATALOG: SheetTagCategory[] = [
  { name: "Pin Tag", tags: ["PinProm", "PinFormal", "PinMOB", "PinPlus"] },
  { name: "Best Tag", tags: ["BestProm", "BestFormal", "BestMOB", "BestPlus"] },
  { name: "Top Tag", tags: ["TopProm", "TopFormal", "TopMOB", "TopPlus"] },
  { name: "No Tag", tags: ["NoProm", "NoFormal"] },
  { name: "Collection Tag", tags: [] },
];

export function expandDefaultTagGroups(categories: SheetTagCategory[]): SheetTagCategory[] {
  if (categories.length !== 1 || categories[0].name.trim().toLocaleLowerCase() !== "tags") return categories;
  const standard = new Set(DEFAULT_SHEET_TAG_CATALOG.flatMap(category => category.tags.map(tag => tag.toLocaleLowerCase())));
  const customTags = categories[0].tags.filter(tag => !standard.has(tag.toLocaleLowerCase()));
  return DEFAULT_SHEET_TAG_CATALOG.map(category => ({
    ...category, tags: category.name === "Collection Tag" ? [...category.tags, ...customTags] : [...category.tags],
  }));
}


export function SheetTagsPanel({ value, canEdit: allowEdit, onChange, loadTagCatalog, saveTagCatalog, storage = "sheet", tagMaxLength = 200 }: {
  value: ContentValue;
  canEdit: boolean;
  onChange: (value: ContentValue) => void;
  loadTagCatalog?: () => Promise<SheetTagCatalog>;
  saveTagCatalog?: (categories: SheetTagCategory[], selectedTags: string[], previousCategoryNames: string[], previousRevision?: string) => Promise<SheetTagCatalog>;
  storage?: "sheet" | "record";
  tagMaxLength?: number;
}) {
  const key = (text: string) => text.trim().toLocaleLowerCase();
  const unique = (items: string[]) => [...new Map(items.map(item => item.trim()).filter(Boolean).map(item => [key(item), item])).values()];
  const legacyGroups = value.collectionTagGroups && typeof value.collectionTagGroups === "object" ? value.collectionTagGroups as Record<string, string[]> : {};
  // Local record tools persist the entire catalog, including custom/renamed
  // categories and removals. Defaults apply only before the first saved catalog.
  const initialCatalog = value.collectionTagGroups && typeof value.collectionTagGroups === "object"
    ? Object.entries(legacyGroups).map(([name, tags]) => ({ name, tags: unique(Array.isArray(tags) ? tags.map(String) : []) }))
    : DEFAULT_SHEET_TAG_CATALOG.map(category => ({ ...category, tags: [...category.tags] }));
  const [categories, setCategories] = useState<SheetTagCategory[]>(initialCatalog);
  const categoriesRef = useRef<SheetTagCategory[]>(initialCatalog);
  const savedCatalog = useRef<SheetTagCategory[]>(initialCatalog);
  const [selectedTags, setSelectedTags] = useState<string[]>(() => Array.isArray(value.collectionTagSelection) ? value.collectionTagSelection.map(String) : []);
  const selectedTagsRef = useRef(selectedTags);
  const savedSelection = useRef(selectedTags);
  const savedRevision = useRef<string | undefined>(undefined);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [categoryDraft, setCategoryDraft] = useState("");
  const [loadingCatalog, setLoadingCatalog] = useState(Boolean(loadTagCatalog));
  const [catalogError, setCatalogError] = useState("");
  const [catalogSource, setCatalogSource] = useState<Pick<SheetTagCatalog, "sheet_url" | "tab_name"> | null>(null);
  const syncQueue = useRef<Promise<void>>(Promise.resolve());
  const syncRevision = useRef(0);
  const pendingSyncs = useRef(0);
  const refreshId = useRef(0);
  const mounted = useRef(false);
  const canEdit = allowEdit && !loadingCatalog && !catalogError && (!loadTagCatalog || Boolean(catalogSource));

  const refreshCatalog = useCallback(async (showLoading = false) => {
    if (!loadTagCatalog) return;
    const requestId = ++refreshId.current;
    const revision = syncRevision.current;
    if (showLoading) setLoadingCatalog(true);
    setCatalogError("");
    try {
      const response = await loadTagCatalog();
      if (!mounted.current || requestId !== refreshId.current || revision !== syncRevision.current || pendingSyncs.current) return;
      setCatalogSource({ sheet_url: response.sheet_url, tab_name: response.tab_name });
      savedRevision.current = response.revision;
      const next = response.categories.map(category => ({
        name: category.name,
        tags: unique([...category.tags, ...(!response.exists ? (legacyGroups[category.name] || []) : [])]),
      }));
      categoriesRef.current = next; setCategories(next); savedCatalog.current = next;
      // Do not create or rewrite the tag worksheet while merely opening Tags.
      // The first actual tag/category change creates it through commitCatalog.
      if (response.record_exists) {
        const sheetSelection = unique(response.selected_tags || []);
        savedSelection.current = sheetSelection;
        const currentSelection = selectedTagsRef.current;
        if (sheetSelection.map(key).join("\0") !== currentSelection.map(key).join("\0")) {
          selectedTagsRef.current = sheetSelection;
          setSelectedTags(sheetSelection);
          onChange({ ...value, collectionTagSelection: sheetSelection });
        }
      }
    } catch (requestError: any) {
      if (mounted.current && requestId === refreshId.current) setCatalogError(requestError?.message || "Could not load the template tag worksheet.");
    } finally { if (mounted.current && requestId === refreshId.current) setLoadingCatalog(false); }
  }, [loadTagCatalog]);

  useEffect(() => {
    mounted.current = true;
    setCatalogSource(null);
    void refreshCatalog(true);
    const refreshAfterSheetEdit = () => { if (!pendingSyncs.current) void refreshCatalog(); };
    const refreshTimer = window.setInterval(refreshAfterSheetEdit, 30_000);
    window.addEventListener("focus", refreshAfterSheetEdit);
    return () => {
      mounted.current = false;
      refreshId.current += 1;
      window.clearInterval(refreshTimer);
      window.removeEventListener("focus", refreshAfterSheetEdit);
    };
  }, [refreshCatalog]);

  const commitCatalog = async (next: SheetTagCategory[], nextSelected = selectedTagsRef.current) => {
    categoriesRef.current = next;
    setCategories(next);
    if (!saveTagCatalog) {
      savedCatalog.current = next;
      onChange({ ...value, collectionTagSelection: nextSelected, collectionTagGroups: Object.fromEntries(next.map(category => [category.name, category.tags])) });
      return;
    }
    const revision = ++syncRevision.current;
    pendingSyncs.current += 1;
    setCatalogError("");
    const run = async () => {
      try {
        const response = await saveTagCatalog(next, nextSelected, savedCatalog.current.map(category => category.name), savedRevision.current);
        setCatalogSource({ sheet_url: response.sheet_url, tab_name: response.tab_name });
        savedRevision.current = response.revision;
        savedCatalog.current = response.categories;
        savedSelection.current = response.selected_tags;
        if (revision === syncRevision.current) {
          categoriesRef.current = response.categories;
          setCategories(response.categories);
          selectedTagsRef.current = response.selected_tags;
          setSelectedTags(response.selected_tags);
          onChange({ ...value, collectionTagSelection: response.selected_tags });
        }
      } catch (requestError: any) {
        if (revision === syncRevision.current) {
          categoriesRef.current = savedCatalog.current;
          setCategories(savedCatalog.current);
          selectedTagsRef.current = savedSelection.current;
          setSelectedTags(savedSelection.current);
          onChange({ ...value, collectionTagSelection: savedSelection.current });
          setCatalogError(requestError?.message || "Could not update the template tag worksheet.");
        }
      } finally { pendingSyncs.current = Math.max(0, pendingSyncs.current - 1); }
    };
    syncQueue.current = syncQueue.current.then(run, run);
  };
  const toggle = (tag: string) => {
    const current = selectedTagsRef.current;
    const next = current.some(item => key(item) === key(tag)) ? current.filter(item => key(item) !== key(tag)) : [...current, tag];
    selectedTagsRef.current = next;
    setSelectedTags(next);
    onChange({ ...value, collectionTagSelection: next });
    void commitCatalog(categoriesRef.current, next);
  };
  const addTag = (categoryIndex: number) => {
    const tag = String(drafts[categoryIndex] || "").trim();
    const currentCategories = categoriesRef.current;
    const category = currentCategories[categoryIndex];
    if (!tag || !category || category.tags.some(item => key(item) === key(tag))) return;
    const next = currentCategories.map((item, index) => index === categoryIndex ? { ...item, tags: [...item.tags, tag] } : item);
    const current = selectedTagsRef.current;
    const selected = current.some(item => key(item) === key(tag)) ? current : [...current, tag];
    selectedTagsRef.current = selected;
    setSelectedTags(selected);
    onChange({ ...value, collectionTagSelection: selected });
    setDrafts(current => ({ ...current, [categoryIndex]: "" }));
    void commitCatalog(next, selected);
  };
  const removeTag = (categoryIndex: number, tag: string) => {
    const message = storage === "record" ? `Remove the "${tag}" tag from this record?`
      : `Remove the "${tag}" tag from the template worksheet? It disappears from every task's tag list.`;
    if (!window.confirm(message)) return;
    const next = categoriesRef.current.map((category, index) => index === categoryIndex ? { ...category, tags: category.tags.filter(item => key(item) !== key(tag)) } : category);
    const selected = selectedTagsRef.current.filter(item => key(item) !== key(tag));
    selectedTagsRef.current = selected;
    setSelectedTags(selected);
    onChange({ ...value, collectionTagSelection: selected });
    void commitCatalog(next, selected);
  };
  const addCategory = () => {
    const name = categoryDraft.trim();
    const currentCategories = categoriesRef.current;
    if (!name || currentCategories.some(category => key(category.name) === key(name))) return;
    setCategoryDraft("");
    void commitCatalog([...currentCategories, { name, tags: [] }]);
  };
  const removeCategory = (categoryIndex: number) => {
    const currentCategories = categoriesRef.current;
    const category = currentCategories[categoryIndex];
    if (!category || !window.confirm(`Remove the "${category.name}" category and all tags inside it?`)) return;
    const next = currentCategories.filter((_, index) => index !== categoryIndex);
    const remainingTags = new Set(next.flatMap(item => item.tags.map(key)));
    const selected = selectedTagsRef.current.filter(tag => remainingTags.has(key(tag)));
    selectedTagsRef.current = selected;
    setSelectedTags(selected);
    setDrafts(current => Object.fromEntries(Object.entries(current).flatMap(([index, draft]) => {
      const numericIndex = Number(index);
      if (numericIndex === categoryIndex) return [];
      return [[numericIndex > categoryIndex ? numericIndex - 1 : numericIndex, draft]];
    })));
    onChange({ ...value, collectionTagSelection: selected });
    void commitCatalog(next, selected);
  };
  const updateCategoryNameDraft = (categoryIndex: number, name: string) => {
    const next = categoriesRef.current.map((category, index) => index === categoryIndex ? { ...category, name } : category);
    categoriesRef.current = next;
    setCategories(next);
  };
  const saveCategoryName = (categoryIndex: number) => {
    const currentCategories = categoriesRef.current;
    const name = currentCategories[categoryIndex]?.name.trim() || "";
    if (!name || currentCategories.some((category, index) => index !== categoryIndex && key(category.name) === key(name))) {
      categoriesRef.current = savedCatalog.current; setCategories(savedCatalog.current);
      setCatalogError("Category names cannot be blank or duplicated.");
      return;
    }
    void commitCatalog(currentCategories.map((category, index) => index === categoryIndex ? { ...category, name } : category));
  };

  return <section className="flex h-full min-h-0 flex-col gap-3">
    <div className="flex shrink-0 flex-wrap items-center gap-3">
      <TagSheetNote catalog={catalogSource} connected={Boolean(loadTagCatalog)} loading={loadingCatalog} className="min-w-0 flex-[1_1_24rem]"
        message={storage === "record" ? "Tags and categories are saved with this record." : undefined} />
      {canEdit && <div className="flex min-w-0 flex-[0_1_28rem] items-center justify-end gap-2">{loadingCatalog && <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400 dark:text-dark-text3"><SkBlock width={11} height={11} />Syncing tags</span>}<div className="grid w-full max-w-md grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/80 p-2 dark:border-dark-border dark:bg-dark-bg2/70"><input value={categoryDraft} maxLength={100} onChange={event => setCategoryDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addCategory(); } }} placeholder="New category" className="input-field h-9 min-w-0 w-full px-3 text-xs" /><button type="button" disabled={!categoryDraft.trim()} onClick={addCategory} className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-500 bg-indigo-600 px-3 text-xs font-bold text-white shadow-sm transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={13} />Add category</button></div></div>}
    </div>
    {catalogError && <div role="alert" className="shrink-0 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">{catalogError}{loadTagCatalog && <button type="button" className="ml-3 underline" onClick={() => void refreshCatalog(true)}>Try again</button>}</div>}
    {categories.length ? <div className="min-h-0 overflow-x-auto px-1 pb-2 custom-scrollbar"><div className="grid items-start gap-5" style={{ minWidth: `${Math.max(1, categories.length) * 280}px`, gridTemplateColumns: `repeat(${categories.length}, minmax(260px, 1fr))` }}>{categories.map((category, categoryIndex) => <div key={categoryIndex} className="flex min-h-0 flex-col border-r border-dark-border pr-3 last:border-r-0">
      {canEdit ? <div className="mb-2 flex h-8 shrink-0 items-center gap-1 border-b border-dark-border pb-1"><input value={category.name} maxLength={100} onChange={event => updateCategoryNameDraft(categoryIndex, event.target.value)} onBlur={() => saveCategoryName(categoryIndex)} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} aria-label={`Category ${categoryIndex + 1} name`} className="h-7 min-w-0 flex-1 bg-transparent text-xs font-bold text-dark-text outline-none" /><button type="button" onMouseDown={event => event.preventDefault()} onClick={() => removeCategory(categoryIndex)} title={`Remove ${category.name}`} aria-label={`Remove ${category.name} category`} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-red-50 hover:text-red-500 dark:text-dark-text3 dark:hover:bg-red-500/10 dark:hover:text-red-400"><Trash2 size={13} /></button></div> : <h4 className="mb-2 shrink-0 border-b border-dark-border pb-2 text-xs font-bold text-dark-text">{category.name}</h4>}
      {canEdit && <div className="mb-2 flex shrink-0 gap-1"><input value={drafts[categoryIndex] || ""} maxLength={tagMaxLength} onChange={event => setDrafts(current => ({ ...current, [categoryIndex]: event.target.value }))} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTag(categoryIndex); } }} placeholder={`Add ${category.name}`} className="input-field h-8 min-w-0 flex-1 text-xs" /><button type="button" disabled={!String(drafts[categoryIndex] || "").trim()} onClick={() => addTag(categoryIndex)} className="btn-secondary h-8 px-2"><Plus size={12} /></button></div>}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1 custom-scrollbar">{category.tags.map(tag => { const selected = selectedTags.some(item => key(item) === key(tag)); return <div key={tag} className="flex items-center gap-2 rounded-md border border-indigo-400/50 bg-dark-bg2 px-2 py-2 text-xs"><input type="checkbox" aria-label={tag} disabled={!canEdit} checked={selected} onChange={() => toggle(tag)} /><span className="min-w-0 flex-1 truncate">{tag}</span>{canEdit && <button type="button" title={storage === "record" ? "Remove tag from this record" : "Remove tag from template worksheet"} onClick={() => removeTag(categoryIndex, tag)} className="rounded border border-red-400/50 bg-red-500/10 px-1.5 py-1 text-red-400"><Trash2 size={12} /></button>}</div>; })}{!category.tags.length && <div className="rounded-md border border-dashed border-dark-border px-3 py-5 text-center text-[10px] text-dark-text3">No tags in this category</div>}</div>
    </div>)}</div></div> : <div className="grid min-h-40 flex-1 place-items-center rounded-lg border border-dashed border-dark-border text-xs text-dark-text3">{storage === "record" ? (canEdit ? "No categories yet. Add one above." : "No categories yet.") : "No categories are in the template worksheet. Add one above or in row 1 of the Sheet."}</div>}
  </section>;
}

