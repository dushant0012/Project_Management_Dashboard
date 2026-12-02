/* What each person's browser remembers about the Task Template. Its own keys, so trying
   things on the demo board never changes the saved view or filters of Task Management. */
const key = (name: string) => `tdo.task_template.${name}`;
export const COLLAPSED_KEY = key("collapsed");
// The open list and section survive a refresh.
export const LIST_KEY = key("activeList");
export const SECTION_KEY = key("section");
export const MY_VIEW_KEY = key("myView");
export const PREFS_KEY = key("boardPrefs.v1");
export const GROUP_BY_KEY = key("groupBy.v2");
// Status columns can be dragged into another order; it's remembered per person.
export const STATUS_ORDER_KEY = key("statusOrder.v1");

export function readPref<T>(storageKey: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || "null");
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}
export const savePref = (storageKey: string, value: unknown) => { try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* not remembered, still works */ } };
