type ReviewDashboard = { id: string; path: string; label: string };

// These workspace routes render existing dashboards under a different URL.
const WORKSPACE_REVIEW_IDS: Record<string, string> = {
  "/inventory/oos": "product_errors",
  "/inventory/wholesale-oos": "customer_master",
  "/orders/chargeback-risk": "customer_service",
  "/audit-template": "audit",
};

export function resolveReviewDashboard(pathname: string, dashboards: readonly ReviewDashboard[]) {
  // These admin pages are registered directly by App rather than the dashboard menu.
  const adminPage = pathname === "/bot-management" ? { id: "bot_management", label: "Bot management" }
    : pathname === "/ai-usages" || pathname.startsWith("/ai-usages/") ? { id: "ai_usages", label: "AI usages" } : null;
  if (adminPage) return { ...adminPage, pathname };
  const keyAfter = (prefix: string) => pathname.startsWith(prefix)
    ? decodeURIComponent(pathname.slice(prefix.length)) : null;
  const ecommerceKey = keyAfter("/ecommerce-management/d/");
  const sheetKey = keyAfter("/custom-sheet/");
  const customId = keyAfter("/custom-page/");
  const dashboard = dashboards.find(item => item.path === pathname)
    || dashboards.find(item => item.id === WORKSPACE_REVIEW_IDS[pathname])
    || (ecommerceKey ? dashboards.find(item => item.id === "ecommerce_dashboard") : undefined);
  if (!dashboard && !customId && !sheetKey) return null;
  const id = sheetKey ? `sheet:${sheetKey}` : ecommerceKey ? `ecommerce:${ecommerceKey}`
    : dashboard?.id || `custom:${customId}`;
  return { id, pathname, label: dashboard?.label || "Panel" };
}
