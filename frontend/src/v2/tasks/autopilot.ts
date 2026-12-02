/**
 * Autopilot: kinds of fix a bot does without asking first. A rule is
 * "<page>|<check key>"; set from a proposal ("Always do this kind") and listed
 * on the Company page. Kinds that need a person (money, a decision) can't be
 * put on autopilot. Saved for everyone in the Tasks page workspace.
 */
import { useCallback, useMemo } from "react";
import { useGetWorkspaceQuery, useSaveWorkspaceMutation } from "../api/v2Api";
import type { Workspace } from "../types";

export interface AutopilotRule { label: string; page: string; by: string; at: string }
type Ws = Workspace & { autopilot?: Record<string, AutopilotRule> };

/** Most the autopilot approves per browser per day, so a bad rule can't flood the bots. */
export const AUTOPILOT_DAILY_CAP = 25;
export const ruleKey = (page: string, check: string) => `${page}|${check}`;

const dayKey = () => `v2:autopilot:${new Date().toISOString().slice(0, 10)}`;
export function doneToday(): number {
  try {
    return Number(localStorage.getItem(dayKey()) || 0);
  } catch {
    return 0;
  }
}
export function countDone(n = 1) {
  try {
    localStorage.setItem(dayKey(), String(doneToday() + n));
  } catch {
    /* private mode */
  }
}

export function useAutopilot() {
  const { data } = useGetWorkspaceQuery("tasks");
  const [save] = useSaveWorkspaceMutation();
  const rules = useMemo(() => (data as Ws | undefined)?.autopilot ?? {}, [data]);
  const set = useCallback(
    (key: string, rule: AutopilotRule | null) => {
      const next = { ...rules };
      if (rule) next[key] = rule;
      else delete next[key];
      return save({ page: "tasks", data: { ...(data ?? {}), autopilot: next } as Workspace }).unwrap();
    },
    [rules, data, save],
  );
  return { rules, set, ready: data !== undefined };
}
