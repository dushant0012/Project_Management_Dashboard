import { PanelTitle } from "../components/products/PanelTitle";
import { daysAgoISO, todayISO } from "../lib/dateRange";
import { marketingToolbarDates, useMarketingDateRange } from "../components/marketingFilters";
import { OrdersPageTitle } from "../components/orders/OrdersToolbar";
import MetaGalleryTab from "../components/ads/meta/MetaGalleryTab";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";

interface Props {
  auth: {
    canView: (s: string) => boolean;
    user?: { role?: string } | null;
    sections?: Record<string, Record<string, boolean | undefined>> | null;
  };
}

export default function SocialMediaPage({ auth }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "social_media");
  // Menu tab switch (everyone) and the person's own switch must both be on.
  const allowed = (tab: string, feature: string) => isDashboardTabOn(dashboards, "social_media", tab) &&
    canUseDashboardFeature(dashboard, `can_feature_social_media_${feature}`, auth.user?.role, auth.sections?.social_media, dashboards);
  const socialAccess = {
    instagram: allowed("instagram", "instagram"),
    gallery: allowed("media_gallery", "gallery"),
    leads: canUseDashboardFeature(dashboard, "can_feature_social_media_leads", auth.user?.role, auth.sections?.social_media, dashboards),
  };
  const { start, end, setRange, grouped } = useMarketingDateRange("socialMedia.start", "socialMedia.end", daysAgoISO(29), todayISO());

  return (
    <div className="w-full min-w-0 p-4 lg:p-6">
      <div className={grouped ? "contents" : "flex items-center justify-between mb-5 gap-3 flex-wrap"}>
        <OrdersPageTitle><div>
          <PanelTitle className="text-xl font-bold text-dark-text">Social Media</PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">
            Facebook &amp; Instagram gallery creatives, placement performance, and engagement data
          </p>
        </div></OrdersPageTitle>
      </div>

      <MetaGalleryTab start={start} end={end} socialOnly socialAccess={socialAccess} toolbarDates={marketingToolbarDates(start, end, setRange)} />
    </div>
  );
}

