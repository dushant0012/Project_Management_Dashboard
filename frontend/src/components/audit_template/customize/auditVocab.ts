/*
 * What the Audit Template's Customize lists in its pop-up, Overview and glance sections: the audit pop-up's own
 * tabs, Overview parts and details, and the glance wording. Kept apart from Task Template's editor, which has
 * its own (Task Management's blocks, subtasks and notes).
 */
import type { ReactNode } from "react";
import { AUDIT_BLOCKS, AUDIT_CATALOG } from "../config";
import { AUDIT_DETAIL_FIELDS, AUDIT_EXTRAS, AUDIT_OVERVIEW_PARTS, type DetailField, type Extra, type OverviewPart } from "../../task_template/design/design";

export type AuditVocab = {
  blocks: Record<string, { label: string; icon: ReactNode; desc: string; standard: boolean }>;
  standard: readonly string[];
  parts: { value: OverviewPart; label: string; hint: string }[];
  fields: { value: DetailField; label: string }[];
  extras: { value: Extra; label: string; hint: string }[];
};

export const AUDIT_VOCAB: AuditVocab = {
  blocks: AUDIT_BLOCKS,
  standard: AUDIT_CATALOG.standard,
  parts: AUDIT_OVERVIEW_PARTS,
  fields: AUDIT_DETAIL_FIELDS,
  extras: AUDIT_EXTRAS,
};
