import { CustomDropdown } from "../../ui/CustomDropdown";
import { useTeamSearch } from "../../teamAutomationFilters";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Save, ExternalLink, Search } from "lucide-react";
import { api } from "../../../lib/api";
import { PageLoadError } from "../../ui/PageLoader";
import SopLibrarySkeleton from "../../loading/SopLibrarySkeleton";
import { buildMainDocument, type MainTheme, type MainWorkspace } from "./sopMainDocument";
import { buildNewOverviewDocument } from "./sopNewOverviewDocument";
import { startReportAutoSync } from "./sopReportAutoSync";
import themeCss from "./sopMainTheme.css?raw";
import sharedTableCss from "../../table/productTableView.css?raw";
import compactTableCss from "../sopTableDensity.css?raw";
import bridgeJs from "./sopMainBridge.js?raw";

type LibrarySection = { id: string; label: string; active: boolean };
type LibraryFilters = { view: string; query: string; owner: string; cadence: string; owners: string[] };
const TOKENS = ["background", "surface", "surface-secondary", "text-primary", "text-secondary", "border", "primary", "warning"];
function currentTheme(): MainTheme {
  const styles = getComputedStyle(document.documentElement);
  return {
    mode: styles.colorScheme.includes("light") ? "light" : "dark",
    values: Object.fromEntries([...TOKENS.map(key => [`--host-${key}`, styles.getPropertyValue(`--${key}`).trim()]), ["--host-font", getComputedStyle(document.body).fontFamily]]),
  };
}

export default function SopMainLibrary({ canEdit, active, filtersTarget, actionsTarget, variant = "main" }: { canEdit: boolean; active: boolean; filtersTarget: HTMLDivElement | null; actionsTarget: HTMLDivElement | null; variant?: "main" | "new_overview" }) {
  const { search: teamSearch, setSearch: setTeamSearch, grouped } = useTeamSearch();
  const isNewOverview = variant === "new_overview";
  const libraryLabel = isNewOverview ? "New Overview" : "Main";
  const frame = useRef<HTMLIFrameElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const channel = useRef(`sop-main-${crypto.randomUUID()}`);
  const [documentHtml, setDocumentHtml] = useState("");
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [ready, setReady] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [savedAt, setSavedAt] = useState("");
  const [sections, setSections] = useState<LibrarySection[]>([]);
  const [sourceUrl, setSourceUrl] = useState("");
  const [filters, setFilters] = useState<LibraryFilters>({ view: "library", query: "", owner: "all", cadence: "all", owners: [] });
  const permission = useRef(canEdit);
  permission.current = canEdit;
  const pendingSave = useRef<string | null>(null);
  const reportSyncPending = useRef(false);
  const outreachSyncPending = useRef(false);
  const saveTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const post = useCallback((type: string, payload = {}) => frame.current?.contentWindow?.postMessage({ channel: channel.current, type, ...payload }, "*"), []);

  useEffect(() => {
    let cancelled = false;
    setLoadError(""); setReady(false); setModalOpen(false); setDocumentHtml("");
    Promise.all(isNewOverview
      ? [api.getSopNewOverviewLibrary(), api.getSopNewOverviewWorkspace<MainWorkspace>()] as const
      : [api.getSopMainLibrary(), api.getSopMainWorkspace<MainWorkspace>()] as const)
      .then(([library, preference]) => {
        if (cancelled) return;
        const workspace = preference.value;
        if (workspace && (workspace.version !== 1 || !workspace.data || typeof workspace.data !== "object")) throw new Error("Saved workspace is invalid. Contact your administrator before overwriting it.");
        setSavedAt(workspace?.savedAt || "");
        const buildDocument = isNewOverview ? buildNewOverviewDocument : buildMainDocument;
        const tableTheme = `${themeCss}\n${sharedTableCss}\n${compactTableCss}\n:root{--bg2:var(--host-surface);--bg3:var(--host-surface-secondary);--border:var(--host-border)}`;
        setDocumentHtml(buildDocument(library.html, tableTheme, bridgeJs, currentTheme(), permission.current, workspace, channel.current).replace(/<body([^>]*)>/i, (_, attrs: string) => `<body${/\bclass=/.test(attrs) ? attrs.replace(/\bclass=(["'])(.*?)\1/i, (_match, quote, classes) => `class=${quote}${classes} product-table-view sop-compact-tables${quote}`) : `${attrs} class="product-table-view sop-compact-tables"`}>`));
      })
      .catch(error => { if (!cancelled) setLoadError(error.message || "Could not load the SOP library."); });
    return () => { cancelled = true; };
  }, [revision, isNewOverview]);

  useEffect(() => {
    if (!documentHtml || ready) return;
    const timeout = setTimeout(() => setLoadError("The SOP library did not finish opening. Retry to reload your saved workspace."), 30000);
    return () => clearTimeout(timeout);
  }, [documentHtml, ready]);

  useEffect(() => {
    let mounted = true;
    const receive = async (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.channel !== channel.current) return;
      const message = event.data;
      const syncFilters = (next: LibraryFilters) => setFilters(current => ({
        ...next,
        // The source trims search terms. Keep the user's in-progress text
        // (including spaces) while typing in the host-controlled input.
        query: document.activeElement === searchInput.current ? current.query : next.query,
      }));
      if (message.type === "ready") {
        setSections(message.items);
        syncFilters(message.filters);
        if (typeof message.sourceUrl === "string" && message.sourceUrl.startsWith("https://docs.google.com/")) setSourceUrl(message.sourceUrl);
        setReady(true); post("theme", { theme: currentTheme() }); post("access", { canEdit: permission.current });
        const params = new URLSearchParams(window.location.search);
        const id = params.get("sop");
        if (id && params.get("tab") === variant) post("open", { id });
      } else if (message.type === "refresh-outreach") {
        if (outreachSyncPending.current) return;
        outreachSyncPending.current = true;
        try {
          const result = await api.getSopOutreachReport(message.force === true);
          if (mounted) post("outreach-result", result);
        } catch {
          if (mounted) post("outreach-result", { error: "Sheet sync failed. Showing saved H05 data; retry Refresh from sheet." });
        } finally { outreachSyncPending.current = false; }
      } else if (message.type === "refresh-abandoned" && isNewOverview) {
        if (reportSyncPending.current) return;
        reportSyncPending.current = true;
        try {
          const result = await api.getSopAbandonedReport(message.force === true);
          if (mounted) post("abandoned-result", result);
        } catch {
          if (mounted) post("abandoned-result", { error: "Sheet sync failed. Showing saved data; reload the page or retry Refresh from sheet." });
        } finally { reportSyncPending.current = false; }
      } else if (message.type === "navigation") { setSections(message.items); syncFilters(message.filters); }
      else if (message.type === "focus-search") searchInput.current?.focus();
      else if (message.type === "modal") setModalOpen(Boolean(message.open));
      else if (message.type === "dirty") setDirty(Boolean(message.dirty));
      else if (message.type === "copy" && /^[RLWHA]\d{2}$/.test(message.id)) {
        const url = new URL(window.location.href); url.searchParams.set("tab", variant); url.searchParams.set("sop", message.id); url.hash = "";
        try { await navigator.clipboard.writeText(url.toString()); post("copied"); }
        catch { setNotice(`Procedure link: ${url.toString()}`); }
      } else if (message.type === "snapshot" && permission.current && message.requestId === pendingSave.current) {
        pendingSave.current = null; clearTimeout(saveTimeout.current);
        try {
          const workspace = message.snapshot as MainWorkspace;
          if (workspace?.version !== 1 || !workspace.data || !Array.isArray(workspace.data.sops)) throw new Error("The library returned an invalid workspace.");
          if (new Blob([JSON.stringify(workspace)]).size > 20 * 1024 * 1024) throw new Error("Workspace exceeds 20 MB. Export HTML to keep large screenshots.");
          if (isNewOverview) await api.setSopNewOverviewWorkspace(workspace);
          else await api.setSopMainWorkspace(workspace);
          if (!mounted) return;
          setSavedAt(workspace.savedAt); setNotice("Workspace saved to your account.");
          post("saved", { fingerprint: JSON.stringify(workspace.data) });
        } catch (error) { if (mounted) setNotice(error instanceof Error ? error.message : "Could not save. Your edits are still open; try again or export HTML."); }
        finally { if (mounted) setSaving(false); }
      }
    };
    window.addEventListener("message", receive);
    return () => { mounted = false; window.removeEventListener("message", receive); clearTimeout(saveTimeout.current); };
  }, [post, variant, isNewOverview]);

  useEffect(() => {
    const update = () => post("theme", { theme: currentTheme() });
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    if (ready && active) update();
    return () => observer.disconnect();
  }, [ready, active, post]);
  useEffect(() => { post("access", { canEdit }); }, [canEdit, ready, post]);
  useEffect(() => {
    if (!ready || !active) return;
    return startReportAutoSync(() => {
      post("poll-outreach");
      if (isNewOverview) post("poll-abandoned");
    });
  }, [isNewOverview, ready, active, post]);
  useLayoutEffect(() => {
    // The top layer escapes page transforms without reloading the open document.
    if (modalOpen && active) frame.current?.showPopover();
    if (ready && active && !modalOpen) post("viewport-restored");
  }, [modalOpen, active, ready, post]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = () => {
    if (!canEdit || !ready || saving) return;
    const requestId = crypto.randomUUID(); pendingSave.current = requestId;
    setSaving(true); setNotice(""); post("snapshot", { requestId });
    saveTimeout.current = setTimeout(() => { if (pendingSave.current === requestId) { pendingSave.current = null; setSaving(false); setNotice("The library did not respond. Try again or export HTML."); } }, 10000);
  };
  const updateFilter = (key: "query" | "owner" | "cadence", value: string) => {
    setFilters(current => ({ ...current, [key]: value }));
    post("filter", { key, value });
  };
  useEffect(() => {
    if (!grouped || !ready || !active || filters.query === teamSearch) return;
    setFilters(current => ({ ...current, query: teamSearch }));
    post("filter", { key: "query", value: teamSearch });
  }, [grouped, ready, active, teamSearch, filters.query, post]);
  if (loadError) return <PageLoadError name={`SOP ${libraryLabel}`} message={loadError} onRetry={() => setRevision(value => value + 1)} />;
  return <div className="flex min-h-0 flex-1 flex-col">
    {active && actionsTarget && createPortal(<>
      {(dirty || savedAt) && <span role="status" className="text-[10px] text-dark-text3">{dirty ? "Unsaved changes" : `Saved ${new Date(savedAt).toLocaleString()}`}</span>}
      {sourceUrl && <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex items-center gap-1.5 text-xs"><ExternalLink size={13} /> Source workbook</a>}
      {!canEdit && <span className="text-xs text-dark-text3">Read only</span>}
      <button type="button" disabled={!ready} onClick={() => post("export")} className="btn-secondary inline-flex items-center gap-1.5 text-xs disabled:opacity-50"><Download size={13} /> Export HTML</button>
      {canEdit && <button type="button" disabled={!ready || saving} onClick={save} className="btn-primary inline-flex items-center gap-1.5 text-xs disabled:opacity-50"><Save size={13} />{saving ? "Saving…" : "Save workspace"}</button>}
    </>, actionsTarget)}
    {active && filtersTarget && createPortal(<>
      <div className="relative w-56 max-w-full">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
        <input ref={searchInput} id="team-automation-search" type="search" aria-label={`Search ${libraryLabel} SOPs, people and systems`} disabled={!ready}
          value={grouped ? teamSearch : filters.query} onChange={event => { if (grouped) setTeamSearch(event.target.value); else updateFilter("query", event.target.value); }}
          placeholder="Search this tab..." className="input-field h-9 w-full pl-8 text-xs" />
      </div>
      {filters.view === "library" && <>
        <CustomDropdown appearance="input" ariaLabel={`Filter ${libraryLabel} by oversight owner`} disabled={!ready}
          value={filters.owner} onChange={value => updateFilter("owner", value)} className="w-[180px]" portal matchTriggerWidth searchable={filters.owners.length > 8}
          options={[{ value: "all", label: "All oversight owners" }, ...filters.owners.map(value => ({ value, label: value || "Unassigned" }))]} />
        <CustomDropdown appearance="input" ariaLabel={`Filter ${libraryLabel} by frequency`} disabled={!ready}
          value={filters.cadence} onChange={value => updateFilter("cadence", value)} className="w-[150px]" portal matchTriggerWidth
          options={[{ value: "all", label: "All frequencies" }, ...["Daily", "Weekly", "Monthly", "As needed"].map(value => ({ value, label: value }))]} />
      </>}
      {(filters.query || (filters.view === "library" && (filters.owner !== "all" || filters.cadence !== "all"))) && <button type="button" onClick={() => { if (grouped) setTeamSearch(""); post("reset-filters"); }} className="rounded-md border border-dark-border px-2.5 py-1.5 text-[11px] text-dark-text3 hover:text-dark-text">Clear</button>}
    </>, filtersTarget)}
    {sections.length > 0 && <nav aria-label={`${libraryLabel} SOP sections`} className="mb-2 flex max-w-full shrink-0 items-center overflow-x-auto custom-scrollbar pb-1">
      <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg2">
        {sections.map(section => <button key={section.id} type="button" disabled={!ready} aria-current={section.active ? "page" : undefined}
          onClick={() => { if (!section.active && filters.query) { if (grouped) setTeamSearch(""); updateFilter("query", ""); } post("navigate", { id: section.id }); }}
          className={`whitespace-nowrap border-l border-dark-border px-3.5 py-2 text-xs font-medium transition-colors first:border-l-0 disabled:opacity-50 ${section.active
            ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2"}`}>
          {section.label}
        </button>)}
      </div>
    </nav>}
    <section className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2" aria-label={`${libraryLabel} SOP library`}>
    {notice && <div role="status" className="shrink-0 border-b border-dark-border px-3 py-2 text-xs text-dark-text2">{notice}</div>}
      {!ready && <div className="absolute inset-0 z-10 flex min-h-0 flex-col"><SopLibrarySkeleton name={`SOP ${libraryLabel}`} /></div>}
    {/* Keep the same iframe mounted: moving it into a portal would reload its
        document and lose open procedures, edits and scroll position. */}
    {modalOpen && active && <div aria-hidden="true" className="min-h-0 flex-1" />}
    {documentHtml && <iframe key="main-library-frame" ref={frame} popover={modalOpen && active ? "manual" : undefined} title={`SOP ${libraryLabel} operating library`} srcDoc={documentHtml} sandbox="allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox allow-modals allow-forms"
      style={modalOpen && active ? {
        position: "fixed", top: 0, bottom: 0, zIndex: 91,
        left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 48px)",
        width: "calc(100% - var(--tdo-sidebar-w, 60px) - var(--tdo-right-panel-w, 48px))",
        height: "100%", maxWidth: "none", maxHeight: "none", margin: 0, padding: 0, background: "transparent", backdropFilter: "blur(12px) saturate(1.5)",
      } : undefined}
      className={`min-h-0 w-full flex-1 border-0 ${ready ? "" : "invisible pointer-events-none"}`} />}
    </section>
  </div>;
}
