import React from "react";
import { Plus } from "lucide-react";
import { GOOGLE_LABEL_KEY_OPTIONS, TagPrefixSelectorColumn } from "../../pages/products";
import type { BulkTagPushTarget, GoogleLabelKey } from "../../pages/products";

type ProductTaggingBoardProps = {
  target: BulkTagPushTarget;
  onTargetChange: (target: BulkTagPushTarget) => void;
  canUseTags?: boolean;
  canUseGoogleLabel?: boolean;
  disabled?: boolean;
  googleLabelKey: GoogleLabelKey;
  onGoogleLabelKeyChange: (key: GoogleLabelKey) => void;
  allTags: string[];
  pinTags: string[];
  bestTags: string[];
  topTags: string[];
  noTags: string[];
  collectionTags: string[];
  hiddenTags?: string[];
  selectedTags: string[];
  removeTags?: string[];
  onToggleTag: (tag: string) => void;
  onToggleRemoveTag?: (tag: string) => void;
  onToggleList: (tags: string[], selectAll: boolean) => void;
  onToggleOther: (selectAll: boolean) => void;
  onDeleteTagOption?: (tag: string) => void;
  customDraft: string;
  onCustomDraftChange: (value: string) => void;
  onApplyCustom: () => void | Promise<void>;
  masterProductLabels?: string[];
  masterProductLabelDraft?: string;
  onMasterProductLabelDraftChange?: (value: string) => void;
  onAddMasterProductLabel?: () => void | Promise<void>;
  onDeleteMasterProductLabel?: (label: string) => void;
};

export function ProductTaggingBoard({
  target, onTargetChange, canUseTags = true, canUseGoogleLabel = true, disabled = false,
  googleLabelKey, onGoogleLabelKeyChange, allTags, pinTags, bestTags, topTags, noTags,
  collectionTags, hiddenTags = [], selectedTags, removeTags = [], onToggleTag,
  onToggleRemoveTag, onToggleList, onToggleOther, onDeleteTagOption, customDraft,
  onCustomDraftChange, onApplyCustom, masterProductLabels, masterProductLabelDraft = "",
  onMasterProductLabelDraftChange, onAddMasterProductLabel, onDeleteMasterProductLabel,
}: ProductTaggingBoardProps) {
  const showMasterProductCard = target === "googleLabel" && Boolean(masterProductLabels && onAddMasterProductLabel);
  const columnProps = { disabled, allTags, hiddenTags, selectedTags, removeTags, onToggleRemoveTag, onToggleTag, onDeleteTagOption, showAllControl: target === "tags" };
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dark-border bg-dark-bg px-2 py-2">
      <div className="flex items-center gap-1 rounded-md bg-dark-bg2 p-1">
        <button type="button" onClick={() => onTargetChange("tags")} disabled={!canUseTags} className={`rounded px-3 py-1.5 text-[11px] font-bold transition-colors ${target === "tags" ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"} disabled:cursor-not-allowed disabled:opacity-40`}>Push Tags</button>
        <button type="button" onClick={() => onTargetChange("googleLabel")} disabled={!canUseGoogleLabel} className={`rounded px-3 py-1.5 text-[11px] font-bold transition-colors ${target === "googleLabel" ? "bg-emerald-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"} disabled:cursor-not-allowed disabled:opacity-40`}>Google Label</button>
      </div>
      {target === "tags" ? <div className="text-[10px] font-semibold text-dark-text3">Use the remove icon on selected tags to queue removals.</div> : <div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Push to<select value={googleLabelKey} onChange={event => onGoogleLabelKeyChange(event.target.value as GoogleLabelKey)} className="h-8 rounded-md border border-emerald-500/40 bg-dark-bg2 px-2 text-xs font-bold normal-case tracking-normal text-emerald-200 outline-none focus:border-emerald-400">{GOOGLE_LABEL_KEY_OPTIONS.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</select></label><span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">Selected tag will push to {googleLabelKey.replace("custom_label_", "google_shopping_label_")}</span></div>}
    </div>
    <div className="max-h-[calc(100vh-360px)] min-h-[380px] overflow-auto pr-2 pb-3 custom-scrollbar">
      <div className={`grid gap-5 ${showMasterProductCard ? "min-w-[2090px] grid-cols-[270px_270px_270px_270px_270px_270px_330px]" : "min-w-[1800px] grid-cols-[270px_270px_270px_270px_270px_330px]"}`}>
        <TagPrefixSelectorColumn {...columnProps} title="Pin Tag" themeColor="cyan" prefix="pin" exactTags={pinTags} onToggleAll={selectAll => onToggleList(pinTags, selectAll)} />
        <TagPrefixSelectorColumn {...columnProps} title="Best Tag" themeColor="indigo" prefix="best" exactTags={bestTags} onToggleAll={selectAll => onToggleList(bestTags, selectAll)} />
        <TagPrefixSelectorColumn {...columnProps} title="Top Tag" themeColor="emerald" prefix="top" exactTags={topTags} onToggleAll={selectAll => onToggleList(topTags, selectAll)} />
        <TagPrefixSelectorColumn {...columnProps} title="No Tag" themeColor="indigo" prefix="no" exactTags={noTags} onToggleAll={selectAll => onToggleList(noTags, selectAll)} />
        <TagPrefixSelectorColumn {...columnProps} title="Collection Tag" themeColor="emerald" prefix={null} exactTags={collectionTags} onToggleAll={selectAll => onToggleList(collectionTags, selectAll)} />
        {showMasterProductCard && <TagPrefixSelectorColumn disabled={disabled} allTags={masterProductLabels || []} selectedTags={selectedTags} onToggleTag={onToggleTag} title="Master Product Name" themeColor="fuchsia" prefix={null} exactTags={masterProductLabels} onToggleAll={() => {}} onDeleteTagOption={onDeleteMasterProductLabel} showAllControl={false} customInput={<div className="flex items-center gap-1.5"><input value={masterProductLabelDraft} disabled={disabled} onChange={event => onMasterProductLabelDraftChange?.(event.target.value)} onKeyDown={event => { if (event.key === "Enter") void onAddMasterProductLabel?.(); }} placeholder="Add Master Product Name" className="input-field h-8 min-w-0 flex-1 text-xs disabled:opacity-40" /><button type="button" onClick={() => void onAddMasterProductLabel?.()} disabled={disabled || !masterProductLabelDraft.trim()} title="Add Master Product Name label" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-fuchsia-500/30 bg-fuchsia-500/15 text-fuchsia-300 hover:bg-fuchsia-500/25 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={14} /></button></div>} />}
        <TagPrefixSelectorColumn {...columnProps} title="Other / Custom Tags" themeColor="cyan" prefix={null} onToggleAll={onToggleOther} customInput={<div className="flex items-center gap-1.5"><input value={customDraft} disabled={disabled} onChange={event => onCustomDraftChange(event.target.value)} onKeyDown={event => { if (event.key === "Enter") void onApplyCustom(); }} placeholder={target === "googleLabel" ? "Custom Google Label" : "Add custom tag"} className="input-field h-8 min-w-0 flex-1 text-xs disabled:opacity-40" /><button type="button" onClick={() => void onApplyCustom()} disabled={disabled || !customDraft.trim()} title={target === "googleLabel" ? "Use custom Google Label" : "Add custom tag"} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={14} /></button></div>} />
      </div>
    </div>
  </div>;
}
