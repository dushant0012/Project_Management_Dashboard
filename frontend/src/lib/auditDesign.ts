/**
 * The Audit Template's design: the same Customize (choices, ready-made looks, design.css) Task Template uses,
 * saved once under the shared "audit.look" key and shown on the Audit Template and every page linked to it.
 * While Customize is open its draft is shown instead (live), through a small store both the editor and MasterLookScope read.
 */
import { useEffect, useSyncExternalStore } from "react";
import { ACCENTS, normalize, type TaskDesign } from "../components/task_template/design/design";
import { useAuditLook } from "./masterShared";
import "../components/audit_template/customize/auditDesign.css";

let draft: TaskDesign | null = null;
const listeners = new Set<() => void>();
export function setAuditDraft(next: TaskDesign | null) { draft = next; listeners.forEach(listener => listener()); }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useAuditDraft = () => useSyncExternalStore(subscribe, () => draft);

/** Every page built from the Audit Template's pieces (AuditPage, HealthHub) says so while it is on screen, so the Audit Template design
 *  reaches it wherever it is shown (any route, any tab), not only on the paths listed in masterShared. */
let surfaces = 0;
const surfaceListeners = new Set<() => void>();
const subscribeSurfaces = (listener: () => void) => { surfaceListeners.add(listener); return () => { surfaceListeners.delete(listener); }; };
export function useAuditSurface() {
  useEffect(() => {
    surfaces += 1; surfaceListeners.forEach(listener => listener());
    return () => { surfaces -= 1; surfaceListeners.forEach(listener => listener()); };
  }, []);
}
export const useAuditSurfaceShown = () => useSyncExternalStore(subscribeSurfaces, () => surfaces > 0);

/** What is saved, as a design; anything else stored under the key (an older look) shows as the default. */
export function useAuditDesign() {
  const { look, canEdit, loaded } = useAuditLook();
  const raw = (look ?? {}) as TaskDesign;
  const accent = ACCENTS.some(item => item.value && item.value === raw.accent) ? raw.accent : undefined;
  return { design: normalize({ ...raw, accent }), canEdit, loaded };
}
