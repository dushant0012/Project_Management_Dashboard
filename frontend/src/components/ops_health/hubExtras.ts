/*
 * What people add to a page HealthHub draws (the server's health pages and Products › Product Sync):
 * subtasks, their own name for an item, and items added from a board column's +. Kept on the dashboard,
 * never in the bots' sheets; an item is keyed by the sheet's own ID for it ("manual:<id>" when added here).
 * One hook, so every such page gets the same thing the audit template has.
 */
import { useCallback, useEffect, useMemo } from "react";
import {
  useAddOpsHealthBoardGroupMutation, useAddOpsHealthItemMutation, useDeleteOpsHealthBoardColumnMutation, useDeleteOpsHealthItemMutation,
  useDeleteOpsHealthNativeItemMutation, useGetOpsHealthSubtasksQuery, useSaveOpsHealthLevelMutation,
  useSaveOpsHealthSubtasksMutation, useSaveOpsHealthTitleMutation, useUpdateHealthAuditItemMutation, type HubPageKind, type ManualItem,
} from "../../store/merchandisingApi";
import { useSubtaskSaving, type ChecklistItem } from "../task_template/views/checklist";
import type { Signals } from "../task_template/views/signals";
import type { HubColumn, HubItem, HubModel, HubSubtasks } from "./HealthHub";
import type { HealthAuditStatus, HealthLevel, HealthTone } from "../../types/opsHealth";
import { appendAuditBoard, healthAuditItemKey, readAuditValue, visibleHealthBoard } from "./auditHealthModel";

const POLL_MS = 30_000; // small, and edited by people: read more often than the sheets
const problem = (error: unknown, fallback: string) => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail;
  return typeof detail === "string" ? detail : fallback;
};
// app.db stores SQLite UTC ("YYYY-MM-DD HH:MM:SS", no zone).
const when = (at: string) => new Date(`${at.replace(" ", "T")}Z`);

// An added item takes its column's level: a red column's items are urgent, a green column's on track.
const LEVEL_OF_TONE: Partial<Record<HealthTone, HealthLevel>> = { bad: "RED", warn: "YELLOW", good: "OK" };

function boardPosition(item: HubItem): number {
  const position = item.audit?.position ?? 0;
  if (position < 0) return position;
  return item.key?.startsWith("manual:") ? 0 : 1;
}

function addedItem(item: ManualItem, column: HubColumn | undefined): HubItem {
  const by = item.created_by || "someone";
  const days = Math.floor((Date.now() - when(item.created_at).getTime()) / 86_400_000);
  return {
    id: `manual:${item.id}`, key: `manual:${item.id}`, level: (column && LEVEL_OF_TONE[column.tone]) || "YELLOW",
    column: column?.key ?? item.column_key, title: item.title, tag: null,
    age: days < 1 ? "today" : `${days}d`, what: `Added by ${by}`, tags: [{ text: "Added here", tone: "info" }],
    detail: {
      title: item.title, subtitle: `Added on the dashboard by ${by}`, status: null, more: 0, table: null, link: null,
      fields: [{ label: "Added by", value: by, note: null, url: null }, { label: "Added", value: when(item.created_at).toLocaleString(), note: null, url: null }],
      note: "Added on the dashboard, so the bots' sheet doesn't have it. Delete it from its ⋯ menu once it's done.",
    },
  };
}

export function useHubExtras(kind: HubPageKind) {
  const saved = useGetOpsHealthSubtasksQuery(kind, { pollingInterval: POLL_MS, skipPollingIfUnfocused: true });
  const [saveSubtasks] = useSaveOpsHealthSubtasksMutation();
  const [saveTitle] = useSaveOpsHealthTitleMutation();
  const [addItem] = useAddOpsHealthItemMutation();
  const [addBoardGroup] = useAddOpsHealthBoardGroupMutation();
  const [deleteBoardColumn] = useDeleteOpsHealthBoardColumnMutation();
  const [deleteItem] = useDeleteOpsHealthItemMutation();
  const [deleteNativeItem] = useDeleteOpsHealthNativeItemMutation();
  const [saveLevel] = useSaveOpsHealthLevelMutation();
  const [updateAudit] = useUpdateHealthAuditItemMutation();
  const audit = saved.data?.audit_template;
  const { refetch } = saved;
  useEffect(() => {
    const refresh = () => { void refetch(); };
    window.addEventListener("tdo:audit-updated", refresh);
    return () => window.removeEventListener("tdo:audit-updated", refresh);
  }, [refetch]);
  const serverLists = useMemo(() => saved.data && ({ ...saved.data.items, ...Object.fromEntries((audit?.items ?? []).map(item => [
    healthAuditItemKey(item.id), readAuditValue<ChecklistItem[]>(item.data.subtasks, []),
  ])) }), [saved.data, audit]);
  const { lists, change } = useSubtaskSaving(serverLists, saved.isFetching ? undefined : saved.startedTimeStamp,
    (key, next, previous) => saveSubtasks({ kind, key, subtasks: next, previous: key.startsWith("audit:") ? previous : undefined }).unwrap());
  const onRename = useCallback((key: string, title: string) => saveTitle({ kind, key, title }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't rename it")), [kind, saveTitle]);
  const onAdd = useCallback((column: HubColumn, title: string) => addItem({ kind, column: column.key, title, audit_status: column.auditStatus, audit_group: column.auditGroup }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't add it")), [kind, addItem]);
  const onAddGroup = useCallback(async (name: string, color?: string) => {
    try { return await addBoardGroup({ kind, name, color }).unwrap(); }
    catch (error) { throw new Error(problem(error, "Couldn't add the group")); }
  }, [addBoardGroup, kind]);
  const onRemoveColumn = useCallback((column: HubColumn) => deleteBoardColumn({ kind, column: column.key }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't delete the column")), [deleteBoardColumn, kind]);
  const onRemove = useCallback((item: HubItem) => {
    const key = item.key || item.id;
    const request = item.audit || key.startsWith("manual:")
      ? deleteItem({ kind, id: key.replace(/^manual:/, "") })
      : deleteNativeItem({ kind, key });
    return request.unwrap().then(() => null, (error: unknown) => problem(error, "Couldn't delete it"));
  }, [kind, deleteItem, deleteNativeItem]);
  const onLevel = useCallback((key: string, level: HealthLevel | "") => saveLevel({ kind, key, level }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't change the level")), [kind, saveLevel]);
  const onAuditStatus = useCallback((id: number, status: HealthAuditStatus) => updateAudit({ kind, id, field: "status", value: status }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't change the status")), [kind, updateAudit]);
  const onAuditSignals = useCallback((id: number, next: Signals, previous: Signals) => updateAudit({ kind, id, field: "signals",
    value: JSON.stringify(next), previous_value: JSON.stringify(previous) }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't save the signals")), [kind, updateAudit]);
  const onAuditPriority = useCallback((id: number, priority: string) => updateAudit({ kind, id, field: "priority", value: priority }).unwrap()
    .then(() => null, (error: unknown) => problem(error, "Couldn't change the priority")), [kind, updateAudit]);
  // Without the server's answer (still loading, or none) the page shows none of this.
  const subtasks = useMemo<HubSubtasks | undefined>(() => (saved.data
    ? { lists, canEdit: saved.data.can_edit, onChange: change, onRename, onAdd, onAddGroup, onRemoveColumn, onRemove, onLevel, onAuditStatus, onAuditSignals, onAuditPriority } : undefined),
  [saved.data, lists, change, onRename, onAdd, onAddGroup, onRemoveColumn, onRemove, onLevel, onAuditStatus, onAuditSignals, onAuditPriority]);
  const titles = saved.data?.titles;
  const levels = saved.data?.levels;
  const manual = saved.data?.manual;
  const hiddenKeys = saved.data?.hidden_item_keys;
  /** The page's model with the items the team added (in their column; the first one if it's gone) and the names
   *  and levels they set (the sheet's own kept beside them, for "Use the sheet's …"). */
  const apply = useCallback((model: HubModel | null): HubModel | null => {
    if (!model) return model;
    if (hiddenKeys?.length) {
      const hidden = new Set(hiddenKeys);
      model = { ...model, items: model.items.filter(item => !hidden.has(item.key || item.id)) };
    }
    if (audit) model = appendAuditBoard(model, audit);
    const added = (manual ?? []).map(item => addedItem(item, model.columns.find(column => column.key === item.column_key) ?? model.columns[0]));
    const items = [...model.items, ...added].sort((left, right) => boardPosition(left) - boardPosition(right)).map(item => {
      const title = item.key ? titles?.[item.key] : undefined;
      if (item.audit) return title ? { ...item, title, detail: { ...item.detail, title } } : item;
      const level = item.key ? levels?.[item.key] : undefined;
      if (!title && !level) return item;
      return { ...item, ...(title ? { title, sheetTitle: item.title } : {}), ...(level ? { level, sheetLevel: item.level } : {}) };
    });
    const merged = { ...model, items };
    return audit ? visibleHealthBoard(merged, audit.hidden_board_columns ?? {}) : merged;
  }, [audit, titles, levels, manual, hiddenKeys]);
  return { subtasks, apply, failed: Boolean(saved.error) && !saved.data };
}
