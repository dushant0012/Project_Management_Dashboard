export type OperationsSection = "oos_workspace" | "marketplace_workspace";
export type OperationsLink = { section: OperationsSection; id: string; kind: "cases" | "investigations" | "work" };
export type OperationsUser = { role: string; department_name?: string | null };

export function isOperationsSection(section: string): section is OperationsSection {
  return section === "oos_workspace" || section === "marketplace_workspace";
}

/** Match the existing SOP feature path used by both workspace APIs. */
export function canViewOperationsWorkspace(section: OperationsSection, canUseFeature: (feature: string) => boolean, user?: OperationsUser | null): boolean {
  const department = section === "oos_workspace" ? "dept_customer_service" : "dept_marketplaces";
  const expectedDepartment = section === "oos_workspace" ? "customer service" : "marketplaces";
  const actualDepartment = user?.department_name?.trim().toLowerCase();
  if (user?.role !== "admin" && actualDepartment && actualDepartment !== expectedDepartment) return false;
  return canUseFeature("details") && canUseFeature("detail_workflow")
    && [department, "all_departments", "first_overview"].some(canUseFeature);
}

export function canEditOperationsWorkspace(canEdit?: (section: string) => boolean): boolean {
  return Boolean(canEdit?.("sop") || canEdit?.("tdo_sop"));
}

/** Empty parameters are not links and must not mask a valid record parameter. */
export function readOperationsLink(search: string): OperationsLink | null {
  const params = new URLSearchParams(search);
  const keys = [
    ["oos_case", "oos_workspace", "cases"],
    ["oos_investigation", "oos_workspace", "investigations"],
    ["marketplace_work", "marketplace_workspace", "work"],
  ] as const;
  for (const [key, section, kind] of keys) {
    const id = params.get(key)?.trim();
    if (id) return { section, id, kind };
  }
  return null;
}
