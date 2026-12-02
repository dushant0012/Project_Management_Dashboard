

export type AuditField = { key: string; label: string; kind: "text" | "long" | "dropdown"; options?: string[] };
export type Item = { id: number; data: Record<string, string>; updated_by?: string; updated_at?: string };
export type Payload = { audit: { key: string; label: string; fields: AuditField[] }; items: Item[]; can_edit: boolean; people?: string[] };
export type View = "sheet" | "board";
export type Status = "error" | "warning" | "passed" | "open";
export type HistoryEntry = { id: number; body: string; actor: string | null; created_at: string };
export type Quick = { stat: Set<Status>; pri: Set<string> };
