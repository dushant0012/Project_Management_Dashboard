/*
 * Product Errors › Incoming in the shared health layout (HealthHub), a child of the Audit Template. A batch's status
 * (Active, Stuck, Exception, Completed) are the board's columns; a batch card opens the tab's own batch dialog.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";
import type { IncomingBatch, IncomingBatchStatus } from "../../data/incomingBatches";

const STATUS: Record<IncomingBatchStatus, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  Exception: { title: "Exception", hint: "Open exception needs a decision", ok: "No batches with exceptions", tone: "bad", color: "#E5484D", level: "RED" },
  Stuck: { title: "Stuck", hint: "A stage is blocked", ok: "No stuck batches", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  Active: { title: "Active", hint: "Moving through stages", ok: "No active batches", tone: "neutral", color: "#06B6D4", level: "OK" },
  Completed: { title: "Completed", hint: "All stages finished", ok: "No completed batches", tone: "good", color: "#10B981", level: "OK" },
};
const ORDER: IncomingBatchStatus[] = ["Exception", "Stuck", "Active", "Completed"];
const number = (value: number) => value.toLocaleString("en-US");

function stageOf(batch: IncomingBatch) {
  return batch.stages.find(stage => stage.status === "active" || stage.status === "stuck") || batch.stages[batch.stages.length - 1];
}

function toHubModel(batches: IncomingBatch[], onOpen: (batch: IncomingBatch) => void): HubModel {
  const columns: HubColumn[] = ORDER.map(status => ({ key: `status:${status}`, title: STATUS[status].title, hint: STATUS[status].hint, ok: STATUS[status].ok, tone: STATUS[status].tone, color: STATUS[status].color }));
  const field = (label: string, value: string) => ({ label, value, note: null, url: null });
  const items = batches.map((batch): HubItem => {
    const meta = STATUS[batch.status];
    const stage = stageOf(batch);
    const done = batch.stages.filter(item => item.status === "completed").length;
    const openExceptions = batch.exceptions.filter(item => item.status === "Open").length;
    const tags: HubItem["tags"] = [];
    if (openExceptions) tags.push({ text: `${openExceptions} open exception${openExceptions === 1 ? "" : "s"}`, tone: "bad" });
    if (batch.priority === "Urgent" || batch.priority === "High") tags.push({ text: `${batch.priority} priority`, tone: "warn" });
    return {
      id: `incoming:${batch.id}`, level: meta.level, column: `status:${batch.status}`, title: `${batch.id} · ${batch.name}`, tag: batch.vendor,
      age: "", what: `${stage?.label ?? "-"} · ${done}/${batch.stages.length} stages · ${number(batch.totalItems)} items · ${batch.owner}`,
      tags, openProduct: () => onOpen(batch),
      detail: { title: batch.id, subtitle: batch.name, status: null, more: 0, note: batch.notes || null, table: null, link: null,
        fields: [field("Status", meta.title), field("Vendor", batch.vendor), field("Destination", batch.destination), field("Owner", batch.owner),
          field("Current stage", stage?.label ?? "-"), field("Progress", `${done}/${batch.stages.length}`), field("Items", number(batch.totalItems)),
          field("Priority", batch.priority), field("ETA", batch.eta || "-")] },
    };
  });
  const count = (status: IncomingBatchStatus) => batches.filter(batch => batch.status === status).length;
  const exceptions = batches.reduce((sum, batch) => sum + batch.exceptions.filter(item => item.status === "Open").length, 0);
  return {
    overall: exceptions || count("Exception") ? "RED" : count("Stuck") ? "YELLOW" : "OK", glanceTitle: "Batches by status",
    headline: `${batches.length} ${batches.length === 1 ? "batch" : "batches"}`, summary: `${number(exceptions)} open exception${exceptions === 1 ? "" : "s"}`,
    nums: ORDER.map(status => ({ value: String(count(status)), label: STATUS[status].title, color: STATUS[status].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function IncomingBatchHealth({ batches, onOpen, headerActions }: {
  batches: IncomingBatch[]; onOpen: (batch: IncomingBatch) => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("incoming-batch");
  const model = useMemo(() => apply(toHubModel(batches, onOpen)), [batches, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="incoming-batch" title="Incoming Batches" model={model} fetchedAt={null} tagLabel="Batch"
    refreshing={false} onRefresh={() => undefined} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}
