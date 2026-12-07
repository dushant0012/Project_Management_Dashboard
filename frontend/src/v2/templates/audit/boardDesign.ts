import type { BoardLook, HealthKey } from "./board";

/** What the AI audit template's Customize changes for the Board: the Board look and the names and colours of the status columns. */
export interface BoardDesign {
  board?: BoardLook;
  statuses?: Partial<Record<HealthKey, { label?: string; color?: string }>>;
}
