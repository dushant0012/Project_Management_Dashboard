import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { Link2 } from "lucide-react";
import InputSaveStatus from "./InputSaveStatus";
import {
  appendInputLink, getInputText, normalizeInputLink, parseInputLinks,
  replaceInputLink, replaceInputText,
} from "./inputLinks";
import type { InputSaveState } from "./inputSaveQueue";

interface ViktorInputCellProps {
  value: string;
  canEdit: boolean;
  label: string;
  saveState?: InputSaveState;
  onChange: (value: string) => void;
  onRetry: () => void;
}

const textButtonClass = "rounded-md px-1.5 py-1 text-[10px] font-medium text-dark-accent hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent cursor-pointer transition-colors duration-150";

export default function ViktorInputCell({ value, canEdit, label, saveState, onChange, onRetry }: ViktorInputCellProps) {
  const [linksOpen, setLinksOpen] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [linkDraft, setLinkDraft] = useState("");
  const [collapseAfterSave, setCollapseAfterSave] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<{ text: string; cellValue: string } | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const linkButtonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const links = useMemo(() => parseInputLinks(value).filter(segment => segment.type === "link"), [value]);
  const storedText = useMemo(() => getInputText(value).trimEnd(), [value]);
  // Keep serialization separators out of the controlled text field while typing.
  const text = textDraft?.cellValue === value ? textDraft.text : storedText;
  const currentSaveState = saveState?.value === value ? saveState : undefined;
  const invalidLink = Boolean(linkDraft.trim()) && !normalizeInputLink(linkDraft);

  useEffect(() => {
    if (linksOpen && canEdit) linkInputRef.current?.focus();
  }, [linksOpen, editingIndex, canEdit]);

  useEffect(() => {
    if (collapseAfterSave !== value || currentSaveState?.status !== "saved") return;
    const hadFocus = document.activeElement === linkInputRef.current;
    setLinksOpen(false);
    setCollapseAfterSave(null);
    if (hadFocus) linkButtonRef.current?.focus();
  }, [collapseAfterSave, value, currentSaveState?.status]);

  function closeLinks(restoreFocus = false) {
    setLinksOpen(false);
    setCollapseAfterSave(null);
    if (restoreFocus) linkButtonRef.current?.focus();
  }

  function toggleLinks() {
    if (linksOpen) return closeLinks();
    setEditingIndex(null);
    setLinkDraft("");
    setCollapseAfterSave(null);
    setLinksOpen(true);
  }

  function changeLink(draft: string, pasted = false) {
    setLinkDraft(draft);
    setCollapseAfterSave(null);
    const link = normalizeInputLink(draft);
    if (!canEdit || !link) return;
    const nextValue = editingIndex === null
      ? appendInputLink(value, link)
      : replaceInputLink(value, editingIndex, link);
    if (editingIndex === null) setEditingIndex(links.length);
    if (pasted) setCollapseAfterSave(nextValue);
    if (nextValue !== value) onChange(nextValue);
  }

  function changeText(text: string) {
    const cellValue = replaceInputText(value, text);
    setTextDraft({ text, cellValue });
    onChange(cellValue);
  }

  function pasteLink(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text/plain");
    if (!pasted) return;
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? linkDraft.length;
    const end = input.selectionEnd ?? start;
    changeLink(linkDraft.slice(0, start) + pasted + linkDraft.slice(end), true);
  }

  function editLink(index: number) {
    setEditingIndex(index);
    setLinkDraft(links[index].text);
    setCollapseAfterSave(null);
    linkInputRef.current?.focus();
  }

  function removeLink(index: number) {
    onChange(replaceInputLink(value, index, ""));
    setEditingIndex(null);
    setLinkDraft("");
    setCollapseAfterSave(null);
  }

  return (
    <div
      className="min-w-0 text-left"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) closeLinks();
      }}
    >
      <div className="flex min-h-9 items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 p-1">
        <textarea
          rows={1}
          value={text}
          disabled={!canEdit}
          onChange={event => changeText(event.target.value)}
          aria-label={`${label} input text`}
          aria-describedby={`${id}-status`}
          placeholder="Input value"
          className="block min-h-7 min-w-0 flex-1 resize-y rounded-md bg-transparent px-2 py-1 text-xs leading-5 text-dark-text placeholder:text-dark-text3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/30 disabled:resize-none"
        />
        <button
          ref={linkButtonRef}
          type="button"
          onClick={toggleLinks}
          disabled={!canEdit && links.length === 0}
          aria-label={`${links.length ? "View or edit" : "Add"} links for ${label}`}
          aria-expanded={linksOpen}
          aria-controls={`${id}-links`}
          title={links.length ? `${links.length} saved ${links.length === 1 ? "link" : "links"}` : "Add a link"}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-l border-dark-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent cursor-pointer transition-colors duration-150 disabled:cursor-default disabled:opacity-40 ${links.length ? "bg-dark-accent/10 text-dark-accent hover:bg-dark-accent/20" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-accent"}`}
        >
          <Link2 size={14} aria-hidden="true" />
        </button>
      </div>

      {linksOpen && (
        <div id={`${id}-links`} className="mt-2 space-y-2 rounded-md border border-dark-border2 bg-dark-bg2 p-2.5 shadow-sm" role="region" aria-label={`Links for ${label}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-dark-text">Links</span>
            <button type="button" onClick={() => closeLinks(true)} className={textButtonClass}>Done</button>
          </div>
          {links.length > 0 && (
            <ul className="space-y-1.5">
              {links.map((link, index) => (
                <li key={index} className="flex flex-wrap items-center gap-1 rounded-md bg-dark-bg3 px-2 py-1">
                  <a href={link.href} target="_blank" rel="noopener noreferrer" title={link.text} aria-label={`Open ${link.text} (new tab)`} className="min-w-0 flex-1 truncate text-xs text-dark-accent underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">
                    {link.text}
                  </a>
                  {canEdit && <div className="flex shrink-0 gap-0.5">
                    <button type="button" onClick={() => editLink(index)} aria-label={`Edit link ${index + 1}`} className={textButtonClass}>Edit</button>
                    <button type="button" onClick={() => removeLink(index)} aria-label={`Remove link ${index + 1}`} className={textButtonClass}>Remove</button>
                  </div>}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <div className="space-y-1.5">
              <label htmlFor={`${id}-url`} className="block text-[10px] font-medium text-dark-text2">{editingIndex === null ? "Paste a link" : "Edit link"}</label>
              <input
                ref={linkInputRef}
                id={`${id}-url`}
                type="text"
                inputMode="url"
                autoComplete="off"
                value={linkDraft}
                onChange={event => changeLink(event.target.value)}
                onPaste={pasteLink}
                onKeyDown={event => {
                  if (event.key === "Escape" || (event.key === "Enter" && !invalidLink)) {
                    event.preventDefault();
                    event.stopPropagation();
                    closeLinks(true);
                  }
                }}
                aria-invalid={invalidLink}
                aria-describedby={invalidLink ? `${id}-link-hint` : undefined}
                placeholder="https://…"
                className="w-full rounded-md border border-dark-border2 bg-dark-bg px-2 py-1.5 text-xs text-dark-text placeholder:text-dark-text3 focus:border-dark-accent focus:outline-none focus:ring-2 focus:ring-dark-accent/20"
              />
              {invalidLink && <p id={`${id}-link-hint`} className="text-[10px] leading-4 text-dark-text2">Enter a valid link.</p>}
              {editingIndex !== null && <button type="button" onClick={() => { setEditingIndex(null); setLinkDraft(""); setCollapseAfterSave(null); }} className={textButtonClass}>Add another link</button>}
            </div>
          )}
        </div>
      )}
      <InputSaveStatus id={`${id}-status`} state={currentSaveState} onRetry={canEdit ? onRetry : undefined} />
    </div>
  );
}
