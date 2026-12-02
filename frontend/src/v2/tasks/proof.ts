/**
 * Proof that a fix worked. A fix task is tied to one problem on one record;
 * after it's marked done, the page's own check runs again:
 *   - problem gone            → proved
 *   - still there, < 7 days   → watching (numbers need time to move)
 *   - still there, 7+ days    → didn't work: send it back
 * Nothing is stored: it's worked out from the live data each time.
 */
import { useMemo } from "react";
import type { BoardTask } from "../../components/task_management/model";
import { useGetPageQuery } from "../api/v2Api";
import { draftFor } from "../templates/audit/AuditOverview";
import { auditRows, buildTree } from "../templates/audit/audit";
import type { ProposalSource } from "../templates/task/TaskTemplate";
import type { TreeRow } from "../types";
import { rangeForDays } from "../ui/Controls";
import { fixStage } from "./recordTasks";

export const PROOF_DAYS = 7;
export type ProofState = "proved" | "watching" | "failed" | "unknown";
export interface Proof { task: BoardTask; state: ProofState; days: number; recheck: string }

const rowOf = (t: BoardTask) => /^audit:\s*[^:]+:(.+)$/i.exec(t.style ?? "")?.[1]?.trim() ?? "";

export function useFixProof(source: ProposalSource | undefined, tasks: BoardTask[]) {
  const range = useMemo(() => (source?.kind === "audit" && source.days ? rangeForDays(source.days) : null), [source]);
  const { data } = useGetPageQuery({ page: source?.page ?? "", start: range?.start, end: range?.end, params: source?.params }, { skip: !source });
  return useMemo(() => {
    const empty = { proofs: [] as Proof[], proved: 0, watching: 0, failed: 0 };
    if (!data || !source) return empty;
    const prefix = `audit: ${source.page}:`.toLowerCase();
    const done = tasks.filter((t) => (t.style ?? "").toLowerCase().startsWith(prefix) && fixStage(t) === "fixed" && !/:plan:/i.test(t.style ?? ""));
    if (!done.length) return empty;
    const tree = buildTree(data.rows);
    const audited = auditRows(tree, source.config);
    const titles = new Map<string, Set<string>>();
    const walk = (r: TreeRow) => {
      titles.set(r.id.toLowerCase(), new Set((audited.get(r.id)?.findings ?? []).map((f) => draftFor(f, r).title)));
      r.children.forEach(walk);
    };
    tree.forEach(walk);
    // A page that sends only some of its rows can't vouch for a row it didn't send.
    const partial = (data.meta.total ?? data.rows.length) > data.rows.length;
    const proofs = done.map((task): Proof => {
      const since = task.updated_at ? new Date(task.updated_at) : new Date();
      const days = Math.max(0, Math.floor((Date.now() - since.getTime()) / 86_400_000));
      const recheck = new Date(since.getTime() + PROOF_DAYS * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const found = titles.get(rowOf(task).toLowerCase());
      const state: ProofState = !found ? (partial ? "unknown" : "proved") : !found.has(task.image_label ?? "") ? "proved" : days >= PROOF_DAYS ? "failed" : "watching";
      return { task, state, days, recheck };
    });
    const n = (s: ProofState) => proofs.filter((p) => p.state === s).length;
    return { proofs, proved: n("proved"), watching: n("watching"), failed: n("failed") };
  }, [data, source, tasks]);
}
