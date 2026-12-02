import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Lock, PanelsTopLeft, RefreshCw, X } from "lucide-react";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import { dashboardIcon } from "../../lib/dashboardMenuIcons";
import type { DashboardMenuItem } from "../../lib/dashboardMenu";

/* Lists every registered tab of one dashboard with a global on/off switch.
   Reads the live menu snapshot, so each switch reflects the saved state. */
export default function DashboardTabsModal({ dashboardId, title, tabKeys, onClose }: { dashboardId: string; title?: string; tabKeys?: string[]; onClose: () => void }) {
  const { dashboards, setTabEnabled } = useDashboardMenu();
  const item: DashboardMenuItem | undefined = dashboards.find(entry => entry.id === dashboardId);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!item) return null;
  const tabs = (item.tabs ?? []).filter(tab => !tabKeys || tabKeys.includes(tab.key));
  const label = title || item.label;
  const onCount = tabs.filter(tab => tab.enabled).length;
  const Icon = dashboardIcon(item.icon);

  const toggle = async (key: string, enabled: boolean) => {
    setBusy(key);
    setError(null);
    try {
      await setTabEnabled(item, key, enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The tab could not be updated.");
    } finally {
      setBusy(current => current === key ? null : current);
    }
  };

  return createPortal(
    <div
      style={{ left: "var(--tdo-sidebar-w, 60px)", backgroundColor: "rgb(0 0 0 / .22)" }}
      className="settings-surface fixed bottom-0 right-0 top-0 z-[100] flex items-center justify-center p-4"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label={`${label} tabs`} className="settings-tabs-modal">
        <header className="settings-tabs-modal-head">
          <span className="settings-avatar h-10 w-10" data-tone="violet"><Icon size={18} /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold text-dark-text">{label}</span>
            <span className="block text-xs text-dark-text3">{onCount} of {tabs.length} tabs visible to everyone</span>
          </span>
          <button type="button" onClick={onClose} aria-label="Close" className="settings-icon-tool"><X size={15} /></button>
        </header>

        <div className="settings-tabs-modal-meter" aria-hidden="true"><span style={{ width: `${tabs.length ? (onCount / tabs.length) * 100 : 0}%` }} /></div>

        <ol className="settings-tabs-modal-list">
          {tabs.map((tab, index) => (
            <li key={tab.key} data-off={!tab.enabled || undefined}>
              <span className="settings-tabs-modal-index">{index + 1}</span>
              <PanelsTopLeft size={14} className="shrink-0 text-dark-text3" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-dark-text">{tab.label}</span>
              {tab.locked ? (
                <span className="settings-chip settings-chip-filled" data-tone="violet"><Lock size={11} /> Always on</span>
              ) : (
                <>
                  <span className="settings-chip settings-chip-filled hidden sm:inline-flex" data-tone={tab.enabled ? "emerald" : "neutral"}>{tab.enabled ? "Enabled" : "Disabled"}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={tab.enabled}
                    aria-label={`${tab.label} tab`}
                    onClick={() => void toggle(tab.key, !tab.enabled)}
                    className="settings-menu-switch"
                   aria-busy={busy === tab.key} disabled={busy === tab.key}>
                    <span aria-hidden="true" className="settings-switch-track" />
                    <span aria-hidden="true" className="settings-switch-thumb">{busy === tab.key && <RefreshCw size={9} />}</span>
                  {busy === tab.key && <span className="sr-only">Working…</span>}</button>
                </>
              )}
            </li>
          ))}
        </ol>

        <footer className="settings-tabs-modal-foot">
          {error ? <span role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}</span> : <span className="text-xs text-dark-text3">Changes save instantly and apply to every user.</span>}
          <button type="button" onClick={onClose} className="settings-primary">Done</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
