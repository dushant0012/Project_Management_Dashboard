import { useDashboardCustomization, type DashboardCustomizationDefinition } from "./dashboardCustomization";
import { returnsDashboardCustomization } from "./returnsCustomization";
import { shippingCostControlCustomization } from "./shippingCostControl/shippingCostControl";
import { productErrorsDashboardCustomization } from "./productErrorsCustomization";

export type SheetConnectionProvider = "shipping" | "dashboard";

export type SectionCustomizationRegistration = {
  sectionKey: string;
  dashboardId: string;
  accessSection: string;
  workspaceKey: string;
  title: string;
  sheetConnections: SheetConnectionProvider;
  customization: DashboardCustomizationDefinition;
};

const registrations: Record<string, SectionCustomizationRegistration> = {
  returns: {
    sectionKey: "returns",
    dashboardId: "returns",
    accessSection: "returns",
    workspaceKey: "returns",
    title: "Returns",
    sheetConnections: "dashboard",
    customization: returnsDashboardCustomization,
  },
  "shipping-cost-control": {
    sectionKey: "shipping-cost-control",
    dashboardId: "shipping_cost_control",
    accessSection: "warehouse",
    workspaceKey: "shipping-cost-control",
    title: "Shipping Cost Control",
    sheetConnections: "shipping",
    customization: shippingCostControlCustomization,
  },
  "product-errors": {
    sectionKey: "product-errors",
    dashboardId: "product_errors",
    accessSection: "product_errors",
    workspaceKey: "product-errors",
    title: "Product Errors",
    sheetConnections: "dashboard",
    customization: productErrorsDashboardCustomization,
  },
};

// Accept route-style and API-style section keys while keeping one canonical
// registration object. This prevents consumers from silently creating a
// second workspace/configuration when they use the underscore form.
registrations.product_errors = registrations["product-errors"];

export function resolveSectionCustomization(sectionKey: string): SectionCustomizationRegistration {
  const registration = registrations[sectionKey];
  if (!registration) throw new Error(`Section customization is not registered for "${sectionKey}".`);
  return registration;
}

export function listSectionCustomizations(): SectionCustomizationRegistration[] {
  return Object.values(registrations);
}

export function useSectionCustomization(sectionKey: string) {
  const registration = resolveSectionCustomization(sectionKey);
  return { registration, customization: useDashboardCustomization(registration.customization) };
}
