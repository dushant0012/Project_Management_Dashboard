import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2, Send } from "lucide-react";
import { api } from "../../lib/api";
import { useIsAdmin } from "../../hooks/useIsAdmin";
import {
  BULK_CURATED_TAG_PREFIXES, DEFAULT_BULK_CURATED_TAGS, FALLBACK_BULK_BEST_TAGS,
  FALLBACK_BULK_NO_TAGS, FALLBACK_BULK_PIN_TAGS, FALLBACK_BULK_TOP_TAGS,
  fetchSheetRangeTags, parseTagList, shouldHideBulkTagOption, tagKey,
} from "../../pages/products";
import type { BulkCuratedTags, BulkTagPushTarget, GoogleLabelKey } from "../../pages/products";
import { ProductTaggingBoard } from "./ProductTaggingBoard";

const STORES = [
  { key: "tdo", label: "TDO" }, { key: "wdo", label: "WDO" },
  { key: "kos", label: "KOS" }, { key: "im", label: "IM" },
] as const;

const uniqueTags = (values: string[]) => {
  const seen = new Set<string>();
  return values.map(value => value.trim()).filter(value => {
    const key = tagKey(value);
    if (!value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export function ProductTaggingPanel({ row, onTagsChanged, onFieldChanged }: {
  row: Record<string, string>;
  onTagsChanged?: (tags: string) => void;
  onFieldChanged?: (field: string, value: string) => void;
}) {
  const style = String(row["Style Number"] || "").trim();
  const isAdmin = useIsAdmin();
  const initialTags = useMemo(() => parseTagList(String(row.Tags || row["Current Target Tags"] || "")), [row]);
  const activeStores = useMemo(() => STORES.filter(store => Boolean(String(row[`${store.label} Product ID`] || row[`${store.label} Admin URL`] || "").trim())), [row]);
  const [target, setTarget] = useState<BulkTagPushTarget>("tags");
  const [googleLabelKey, setGoogleLabelKey] = useState<GoogleLabelKey>("custom_label_0");
  const [tags, setTags] = useState(initialTags);
  const [originalTags, setOriginalTags] = useState(initialTags);
  const [removeTags, setRemoveTags] = useState<string[]>([]);
  const [googleLabel, setGoogleLabel] = useState(String(row["Google Label 0"] || ""));
  const [catalog, setCatalog] = useState<string[]>([]);
  const [hiddenTags, setHiddenTags] = useState<string[]>([]);
  const [curated, setCurated] = useState<BulkCuratedTags>(DEFAULT_BULK_CURATED_TAGS);
  const [customDraft, setCustomDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    Promise.all([
      api.getTags(),
      Promise.all([
        fetchSheetRangeTags("A1:A23"), fetchSheetRangeTags("C1:C17"),
        fetchSheetRangeTags("E1:E17"), fetchSheetRangeTags("F1:F17"),
        fetchSheetRangeTags("K2:K16", false),
      ]).catch(() => [[], [], [], [], []] as string[][]),
    ]).then(([items, groups]) => {
      if (!live) return;
      setCatalog(items.map(item => item.tag).filter(Boolean).filter(tag => !shouldHideBulkTagOption(tag)));
      const [top, best, pin, no, collection] = groups;
      setCurated({
        best: best.length ? best : FALLBACK_BULK_BEST_TAGS,
        top: top.length ? top : FALLBACK_BULK_TOP_TAGS,
        pin: pin.length ? pin : FALLBACK_BULK_PIN_TAGS,
        no: no.length ? no : FALLBACK_BULK_NO_TAGS,
        collection,
      });
    }).catch(reason => { if (live) setError(reason?.message || "Could not load the Products tag list."); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (target === "googleLabel") setGoogleLabel(String(row[`Google Label ${googleLabelKey.slice(-1)}`] || ""));
  }, [googleLabelKey, row, target]);

  const combineGroup = useCallback((sheetTags: string[], prefix: string) => uniqueTags([
    ...sheetTags,
    ...catalog.filter(tag => tag.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())),
  ]), [catalog]);
  const pinTags = useMemo(() => combineGroup(curated.pin, "pin"), [combineGroup, curated.pin]);
  const bestTags = useMemo(() => combineGroup(curated.best, "best"), [combineGroup, curated.best]);
  const topTags = useMemo(() => combineGroup(curated.top, "top"), [combineGroup, curated.top]);
  const noTags = useMemo(() => combineGroup(curated.no, "no"), [combineGroup, curated.no]);
  const collectionTags = useMemo(() => curated.collection.filter(tag => !shouldHideBulkTagOption(tag)), [curated.collection]);
  const selectedTags = target === "tags" ? tags : (googleLabel ? [googleLabel] : []);

  const toggleTag = (tag: string) => {
    if (target === "googleLabel") { setGoogleLabel(current => tagKey(current) === tagKey(tag) ? "" : tag); setCustomDraft(""); return; }
    setTags(current => current.some(value => tagKey(value) === tagKey(tag)) ? current.filter(value => tagKey(value) !== tagKey(tag)) : [...current, tag]);
    setRemoveTags(current => current.filter(value => tagKey(value) !== tagKey(tag)));
  };
  const toggleRemoveTag = (tag: string) => setRemoveTags(current => current.some(value => tagKey(value) === tagKey(tag)) ? current.filter(value => tagKey(value) !== tagKey(tag)) : [...current, tag]);
  const toggleList = (values: string[], selectAll: boolean) => {
    if (target === "googleLabel") { setGoogleLabel(selectAll ? (values[0] || "") : ""); return; }
    const keys = new Set(values.map(tagKey));
    setTags(current => selectAll ? uniqueTags([...current, ...values]) : current.filter(tag => !keys.has(tagKey(tag))));
  };
  const toggleOther = (selectAll: boolean) => toggleList(catalog.filter(tag => !BULK_CURATED_TAG_PREFIXES.some(prefix => tag.toLocaleLowerCase().startsWith(prefix))), selectAll);
  const applyCustom = async () => {
    const value = customDraft.trim();
    if (!value) return;
    if (target === "googleLabel") setGoogleLabel(value);
    else {
      setCatalog(current => uniqueTags([...current, value]).sort((left, right) => left.localeCompare(right)));
      setTags(current => uniqueTags([...current, value]));
      setHiddenTags(current => current.filter(tag => tagKey(tag) !== tagKey(value)));
      try { await api.addCustomTag(value); } catch { /* The selected tag remains usable for this edit. */ }
    }
    setCustomDraft("");
  };
  const deleteTag = async (tag: string) => {
    if (!isAdmin) return;
    setHiddenTags(current => uniqueTags([...current, tag]));
    setCatalog(current => current.filter(value => tagKey(value) !== tagKey(tag)));
    setTags(current => current.filter(value => tagKey(value) !== tagKey(tag)));
    try { await api.deleteCustomTag(tag); } catch (reason: any) { setError(reason?.message || "Could not delete the tag option."); }
  };

  const saveLocal = async () => {
    if (!style || target !== "tags") return;
    setBusy(true); setError(""); setNotice("");
    try {
      const desired = tags.filter(tag => !removeTags.some(value => tagKey(value) === tagKey(tag)));
      const value = desired.join(", ");
      await api.updateLocalTags(style, value);
      setTags(desired); setOriginalTags(desired); setRemoveTags([]); onTagsChanged?.(value);
      setNotice("Tags saved in Products.");
    } catch (reason: any) { setError(reason?.message || "Could not save tags."); }
    finally { setBusy(false); }
  };
  const push = async () => {
    if (!style || !activeStores.length) { setError("No connected Shopify product was found for this style."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      if (target === "googleLabel") {
        if (!googleLabel.trim()) throw new Error("Select a Google Label first.");
        for (const store of activeStores) await api.pushCustomGoogleLabel({ style_number: style, admin_link: String(row[`${store.label} Admin URL`] || ""), label: googleLabel, store: store.key, key: googleLabelKey });
        const field = `Google Label ${googleLabelKey.slice(-1)}`;
        onFieldChanged?.(field, googleLabel);
        setNotice(`Google Label pushed to ${activeStores.map(store => store.label).join(", ")}.`);
      } else {
        const desired = tags.filter(tag => !removeTags.some(value => tagKey(value) === tagKey(tag)));
        const added = desired.filter(tag => !originalTags.some(value => tagKey(value) === tagKey(tag)));
        const removed = originalTags.filter(tag => !desired.some(value => tagKey(value) === tagKey(tag)));
        if (!added.length && !removed.length) throw new Error("No tag changes are queued.");
        await api.updateLocalTags(style, desired.join(", "));
        for (const store of activeStores) {
          const adminLink = String(row[`${store.label} Admin URL`] || "");
          if (added.length) await api.pushTag({ style_number: style, admin_link: adminLink, action: "add", tag: added.join(", "), store: store.key });
          if (removed.length) await api.pushTag({ style_number: style, admin_link: adminLink, action: "remove", tag: removed.join(", "), store: store.key });
        }
        setTags(desired); setOriginalTags(desired); setRemoveTags([]); onTagsChanged?.(desired.join(", "));
        setNotice(`Tags pushed to ${activeStores.map(store => store.label).join(", ")}.`);
      }
    } catch (reason: any) { setError(reason?.message || "Could not push the change to Shopify."); }
    finally { setBusy(false); }
  };

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">All Tags</div><div className="mt-1 text-xs font-semibold text-dark-text2">{style} · {activeStores.length ? activeStores.map(store => store.label).join(", ") : "No connected Shopify stores"}</div></div><div className="flex gap-2">{target === "tags" && <button type="button" disabled={busy || !style} onClick={() => void saveLocal()} className="btn-secondary">{busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}Save locally</button>}<button type="button" disabled={busy || !style} onClick={() => void push()} className="btn-primary">{busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}{target === "tags" ? "Push Tags" : "Push Google Label"}</button></div></div>
    <ProductTaggingBoard target={target} onTargetChange={next => { setTarget(next); setCustomDraft(""); setRemoveTags([]); }} googleLabelKey={googleLabelKey} onGoogleLabelKeyChange={setGoogleLabelKey} allTags={catalog} pinTags={pinTags} bestTags={bestTags} topTags={topTags} noTags={noTags} collectionTags={collectionTags} hiddenTags={hiddenTags} selectedTags={selectedTags} removeTags={target === "tags" ? removeTags : []} onToggleTag={toggleTag} onToggleRemoveTag={target === "tags" ? toggleRemoveTag : undefined} onToggleList={toggleList} onToggleOther={toggleOther} onDeleteTagOption={isAdmin ? tag => void deleteTag(tag) : undefined} customDraft={customDraft} onCustomDraftChange={setCustomDraft} onApplyCustom={applyCustom} disabled={busy} />
    {error && <div role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400">{error}</div>}{notice && <div role="status" className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">{notice}</div>}
  </div>;
}
