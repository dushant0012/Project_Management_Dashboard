import { useCallback, useMemo, useRef } from "react";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import type { WidgetSettings } from "./types";
import type { CustomTab, useAttachedWidgets } from "./AttachedWidgets";

/* ── Tabs made from a tool ─────────────────────────────────────
 * A tool dropped on a popup's tab strip becomes a tab of its own. Those tabs
 * live in the tools store (`useAttachedWidgets`), which asks before removing
 * one — cached keeps its contents, permanent erases them and records it in the
 * Recycle Bin — and keeps what the tool holds under `${tabId}_${widgetId}`.
 *
 * Pages used to keep these tabs in a separate preference list, deleted without
 * asking and with the tool's contents never saved. That list is still read, and
 * folded into the tools store the first time anyone adds or removes a tab —
 * adopting on an edit rather than on load, so a slow server response for either
 * store cannot drop tabs saved before the move.
 */
export function useToolTabs(
  tools: ReturnType<typeof useAttachedWidgets>,
  recordKey: string,
  legacyPrefKey: string,
  canWrite = true,
) {
  const [legacy, setLegacy] = useUserPreferenceState<CustomTab[]>(legacyPrefKey, [], canWrite);
  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;
  const stored = tools.tabs[recordKey];

  const tabs = useMemo(() => {
    const own = stored ?? [];
    const ids = new Set(own.map((t) => t.id));
    return [...legacy.filter((t) => !ids.has(t.id)), ...own];
  }, [legacy, stored]);

  const adoptLegacy = useCallback(() => {
    if (!canWriteRef.current || !legacy.length) return;
    tools.replaceTabs(recordKey, tabs);
    setLegacy([]);
  }, [legacy.length, tabs, tools, recordKey, setLegacy]);

  /** Returns the new tab's id, which doubles as its tab key. */
  const addTab = useCallback((widgetId: string, label: string) => {
    if (!canWriteRef.current) return "";
    adoptLegacy();
    return tools.addTab(recordKey, widgetId, label);
  }, [adoptLegacy, tools, recordKey]);

  /** Ask first — the tools store's own removal dialog. */
  const requestRemove = useCallback((tab: CustomTab) => {
    if (!canWriteRef.current) return;
    adoptLegacy();
    tools.requestRemoveTab(recordKey, tab.id, tab.widgetId, tab.label);
  }, [adoptLegacy, tools, recordKey]);

  const settingsFor = useCallback(
    (tab: CustomTab, defaults: WidgetSettings = {}): WidgetSettings => ({
      ...defaults,
      ...(tools.settings[`${tab.id}_${tab.widgetId}`] || {}),
    }),
    [tools.settings],
  );

  const patchSettings = useCallback(
    (tab: CustomTab, patch: WidgetSettings) => { if (canWriteRef.current) tools.patchSettings(`${tab.id}_${tab.widgetId}`, patch); },
    [tools],
  );

  return { tabs, addTab, requestRemove, settingsFor, patchSettings, canRemove: canWrite && tools.canDeleteTools };
}
