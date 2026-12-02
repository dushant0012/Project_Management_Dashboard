import type { VisibilityUserRules } from "../types";
import { canOpenDashboard, type DashboardMenuItem } from "./dashboardMenu";

type PageUser = { role: string; department_name?: string | null };
type PageSections = Record<string, { can_view?: boolean }>;

const DEPARTMENT_SECTIONS: Record<string, string> = {
  SEO: "seo", Content: "content", Ads: "ads", Product: "products",
  "Customer Service": "customer_service", Klaviyo: "email", "TDO SOP": "tdo_sop",
};

export function defaultPagePath(user: PageUser | null, sections: PageSections | null, dashboards: DashboardMenuItem[]): string {
  if (!user) return "/login";
  if (sections === null && user.role !== "admin") return "/login";
  const allowed = dashboards.filter(page => page.navigation && page.path.startsWith("/") && !page.redirect &&
    canOpenDashboard(page, user.role, section => sections?.[section]?.can_view === true));
  const preferred = DEPARTMENT_SECTIONS[user.department_name || ""] || "content";
  return (allowed.find(page => page.section === preferred) ??
    allowed.find(page => !page.locked) ?? allowed[0])?.path ?? "/no-access";
}

export function permissionSnapshot(access?: object): Record<string, boolean> {
  return Object.fromEntries(Object.entries(access || {}).filter(([key]) => key.startsWith("can_")).map(([key, value]) => [key, value === true]));
}

export function samePermissions(left?: object, right?: object): boolean {
  const a = permissionSnapshot(left), b = permissionSnapshot(right);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => Boolean(a[key]) === Boolean(b[key]));
}

export function changedAccessRules(current: VisibilityUserRules[], baseline: VisibilityUserRules[], sectionKeys: readonly string[]) {
  const previous = new Map(baseline.map(user => [user.user_id, user]));
  const allowed = new Set(sectionKeys);
  return current.filter(user => user.role !== "admin").flatMap(user =>
    Object.entries(user.sections).flatMap(([section, access]) => {
      const before = previous.get(user.user_id)?.sections[section];
      if (!allowed.has(section) || samePermissions(access, before)) return [];
      return [{ user_id: user.user_id, section, ...permissionSnapshot(access), expected_previous: permissionSnapshot(before) }];
    }),
  );
}

export function reconcileAccessRules(
  current: VisibilityUserRules[], baseline: VisibilityUserRules[], incoming: VisibilityUserRules[],
  sectionKeys: readonly string[],
): { current: VisibilityUserRules[]; baseline: VisibilityUserRules[] } {
  const drafts = new Map(current.map(user => [user.user_id, user]));
  const previous = new Map(baseline.map(user => [user.user_id, user]));
  const nextBaseline: VisibilityUserRules[] = [];
  const nextCurrent = incoming.map(saved => {
    const draft = drafts.get(saved.user_id);
    const before = previous.get(saved.user_id);
    const sections: VisibilityUserRules["sections"] = {};
    const snapshots: VisibilityUserRules["sections"] = {};
    for (const section of sectionKeys) {
      const changed = saved.role !== "admin" && draft?.role !== "admin" && draft &&
        !samePermissions(draft.sections[section], before?.sections[section]);
      const savedAccess = saved.sections[section] || { can_view: false, can_edit: false };
      sections[section] = changed ? draft.sections[section] : savedAccess;
      snapshots[section] = changed
        ? before?.sections[section] || { can_view: false, can_edit: false }
        : savedAccess;
    }
    // Fresh membership and identity metadata always win. A dirty section keeps
    // its old snapshot so a concurrent permission change still produces 409.
    nextBaseline.push({ ...saved, sections: snapshots });
    return { ...saved, sections };
  });
  return { current: nextCurrent, baseline: nextBaseline };
}
