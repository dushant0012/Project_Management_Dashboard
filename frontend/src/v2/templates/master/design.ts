import { useSyncExternalStore } from "react";
import type { MasterLook } from "../../../lib/masterShared";

let draft: MasterLook | null = null;
const listeners = new Set<() => void>();
export function setV2MasterDraft(value: MasterLook | null) {
  draft = value;
  listeners.forEach(listener => listener());
}
export function useV2MasterDraft() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => draft);
}
