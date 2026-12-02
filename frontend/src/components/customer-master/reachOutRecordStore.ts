import type { StoredReachOut } from "./bodies/ReachOutsBodies";

export function signedInName() {
  try {
    const user = JSON.parse(localStorage.getItem("tdo_user") || "null") as { name?: string; email?: string } | null;
    return String(user?.name || user?.email || "");
  } catch {
    return "";
  }
}

export function readStoredReachOuts(stored: unknown, recordKey: string): StoredReachOut[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter(item => item && typeof item === "object").map((item, index) => {
    const value = item as Partial<StoredReachOut>;
    const numericId = Number(value.id);
    const fallbackId = Math.max(1, (Date.parse(String(value.created_at || value.occurred_at || "")) || Date.now()) + index);
    const channel = String(value.channel || "instagram").trim().toLowerCase().replace(/\s+/g, "_");
    const outcome = String(value.outcome || "replied").trim().toLowerCase().replace(/\s+/g, "_");
    const assignees = Array.isArray(value.assignees)
      ? [...new Map(value.assignees.map(name => String(name || "").trim()).filter(Boolean).map(name => [name.toLocaleLowerCase(), name])).values()]
      : [];
    return {
      id: Number.isSafeInteger(numericId) && numericId > 0 ? numericId : fallbackId,
      customer_id: null,
      customer_key: String(value.customer_key || recordKey),
      occurred_at: String(value.occurred_at || value.created_at || new Date().toISOString()),
      author_name: String(value.author_name || assignees[0] || "Team member"),
      channel,
      worked: value.worked !== false,
      outcome,
      notes: String(value.notes || ""),
      created_at: value.created_at,
      ...(typeof value.request_id === "string" ? { request_id: value.request_id } : {}),
      ...(assignees.length ? { assignees } : {}),
    };
  });
}
