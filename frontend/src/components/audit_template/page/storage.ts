

export const AUDIT_COL_ORDER_KEY = "tdo.audit.boardOrder.v1";
export const AUDIT_COL_COLLAPSED_KEY = "tdo.audit.boardCollapsed.v1";
export const readList = (key: string): string[] => { try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
export const writeList = (key: string, value: string[]) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not remembered */ } };
