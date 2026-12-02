/// <reference types="vite/client" />
import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { DashboardMenuItem } from "./dashboardMenu";

// The build discovers installed pages. Removing a page also removes it from
// navigation and Settings, without maintaining another list of imports.
const pages = import.meta.glob<Record<string, ComponentType<any>>>("../pages/*.tsx");
export const installedPageNames = new Set(
  Object.keys(pages).map(path => path.slice("../pages/".length, -".tsx".length)),
);
const components = new Map<string, LazyExoticComponent<ComponentType<any>>>();
const prefetched = new Set<string>();

/** Start a page chunk while the pointer is still on its nav link. */
export function prefetchDashboardPage(component: string | null | undefined) {
  if (!component || prefetched.has(component)) return;
  const load = pages[`../pages/${component}.tsx`];
  if (!load) return;
  prefetched.add(component);
  void load().catch(() => { prefetched.delete(component); });
}

export function dashboardPage(item: DashboardMenuItem) {
  const path = `../pages/${item.component}.tsx`;
  const load = pages[path];
  if (!load) return null;
  const exportName = item.export_name || "default";
  const key = `${path}:${exportName}`;
  let component = components.get(key);
  if (!component) {
    component = lazy(async () => {
      const module = await load();
      if (!module[exportName]) throw new Error(`The ${item.label} page is unavailable in this build.`);
      return { default: module[exportName] };
    });
    components.set(key, component);
  }
  return component;
}
