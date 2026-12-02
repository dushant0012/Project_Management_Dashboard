import { FilterToolbar, calendarDateFilters } from "../components/custom-pages/Filters";
import { daysAgoISO, todayISO } from "../lib/dateRange";
import type { SectionAccess } from "../types";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature } from "../lib/dashboardMenu";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { OrdersToolbar } from "../components/orders/OrdersToolbar";
import ChargebackRiskPage from "./ChargebackRiskPage";

interface Props {
  auth: {
    user: { role: string } | null;
    sections?: SectionAccess | null;
    canEdit: (section: string) => boolean;
  };
}

/** The existing queue keeps its CS feature grants and saved date preferences. */
export default function OrdersChargebackRiskPage({ auth }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "customer_service");
  const canUse = (key: string) => canUseDashboardFeature(dashboard, key, auth.user?.role, auth.sections?.customer_service, dashboards);
  const [days, setDays] = useUserPreferenceState("customerService.days", 30);
  const [customRange, setCustomRange] = useUserPreferenceState("chargebackRisk.dateRange", { start: "", end: "" });
  const dateFrom = customRange.start || (days ? daysAgoISO(days - 1) : "");
  const dateTo = customRange.end || (days ? todayISO() : "");
  const dates = calendarDateFilters(dateFrom, dateTo, (from, to) => { setCustomRange({ start: from, end: to }); setDays(0); }, { allowAll: true, presetsInCalendar: true, ariaLabel: "Chargeback risk date range" });

  return <div className="h-full min-h-0">
    <OrdersToolbar><FilterToolbar
      {...dates}
      period={{ ...dates.period, onChange: value => { setDays(value); setCustomRange({ start: "", end: "" }); } }}
    /></OrdersToolbar>
    <ChargebackRiskPage embedded useHostDateRange dateFrom={dateFrom} dateTo={dateTo}
      canEdit={auth.canEdit("chargeback_risk") && canUse("can_feature_cs_chargeback_actions")}
      canOpenCase={canUse("can_feature_cs_chargeback_case")} />
  </div>;
}
