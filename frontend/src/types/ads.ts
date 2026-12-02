// Types for the Ads dashboard. Mirrors backend/routes/ads.py response shapes.
// Spend, ROAS, CPA, CAC removed — those were fake (revenue × 0.30).
// All metrics here are real GA4 data.

export interface AdsKpi {
  value: number;
  delta_pct: number;
  delta_label: string;
}

export interface AdsTrendPoint {
  date: string;
  revenue: number;
  sessions: number;
}

export interface AdsSparklinePoint {
  date: string;
  value: number;
}

export interface AdsSparklineKpi {
  value: number;
  series: AdsSparklinePoint[];
}

export interface AdsChannel {
  name: string;
  pct: number;
  color: string;
}

/** Revenue breakdown per paid channel — real GA4 purchaseRevenue per channelGroup */
export interface AdsRevenueChannel {
  name: string;
  revenue: number;
  revenue_pct: number;
  sessions: number;
  sessions_pct: number;
  color: string;
}

export interface AdsLocation {
  name: string;
  sessions: number;
  pct: number;
}

export interface AdsDataSources {
  ga4_connected: boolean;
}

export interface AdsFunnelStage {
  name: string;
  count: number;
  pct_of_top: number;
  drop_off_pct: number;
}

export interface AdsFunnel {
  stages: AdsFunnelStage[];
}

export interface AdsTopProduct {
  name: string;
  sku: string;
  revenue: number;
  units: number;
  views: number;
  atc: number;
  atc_rate: number;
}

export interface AdsExtraKpis {
  sessions_from_ads:    AdsKpi;
  returning_rate:       AdsKpi;
  engagement_rate:      AdsKpi;
  avg_session_duration: AdsKpi;
}

export interface AdsUserBreakdown {
  new_users: number;
  returning_users: number;
  total_users: number;
  engagement_rate: number;
  avg_session_duration: number;
}

// ── Campaign Breakdown ───────────────────────────────────────

export interface AdsCampaignSummary {
  name: string;
  sessions: number;
  revenue: number;
  transactions: number;
}

export interface AdsCampaignsList {
  date_range: { start: string; end: string };
  campaigns: AdsCampaignSummary[];
  utm_tagged: boolean;
}

export interface AdsCampaignKpis {
  total_revenue: AdsKpi;
  total_orders:  AdsKpi;
  conv_rate:     AdsKpi;
}

export interface AdsCampaignAd {
  ad_content: string;
  sessions: number;
  revenue: number;
  transactions: number;
}

export interface AdsCampaignProduct {
  name: string;
  sku: string;
  revenue: number;
  units: number;
  image_url?: string;
  product_url?: string;
}

export type AdsFallbackType = "utm_content" | "landing_page" | null;

export interface AdsCampaignBreakdownData {
  campaign: string;
  date_range: { start: string; end: string };
  kpis: AdsCampaignKpis;
  top_ads: AdsCampaignAd[];
  burn_ads: AdsCampaignAd[];
  ads_total: number;
  ads_fallback_type: AdsFallbackType;
  products: AdsCampaignProduct[];
  /** Revenue split by paid channel FOR THIS CAMPAIGN ONLY — totals match campaign KPI */
  channel_revenue: AdsRevenueChannel[];
  data_sources: {
    ga4_connected: boolean;
    utm_content_tagged: boolean;
  };
}

export interface AdsOverviewData {
  date_range: { start: string; end: string };
  kpis: {
    total_revenue: AdsKpi;
    total_orders:  AdsKpi;
    conv_rate:     AdsKpi;
    aov:           AdsKpi;
  };
  extra_kpis?: AdsExtraKpis;
  trend: AdsTrendPoint[];
  sparkline_kpis: {
    conversions: AdsSparklineKpi;
    sessions:    AdsSparklineKpi;
  };
  top_channels:       AdsChannel[];
  revenue_by_channel: AdsRevenueChannel[];
  top_locations:      AdsLocation[];
  funnel?:            AdsFunnel;
  top_products?:      AdsTopProduct[];
  user_breakdown?:    AdsUserBreakdown;
  data_sources?:      AdsDataSources;
}


