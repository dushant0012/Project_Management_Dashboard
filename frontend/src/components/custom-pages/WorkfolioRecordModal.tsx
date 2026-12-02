import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ConfigurableRowModal } from "../data-workspace/ConfigurableRowModal";

export function WorkfolioRecordModal({ pageId, title, rowId, children, headerContent, footerContent, contextLabel = "Workfolio", tabTitle, hideTabBar = false, showOverview = true, extraTabs = [], initialTabId = "overview", busy = false, onClose, onEscape, rowPosition, rowCount, onPreviousRow, onNextRow }: {
  pageId: string;
  title: string;
  rowId: string;
  children?: ReactNode;
  headerContent?: ReactNode;
  footerContent?: ReactNode;
  contextLabel?: string;
  tabTitle?: string;
  hideTabBar?: boolean;
  showOverview?: boolean;
  extraTabs?: Array<{ id: string; label: string; badge?: ReactNode; icon?: ReactNode; content: ReactNode }>;
  initialTabId?: string;
  busy?: boolean;
  onClose: () => void;
  onEscape?: () => void;
  rowPosition?: number;
  rowCount?: number;
  onPreviousRow?: () => void;
  onNextRow?: () => void;
}) {
  const row = { _row_id: rowId };
  const rootRef = useRef<HTMLDivElement>(null);
  const current = useRef({ busy, onClose, onEscape });
  current.current = { busy, onClose, onEscape };
  const close = () => { if (!busy) onClose(); };
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('[aria-label="Close modal"]')?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!current.current.busy) (current.current.onEscape || current.current.onClose)();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex="0"]') || []).filter(element => element.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);
  return createPortal(<div ref={rootRef} className="[&_[role=dialog]>main]:relative"><ConfigurableRowModal
    tabTitle={tabTitle || `workfolio:${pageId}`}
    contextLabel={contextLabel}
    recordTitle={title}
    headerContent={headerContent}
    row={row}
    rows={[row]}
    headers={[]}
    tabs={[]}
    columnColorRules={{}}
    canEdit={false}
    canConfigure={false}
    collectionStyle
    showCollectionTags={false}
    hideTabBar={hideTabBar}
    showOverview={showOverview}
    extraTabs={extraTabs}
    extraTabAccent="indigo"
    initialTabId={initialTabId}
    rowPosition={rowPosition}
    rowCount={rowCount}
    onPreviousRow={busy ? undefined : onPreviousRow}
    onNextRow={busy ? undefined : onNextRow}
    onClose={close}
    onSaveField={async () => undefined}
    onTabsChange={async () => undefined}
    onAddColumn={async () => undefined}
    onColumnColorRulesChange={async () => undefined}
    overviewContent={children}
    footerContent={footerContent}
  /></div>, document.body);
}
