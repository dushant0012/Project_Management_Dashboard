import { PanelTitle } from "../components/products/PanelTitle";
import { OrdersPageTitle } from "../components/orders/OrdersToolbar";
import {
  BarChart2,
  CheckCircle2,
  ExternalLink,
  FileText,
  Headphones,
  Mail,
  Truck,
  Search,
  Shield,
  ShoppingBag,
  Sparkles,
  Users,
} from "lucide-react";
import type { ElementType } from "react";

type ConnectionDetail = {
  label: string;
  value?: string;
  href?: string;
};

type Connection = {
  name: string;
  type: string;
  category: "API" | "AI" | "Requirement";
  status: "Configured" | "Available" | "Requirement";
  icon: ElementType;
  tone: "emerald" | "indigo" | "violet" | "amber" | "cyan" | "slate";
  description: string;
  usedIn: string[];
  details: ConnectionDetail[];
};

const connections: Connection[] = [
  // Hubstaff API card removed from the Connections dashboard (kept for reference).
  // {
  //   name: "Hubstaff API",
  //   type: "Personal Access Token / API v2",
  //   category: "API",
  //   status: "Available",
  //   icon: Users,
  //   tone: "cyan",
  //   description: "Pulls team member profiles, projects, tasks, time entries, activities, and daily reports from Hubstaff.",
  //   usedIn: ["Hubstaff Page", "Operations", "Employee tracking"],
  //   details: [
  //     { label: "API Version", value: "v2" },
  //     { label: "Default sync", value: "Saves records directly to the app.db database" },
  //   ],
  // },
  {
    name: "Google Sheets API",
    type: "Google Workspace Integration",
    category: "API",
    status: "Available",
    icon: FileText,
    tone: "emerald",
    description: "Pulls content plans, blog pipeline rows, product spreadsheet data, warehouse shipping sheets, WDO/KOS campaign sheets, the TDO SOP responsibility tracker with its AI Team tab, and the TDO SOP sheet feeding the SOP dashboard's Listings tab.",
    usedIn: ["Content sync", "Daily quota", "Products sync", "Warehouse / ShipStation", "Customer Reviews", "Email / Klaviyo WDO", "TDO SOP", "SOP Listings", "AI Team"],
    details: [
      {
        label: "TDO Responsibility Tracker (incl. AI Team tab)",
        href: "https://docs.google.com/spreadsheets/d/13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po/edit",
      },
      {
        label: "TDO SOP Sheet (Listings tab)",
        href: "https://docs.google.com/spreadsheets/d/1Yym0ZmGn-YJnrBvSJVDuo3dVU8PeDneHImTmy5KSzw4/edit?gid=121840031#gid=121840031",
      },
      {
        label: "TDO SOP Sheet (Listings Review tab)",
        href: "https://docs.google.com/spreadsheets/d/1Yym0ZmGn-YJnrBvSJVDuo3dVU8PeDneHImTmy5KSzw4/edit?gid=1293187516#gid=1293187516",
      },
      { label: "Config env", value: "SOP_SPREADSHEET_ID / SOP_SHEET_TAB / SOP_REVIEW_TAB" },
      {
        label: "Content Plan Sheet",
        href: "https://docs.google.com/spreadsheets/d/11-yw4l9GV1S1KDccs0Qo53IMhVqwenZCg3v4NtgwizI/edit",
      },
      {
        label: "Blog Pipeline Sheet",
        href: "https://docs.google.com/spreadsheets/d/1PFIK8wQ9M_xJ2vZWQJQGyE8X60eHz-37MHshpZBbBTI/edit",
      },
      {
        label: "Merchant Center Feed Sheet",
        href: "https://docs.google.com/spreadsheets/d/1lFm87QwBxvttaQkJRWzfomlGdjbAABXcZT2EV2WYhJ8/edit",
      },
      {
        label: "Product Tags Sheet",
        href: "https://docs.google.com/spreadsheets/d/1ulVvgBazFT60dIemaQL5NUGlfGo0EBJZ/edit",
      },
      {
        label: "Customer Reviews Sheet (Review by Style)",
        href: "https://docs.google.com/spreadsheets/d/1oaIdTNa-O5Mon7S9_RUnqOvkgawdgp39F9pj74Skw1g/edit",
      },
      {
        label: "Store Reviews Sheet (Review by Store)",
        href: "https://docs.google.com/spreadsheets/d/17O98gyn5xBtAHRRn3b8EAFPGO4cPa7fNI-T6zYp2t60/edit",
      },
      {
        label: "WDO / KOS Campaign Performance Sheet",
        href: "https://docs.google.com/spreadsheets/d/1y59MJxuJeY-OvobF7p1okmUO73zdfRg3iQABxGP9Bn0/edit?gid=0#gid=0",
      },
      { label: "Config env", value: "WDO_CAMPAIGN_SHEET_URL" },
    ],
  },
  {
    name: "Google Analytics 4",
    type: "Analytics Data API",
    category: "API",
    status: "Available",
    icon: BarChart2,
    tone: "indigo",
    description: "Live traffic, sessions, users, engagement, paid-channel performance, organic SEO metrics, and revenue fallback queries.",
    usedIn: ["Content metrics", "Products", "SEO", "Ads", "Chatbot analytics", "analytics_cache"],
    details: [
      { label: "Default property", value: "348087917" },
      { label: "Metric windows", value: "7 / 14 / 30 / 60 / 90 days" },
    ],
  },
  {
    name: "Shopify Admin API",
    type: "Multi-store commerce connection",
    category: "API",
    status: "Available",
    icon: ShoppingBag,
    tone: "violet",
    description: "Fetches orders, variants, product cards, product images, revenue attribution, and store-level inventory/sales signals.",
    usedIn: ["Products", "Content revenue", "SEO revenue", "Chatbot", "Settings store connections"],
    details: [
      { label: "API version", value: "2024-04" },
      { label: "Stores", value: "TDO, WDO, KOS, IM and configured store rows" },
    ],
  },
  {
    name: "Freshdesk",
    type: "Customer support API",
    category: "API",
    status: "Available",
    icon: Headphones,
    tone: "cyan",
    description: "Syncs support tickets, categories, response/resolution metrics, CSAT estimates, and customer-service AI insights.",
    usedIn: ["Customer Service", "AI CSAT", "Freshdesk scheduler", "Chatbot support tools"],
    details: [
      { label: "Domain", value: "thedressoutlet.freshdesk.com" },
      { label: "Default sync", value: "Every 3600 seconds" },
    ],
  },
  {
    name: "Klaviyo",
    type: "Email marketing API",
    category: "API",
    status: "Available",
    icon: Mail,
    tone: "amber",
    description: "Loads Klaviyo API performance plus sheet-backed WDO/KOS campaign message logs for the Email / Klaviyo dashboard.",
    usedIn: ["Email / Klaviyo", "WDO message log", "Marketing metrics", "Campaign recommendations"],
    details: [
      { label: "Main list env", value: "KLAVIYO_MAIN_LIST_ID" },
      { label: "WDO sheet env", value: "WDO_CAMPAIGN_SHEET_URL" },
      { label: "WDO sheet filter", value: "store=wdo, type=Flow/Campaign, day=7/14/30/60/90" },
      { label: "Dashboard", value: "Email / Klaviyo" },
    ],
  },
  {
    name: "OpenAI",
    type: "AI assistant and insights",
    category: "AI",
    status: "Available",
    icon: Sparkles,
    tone: "amber",
    description: "Powers chatbot reasoning, content reviews, SEO/Ads/Customer Service insights, blog topics, listing audits, and performance reports.",
    usedIn: ["AI Assistant", "Content reviews", "SEO AI", "Ads AI", "Customer Service AI", "Listing audit", "Performance reports"],
    details: [
      { label: "Default model", value: "gpt-4o-mini" },
      { label: "Used for", value: "Chat, reviews, insights" },
    ],
  },
  {
    name: "SerpAPI / Google Trends",
    type: "Trend data provider",
    category: "API",
    status: "Available",
    icon: Search,
    tone: "indigo",
    description: "Fetches live Google Trends data for fresh blog topics and ads insights.",
    usedIn: ["Blog topic ideas", "Ads AI Insights", "Chatbot trend tool"],
    details: [
      { label: "Engine", value: "google_trends" },
      { label: "Source", value: "serpapi.com" },
    ],
  },
  {
    name: "Gmail SMTP",
    type: "Outbound email sender",
    category: "API",
    status: "Available",
    icon: Mail,
    tone: "cyan",
    description: "Sends work-order assignment emails and performance reports through the configured Gmail SMTP account.",
    usedIn: ["Work Orders", "Performance reports", "Owner daily report"],
    details: [
      { label: "Host", value: "smtp.gmail.com" },
      { label: "Port", value: "587" },
    ],
  },
  {
    name: "ShipStation API",
    type: "Shipping operations API",
    category: "API",
    status: "Available",
    icon: Truck,
    tone: "cyan",
    description: "Available for direct package, postage, carrier, fulfillment latency, service-level, and return tracking data from ShipStation.",
    usedIn: ["ShipStation", "Warehouse", "Fulfillment metrics", "Carrier performance", "Returns tracking", "Work Orders"],
    details: [
      { label: "Current mode", value: "Warehouse dashboard currently uses synced shipping sheets" },
      { label: "Upgrade path", value: "Use direct API for real-time shipping operations" },
    ],
  },
  {
    name: "Redo API",
    type: "Returns protection and returns operations API",
    category: "API",
    status: "Available",
    icon: Truck,
    tone: "emerald",
    description: "Syncs Redo return records, return status, refund/exchange context, store-level return metrics, and return workflow data for merchandising and customer-service dashboards.",
    usedIn: ["Returns", "Customer Service", "Merchandising returns", "Return rate reporting", "Work Orders"],
    details: [
      { label: "Base URL", value: "REDO_BASE_URL / https://api.getredo.com/v2.2" },
      { label: "Auth env", value: "REDO_API" },
      { label: "Store env", value: "REDO_STORE_ID" },
    ],
  },
  {
    name: "Google Ads API",
    type: "Required ad platform connection",
    category: "Requirement",
    status: "Requirement",
    icon: BarChart2,
    tone: "indigo",
    description: "Needed to replace missing Ads dashboard spend metrics with real Google campaign cost, clicks, impressions, CTR, CPC, CPA, and ROAS.",
    usedIn: ["Ads Overview", "Campaign Breakdown", "Ads Audit", "Ads AI Insights", "Budget pacing"],
    details: [
      { label: "Current gap", value: "Spend / ROAS unavailable without platform API" },
      { label: "Priority", value: "High for Ads dashboard" },
    ],
  },
  {
    name: "Google Merchant API",
    type: "Required product diagnostics connection",
    category: "Requirement",
    status: "Requirement",
    icon: ShoppingBag,
    tone: "emerald",
    description: "Needed to pull Merchant Center product feed errors, disapprovals, item diagnostics, shopping eligibility, and product issue details.",
    usedIn: ["Products", "Listing", "Ads Audit", "Shopping feed health", "AI Recommendations"],
    details: [
      { label: "Current gap", value: "Product feed errors are not available without Merchant API access" },
      { label: "Priority", value: "High for product error monitoring" },
      { label: "Merchant Center Feed Sheet", href: "https://docs.google.com/spreadsheets/d/1lFm87QwBxvttaQkJRWzfomlGdjbAABXcZT2EV2WYhJ8/edit" },
    ],
  },
  {
    name: "Meta Ads API",
    type: "Social ads platform connection",
    category: "API",
    status: "Available",
    icon: BarChart2,
    tone: "violet",
    description: "Available for Facebook and Instagram campaign spend, adset performance, creative-level reporting, CPC, CTR, CPA, CPM, and Meta ROAS.",
    usedIn: ["Ads Overview", "Campaign Breakdown", "Creative audit", "Ads AI Insights", "Work Orders"],
    details: [
      { label: "Current status", value: "Meta spend and creative metrics connection is available" },
      { label: "Used for", value: "Meta campaign spend, creative metrics, ROAS, and ads insights" },
    ],
  },
  {
    name: "TikTok Ads API",
    type: "Required TikTok ads connection",
    category: "Requirement",
    status: "Requirement",
    icon: BarChart2,
    tone: "cyan",
    description: "Needed for TikTok campaign spend, video creative performance, clicks, impressions, CPM, CPC, CTR, and TikTok ROAS.",
    usedIn: ["Ads Overview", "Creative performance", "Trend-led campaigns", "Ads AI Insights"],
    details: [
      { label: "Current gap", value: "No TikTok platform metrics in project yet" },
      { label: "Priority", value: "Medium unless TikTok spend is active" },
    ],
  },
  {
    name: "reviews.io",
    type: "Required review platform connection",
    category: "Requirement",
    status: "Requirement",
    icon: Search,
    tone: "amber",
    description: "Needed to sync product ratings, review counts, customer sentiment, review health, and trust signals for product, SEO, and customer-experience workflows.",
    usedIn: ["Products", "SEO", "Content quality", "Customer sentiment", "AI Recommendations"],
    details: [
      { label: "Current gap", value: "No reviews.io integration found in repo" },
      { label: "Priority", value: "Useful for product trust and SEO" },
    ],
  },
  {
    name: "Pinterest Ads API",
    type: "Required Pinterest ads connection",
    category: "Requirement",
    status: "Requirement",
    icon: BarChart2,
    tone: "violet",
    description: "Needed for Pinterest campaign spend, promoted pin performance, clicks, saves, impressions, CTR, CPC, CPA, and ROAS.",
    usedIn: ["Ads Overview", "Campaign Breakdown", "Creative performance", "Pinterest product discovery", "Ads AI Insights"],
    details: [
      { label: "Current gap", value: "No Pinterest ad platform metrics in project yet" },
      { label: "Priority", value: "Medium if Pinterest campaigns are active" },
    ],
  },
  {
    name: "YouTube API",
    type: "Required video performance connection",
    category: "Requirement",
    status: "Requirement",
    icon: BarChart2,
    tone: "indigo",
    description: "Needed for video content performance, watch time, engagement, views, retention, channel metrics, and YouTube ad performance.",
    usedIn: ["Video content reporting", "Ads Overview", "Creative performance", "Engagement analysis", "AI Recommendations"],
    details: [
      { label: "Current gap", value: "No YouTube video or ad performance metrics in project yet" },
      { label: "Priority", value: "Medium for video/content marketing" },
    ],
  },
  {
    name: "Snapchat Ads API",
    type: "Required Snapchat ads connection",
    category: "Requirement",
    status: "Requirement",
    icon: BarChart2,
    tone: "cyan",
    description: "Needed for Snapchat campaign spend, impressions, swipes, swipe-up rate, creative performance, audience breakdowns, CPA, and ROAS.",
    usedIn: ["Ads Overview", "Campaign Breakdown", "Creative performance", "Audience analysis", "Ads AI Insights"],
    details: [
      { label: "Current gap", value: "No Snapchat ad platform metrics in project yet" },
      { label: "Priority", value: "Medium if Snapchat campaigns are active" },
    ],
  },
];

function toneClasses(tone: Connection["tone"]) {
  if (tone === "emerald") return "bg-emerald-500/10 text-emerald-300 border-emerald-500/20";
  if (tone === "violet") return "bg-violet-500/10 text-violet-300 border-violet-500/20";
  if (tone === "amber") return "bg-amber-500/10 text-amber-300 border-amber-500/20";
  if (tone === "cyan") return "bg-cyan-500/10 text-cyan-300 border-cyan-500/20";
  if (tone === "slate") return "bg-slate-500/10 text-slate-300 border-slate-500/20";
  return "bg-indigo-500/10 text-indigo-300 border-indigo-500/20";
}

function statusClasses(status: Connection["status"]) {
  if (status === "Requirement") return "bg-amber-500/10 text-amber-300 border-amber-500/20";
  if (status === "Available") return "bg-indigo-500/10 text-indigo-300 border-indigo-500/20";
  return "bg-emerald-500/10 text-emerald-300 border-emerald-500/20";
}

const categories = ["API", "AI", "Requirement"] as const;

export default function ConnectionsPage() {
  const configuredCount = connections.filter((c) => c.status !== "Requirement").length;

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-5">
        <OrdersPageTitle><div>
          <PanelTitle className="text-xl font-bold">Connections</PanelTitle>
          <p className="text-xs text-dark-text3 mt-1">
            Project database, API, credential, and cache connections used across TDO OS.
          </p>
        </div></OrdersPageTitle>
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300">
          <CheckCircle2 size={14} />
          {configuredCount} active
        </div>
      </div>

      <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3 mb-5">
        <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
        <div>
          <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Inventory</h4>
          <p className="text-xs text-dark-text3 mt-1">
          API keys, tokens, passwords, and environment config names are not displayed.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-5">
        {categories.map((category) => {
          const count = connections.filter((c) => c.category === category).length;
          return (
            <div key={category} className="rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2">
              <div className="text-xs text-dark-text3 uppercase tracking-wider">{category}</div>
              <div className="mt-1 text-xl font-bold text-dark-text tabular-nums">{count}</div>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {connections.map((connection) => {
          const Icon = connection.icon;

          return (
            <div key={connection.name} className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-start justify-between gap-3 mb-4">
                <div className="flex items-center gap-2 min-w-0">
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center border ${toneClasses(connection.tone)}`}>
                    <Icon size={16} />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-bold text-dark-text truncate">{connection.name}</h4>
                    <p className="text-[11px] text-dark-text3">{connection.type}</p>
                  </div>
                </div>
                <div className={`flex items-center gap-1 border text-[11px] px-2.5 py-1 rounded-full font-bold shrink-0 ${statusClasses(connection.status)}`}>
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  {connection.status}
                </div>
              </div>

              <p className="text-xs text-dark-text3 mb-4 leading-relaxed">{connection.description}</p>

              <div className="mb-4">
                <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {connection.usedIn.map((item) => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">
                      {item}
                    </span>
                  ))}
                </div>
              </div>

              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
                {connection.details.map((detail) => (
                  <div key={detail.label} className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3 font-sans">{detail.label}:</span>
                    {detail.href ? (
                      <a
                        href={detail.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 underline transition-colors"
                      >
                        Open <ExternalLink size={10} />
                      </a>
                    ) : (
                      <span className="text-dark-text2 font-semibold text-right">{detail.value}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}


