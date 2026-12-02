import {
  AdjustableColumnsProvider, AdjustableCol, FilterToolbar, RefreshButton, type FilterToolbarProps,
  PinnedColumnsDropdown, PinnedTableRow, type ColumnOverrides, ProductTablePagination
} from "../../custom-pages/Filters";
import { OrdersToolbar } from "../../orders/OrdersToolbar";

import { CustomDropdown } from "../../ui/CustomDropdown";

import { useUserPreferenceState } from "../../../hooks/useUserPreferenceState";
import ColorableTable from "../../table/ColorableTable";
import { PanelColumnControls as PC } from "../../../components/panelColumns/PanelColumnControls";
import { SkBlock } from "../../ui/SkeletonPrimitives";
import BodySkeleton from "../../loading/BodySkeleton";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import { Fragment, useMemo, useState, useEffect } from "react";
import { MonitorPlay, Search, ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, RefreshCw, Layers, Users, Download, Eye, Trash2, X, Upload } from "lucide-react";
import { useGetMetaGalleryQuery, useGetMetaOrganicQuery, useGetMetaLeadgenQuery, useLazyGetMetaAdPreviewQuery } from "../../../store/metaAdsApi";
import { PreviewLightbox } from "../../ui/PreviewLightbox";

// --- Constants & Configurations ----------------------------------------------

const AGE_GROUPS = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
type AgeGroup = typeof AGE_GROUPS[number];

const AGE_COLORS: Record<AgeGroup, string> = {
  "18-24": "#8b5cf6",
  "25-34": "#6366f1",
  "35-44": "#06b6d4",
  "45-54": "#f59e0b",
  "55-64": "#f97316",
  "65+":   "#ef4444",
};

const DELIVERY_CFG: Record<
  string,
  { dot: string; text: string; label: string }
> = {
  ACTIVE:     { dot: "bg-emerald-400", text: "text-emerald-400", label: "Active" },
  IN_PROCESS: { dot: "bg-blue-400",    text: "text-blue-400",    label: "Learning" },
  PAUSED:     { dot: "bg-amber-400",   text: "text-amber-400",   label: "Paused" },
  ARCHIVED:   { dot: "bg-gray-500",    text: "text-gray-400",    label: "In Draft" },
  UNKNOWN:    { dot: "bg-gray-600",    text: "text-dark-text3",  label: "-" },
};

// --- Sub-components ---------------------------------------------------------

function DeliveryBadge({ status }: { status: string }) {
  const cfg = DELIVERY_CFG[status ? status.toUpperCase() : status] ?? DELIVERY_CFG.UNKNOWN;
  return (
    <div className="flex items-center gap-1.5 justify-center">
      {/* rounded-[999px], not rounded-full: index.css left-aligns "avatar + text" cells by matching rounded-full. */}
      <span className={`w-1.5 h-1.5 rounded-[999px] shrink-0 ${cfg.dot}`} />
      <span className={`text-[10px] font-semibold ${cfg.text}`}>{cfg.label}</span>
    </div>
  );
}

function AgeBar({ ageSpends, totalSpend }: { ageSpends: Record<string, number>; totalSpend: number }) {
  if (totalSpend === 0) return <div className="h-1.5 bg-dark-bg3 rounded-full" />;
  return (
    <div className="flex h-1.5 w-full rounded-full overflow-hidden">
      {AGE_GROUPS.map((ag) => {
        const pct = ((ageSpends[ag] ?? 0) / totalSpend) * 100;
        if (pct < 0.5) return null;
        return (
          <div
            key={ag}
            style={{ width: `${pct}%`, backgroundColor: AGE_COLORS[ag] }}
            title={`${ag}: ${pct.toFixed(1)}%`}
          />
        );
      })}
    </div>
  );
}

function GenderBar({ female, male, other }: { female: number; male: number; other: number }) {
  const total = female + male + other;
  if (total === 0) return null;
  return (
    <div className="flex h-1.5 w-full rounded-full overflow-hidden mt-1">
      {female > 0 && (
        <div style={{ width: `${(female / total) * 100}%`, backgroundColor: "#ec4899" }} title={`Female: ${((female/total)*100).toFixed(0)}%`} />
      )}
      {male > 0 && (
        <div style={{ width: `${(male / total) * 100}%`, backgroundColor: "#3b82f6" }} title={`Male: ${((male/total)*100).toFixed(0)}%`} />
      )}
      {other > 0 && (
        <div style={{ width: `${(other / total) * 100}%`, backgroundColor: "rgb(var(--chart-axis))" }} title={`Other: ${((other/total)*100).toFixed(0)}%`} />
      )}
    </div>
  );
}

function fmtMoney(v: number) {
  return `$${Number(v || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function fmtNum(v: number) {
  return Number(v || 0).toLocaleString("en-US");
}

function cleanPlacement(value: string) {
  return String(value || "unknown").replace(/_/g, " ").replace(/\s*-\s*/g, " / ");
}

// --- Main Gallery Tab Component ----------------------------------------------

function isDirectVideoUrl(value: string) {
  const url = String(value || "").toLowerCase();
  return url.includes(".mp4") || url.includes("video") || url.includes("fbcdn.net");
}

function buildEmbeddedMediaUrl(value: string) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (url.includes("facebook.com")) {
    return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=false&autoplay=true`;
  }
  if (url.includes("instagram.com")) {
    const cleanUrl = url.split("?")[0].replace(/\/$/, "");
    return `${cleanUrl}/embed`;
  }
  return "";
}

function proxiedMetaImageUrl(value: string) {
  const url = String(value || "").trim();
  if (!url || url.startsWith("/") || url.startsWith("data:") || url.startsWith("blob:")) return url;
  try {
    const host = new URL(url).hostname.toLowerCase();
    const isMetaImage = host === "facebook.com" || host.endsWith(".facebook.com") || host === "fbcdn.net" || host.endsWith(".fbcdn.net");
    return isMetaImage ? `/api/ads/meta/image-proxy?url=${encodeURIComponent(url)}` : url;
  } catch {
    return url;
  }
}

function mediaTileLabel(ad: any) {
  const format = String(ad.creative_format || "").toLowerCase();
  if (format === "carousel") return "CAR";
  if (format === "video" || Number(ad.video_views || 0) > 0) return "VID";
  if (format === "image") return "IMG";
  return "AD";
}

function buildMetaPreviewSrcDoc(html: string) {
  const previewCss = `
    <style>
      html, body {
        width: 100% !important;
        max-width: 100% !important;
        margin: 0 !important;
        overflow-x: hidden !important;
      }
      body {
        box-sizing: border-box !important;
      }
      *, *::before, *::after {
        box-sizing: border-box !important;
      }
      body > * {
        max-width: 100% !important;
      }
      ::-webkit-scrollbar:horizontal {
        display: none !important;
        height: 0 !important;
      }
    </style>
  `;
  const source = String(html || "");
  if (source.toLowerCase().includes("</head>")) {
    return source.replace(/<\/head>/i, `${previewCss}</head>`);
  }
  return `${previewCss}${source}`;
}

function isLikelyBlankPreviewImage(img: HTMLImageElement) {
  if (img.naturalWidth < 16 || img.naturalHeight < 16) return true;
  try {
    const canvas = document.createElement("canvas");
    const size = 24;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    let pixels = 0;
    let sum = 0;
    let sumSq = 0;
    let bright = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 20) continue;
      const value = (data[i] + data[i + 1] + data[i + 2]) / 3;
      pixels += 1;
      sum += value;
      sumSq += value * value;
      if (value > 218) bright += 1;
    }
    if (!pixels) return true;
    const avg = sum / pixels;
    const variance = sumSq / pixels - avg * avg;
    return avg > 215 && variance < 650 && bright / pixels > 0.78;
  } catch {
    return false;
  }
}

/* What the Social Media page allows this person; Ads passes nothing and keeps everything. */
export type SocialMediaAccess = { instagram: boolean; gallery: boolean; leads: boolean };
const FULL_SOCIAL_ACCESS: SocialMediaAccess = { instagram: true, gallery: true, leads: true };

export default function MetaGalleryTab({ start, end, embeddedPaidOnly = false, socialOnly = false, socialAccess = FULL_SOCIAL_ACCESS, toolbarDates }: {
  start?: string; end?: string; embeddedPaidOnly?: boolean; socialOnly?: boolean; socialAccess?: SocialMediaAccess;
  toolbarDates?: Pick<FilterToolbarProps, "period" | "presets" | "dateRange">;
}) {
  const [feedTypeState, setFeedTypeState] = useState<"paid" | "instagram" | "facebook">(socialOnly ? "facebook" : "paid");
  const feedType = embeddedPaidOnly ? "paid"
    : socialOnly && (feedTypeState === "paid" || (feedTypeState === "instagram" && !socialAccess.instagram)) ? "facebook"
    : feedTypeState;
  const canGallery = !socialOnly || socialAccess.gallery;
  const canLeads = !socialOnly || socialAccess.leads;

  // Hook 1: Paid Ads
  const {
    data: paidData,
    isLoading: isLoadingPaid,
    isFetching: isFetchingPaid,
    fulfilledTimeStamp: paidFetchedAt,
    isError: isErrorPaid,
    error: errorPaid,
    refetch: refetchPaid
  } = useGetMetaGalleryQuery({ start, end }, { skip: feedType !== "paid" });

  // Hook 2: Organic (Facebook Page or Instagram Profile)
  const {
    data: organicData,
    isLoading: isLoadingOrganic,
    isFetching: isFetchingOrganic,
    fulfilledTimeStamp: organicFetchedAt,
    isError: isErrorOrganic,
    error: errorOrganic,
    refetch: refetchOrganic
  } = useGetMetaOrganicQuery({ platform: feedType, start, end }, { skip: feedType === "paid" });

  // Hook 3: Lead Gen Forms & Leads
  const {
    data: leadgenData,
    isLoading: isLoadingLeadgen,
    isError: isErrorLeadgen,
    error: errorLeadgen,
    refetch: refetchLeadgen
  } = useGetMetaLeadgenQuery();
  const [fetchMetaAdPreview] = useLazyGetMetaAdPreviewQuery();

  const isLoading = feedType === "paid" ? isLoadingPaid : isLoadingOrganic;

  const isError = feedType === "paid" ? isErrorPaid : isErrorOrganic;

  const error = feedType === "paid" ? errorPaid : errorOrganic;

  const refetch = feedType === "paid" ? refetchPaid : refetchOrganic;
  const isFetching = feedType === "paid" ? isFetchingPaid : isFetchingOrganic;
  const toolbarProps: FilterToolbarProps = {
    ...toolbarDates,
    updatedAt: feedType === "paid" ? paidFetchedAt : organicFetchedAt,
    refresh: { onRefresh: refetch, disabled: isLoading, refreshing: isFetching && !isLoading },
  };

  const [search, setSearch] = useState("");
  const nativeColumns = (socialOnly
    ? [["preview", "Preview"], ["name", "Post"], ["platform", "Platform"], ["date", "Date"], ["status", "Status"], ["likes", "Likes"], ["comments", "Comments"], ["shares", "Shares"], ["views", "Views"], ["leads", "Leads"]]
    : [["preview", "Preview"], ["name", "Ad Name"], ["status", "Status"], ["placement", "Placement / Position"], ["spend", "Spend"], ["impressions", "Impressions"], ["clicks", "Clicks"], ["purchases", "Purchases"], ["roas", "ROAS"], ["likes", "Likes"], ["shares", "Shares"], ["views", "Views"]]
  ).map(([key, label]) => ({ key, label }));
  const [hiddenColumns, setHiddenColumns] = useUserPreferenceState<string[]>("socialMedia.hiddenColumns", []);
  const [columnOrder, setColumnOrder] = useUserPreferenceState<string[]>("socialMedia.columnOrder", []);
  const [pinsByFeed, setPinsByFeed] = useUserPreferenceState<Record<string, string[]>>("socialMedia.pinnedColumns", {});
  const [columnAppearance, setColumnAppearance] = useUserPreferenceState<ColumnOverrides>("socialMedia.columnAppearance", {});
  const pins = socialOnly ? pinsByFeed[feedType] || [] : [];
  const nativeKeys = nativeColumns.map(column => column.key);
  const visibleKeys = nativeKeys.filter(key => !socialOnly || !hiddenColumns.includes(key));
  const effectiveOrder = [...new Set([...(socialOnly ? columnOrder : []), ...nativeKeys])].filter(key => visibleKeys.includes(key));
  const tableOrder = [...pins.filter(key => visibleKeys.includes(key)).slice(0, 2), ...effectiveOrder.filter(key => !pins.includes(key))];

  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "paused">("all");
  
  // Sorting states
  type SortKey = "likes" | "comments" | "shares" | "views" | "name" | "date" | "spend" | "impressions" | "clicks" | "purchases" | "roas";
  const [sortBy, setSortBy] = useState<SortKey>("likes");
  const [sortDesc, setSortDesc] = useState(true);
  const [galleryPage, setGalleryPage] = useState(1);

  // Row expansion state
  const [expandedForm, setExpandedForm] = useState<string | null>(null);
  const [expandedAd, setExpandedAd] = useState<string | null>(null);
  const [adSubTab, setAdSubTab] = useState<"none" | "placements" | "demographics" | "leads" | "local">("placements");
  const [insightAd, setInsightAd] = useState<any | null>(null);
  const [insightTab, setInsightTab] = useState<"demographics" | "leads">("demographics");

  const [localAttachments, setLocalAttachments] = useState<any[]>([]);
  const [publishHistory, setPublishHistory] = useState<any[]>([]);
  const [isMediaLoading, setIsMediaLoading] = useState(false);
  const [uploadCaption, setUploadCaption] = useState("");

  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [publishingStatus, setPublishingStatus] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMedia, setComposerMedia] = useState<{ file_path: string; media_type: string; caption: string; file_name?: string } | null>(null);
  const [composerPlatforms, setComposerPlatforms] = useState<{ facebook: boolean; instagram: boolean }>({ facebook: true, instagram: false });
  const [composerCaptions, setComposerCaptions] = useState<{ facebook: string; instagram: string }>({ facebook: "", instagram: "" });
  const [attachmentPreview, setAttachmentPreview] = useState<{ url: string; filename: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [editingAttachment, setEditingAttachment] = useState<{ id: number; caption: string } | null>(null);
  const [showPlatformLeads, setShowPlatformLeads] = useState(false);
  const [failedPreviewImages, setFailedPreviewImages] = useState<Record<string, boolean>>({});

  const [showLocalMediaGallery, setShowLocalMediaGallery] = useState(false);
  const [localMediaItems, setLocalMediaItems] = useState<any[]>([]);
  const [isGalleryLoading, setIsGalleryLoading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const getMediaUrl = (filePath: string) => {
    if (!filePath) return "";
    if (filePath.startsWith("http://") || filePath.startsWith("https://")) return filePath;
    let resolvedPath = filePath;
    if (filePath.startsWith("/uploads/") || filePath.startsWith("/api/uploads/")) {
      const filename = filePath.split("/").pop() || "";
      resolvedPath = `/api/ads/meta/media-file/${encodeURIComponent(filename)}`;
    }
    const apiBase = (import.meta as any).env.VITE_API_URL;
    if (apiBase) {
      const cleanBase = apiBase.replace(/\/$/, "");
      const cleanPath = resolvedPath.replace(/^\//, "");
      if (cleanBase.endsWith("/api") && cleanPath.startsWith("api/")) {
        return `${cleanBase}/${cleanPath.slice(4)}`;
      }
      return `${cleanBase}/${cleanPath}`;
    }
    return resolvedPath;
  };

  const fetchLocalMediaGallery = async () => {
    setIsGalleryLoading(true);
    try {
      const token = localStorage.getItem("tdo_token");
      const res = await fetch("/api/ads/meta/local-media", {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (res.ok) {
        const data = await res.json();
        setLocalMediaItems(data.media || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsGalleryLoading(false);
    }
  };

  const handleUploadToLibrary = async (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("description", "");
    
    setIsGalleryLoading(true);
    try {
      const token = localStorage.getItem("tdo_token");
      const res = await fetch("/api/ads/meta/media-library", {
        method: "POST",
        body: formData,
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        await fetchLocalMediaGallery();
      } else {
        alert(body.detail || "Library upload failed.");
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsGalleryLoading(false);
    }
  };

  useEffect(() => {
    if (showLocalMediaGallery) {
      fetchLocalMediaGallery();
    }
  }, [showLocalMediaGallery]);

  const fetchAdAttachments = async (adId: string) => {
    setIsMediaLoading(true);
    try {
      const token = localStorage.getItem("tdo_token");
      const res = await fetch(`/api/ads/meta/${adId}/attachments`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (res.ok) {
        const data = await res.json();
        setLocalAttachments(data.attachments || []);
        setPublishHistory(data.history || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsMediaLoading(false);
    }
  };

  useEffect(() => {
    if (expandedAd) {
      fetchAdAttachments(expandedAd);
    } else {
      setLocalAttachments([]);
      setPublishHistory([]);
    }
  }, [expandedAd]);

  const [lightboxMedia, setLightboxMedia] = useState<{
    url: string;
    type: "image" | "video" | "reel" | "embed" | "html";
    title: string;
    fallbackUrl?: string;
    externalUrl?: string;
  } | null>(null);
  const [previewLoadingAdId, setPreviewLoadingAdId] = useState<string | null>(null);

  const openMetaAdPreview = async (ad: any, fallbackUrl: string) => {
    setPreviewLoadingAdId(ad.id);
    try {
      const result = await fetchMetaAdPreview({ adId: ad.id }).unwrap();
      if (result?.html) {
        setLightboxMedia({
          url: result.html,
          type: "html",
          title: ad.name,
          fallbackUrl,
        });
        return;
      }
    } catch (e) {
      console.error(e);
    } finally {
      setPreviewLoadingAdId(null);
    }

    if (fallbackUrl) {
      setLightboxMedia({
        url: fallbackUrl,
        type: "image",
        title: ad.name,
        fallbackUrl,
        externalUrl: ad.preview_url || undefined,
      });
    }
  };

  const [hoveredMedia, setHoveredMedia] = useState<{
    url: string;
    type: "image" | "video" | "reel";
    x: number;
    y: number;
  } | null>(null);

  const renderFormatBadge = (ad: any) => {
    let type = "Post";
    let colorClass = "bg-gray-500/10 border-gray-500/20 text-gray-300";
    const backendFormat = String(ad.creative_format || "").toLowerCase();

    const formatConfig: Record<string, { label: string; className: string }> = {
      reel: { label: "Reel", className: "bg-pink-500/10 border-pink-500/20 text-pink-300" },
      video: { label: "Video", className: "bg-blue-500/10 border-blue-500/20 text-blue-300" },
      carousel: { label: "Carousel", className: "bg-amber-500/10 border-amber-500/20 text-amber-300" },
      image: { label: "Image", className: "bg-emerald-500/10 border-emerald-500/20 text-emerald-300" },
      story: { label: "Story", className: "bg-purple-500/10 border-purple-500/20 text-purple-300" },
    };

    if (formatConfig[backendFormat]) {
      type = formatConfig[backendFormat].label;
      colorClass = formatConfig[backendFormat].className;
      return (
        <span className={`text-[8.5px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border ${colorClass}`}>
          {type}
        </span>
      );
    }

    const campaignLower = (ad.campaign_name || "").toLowerCase();
    const adsetLower = (ad.adset_name || "").toLowerCase();
    const urlLower = (ad.preview_url || "").toLowerCase();

    if (urlLower.includes("/reel/")) {
      type = "Reel";
      colorClass = "bg-pink-500/10 border-pink-500/20 text-pink-300";
    } else if (campaignLower.includes("video") || ad.video_views > 0) {
      type = "Video";
      colorClass = "bg-blue-500/10 border-blue-500/20 text-blue-300";
    } else if (campaignLower.includes("carousel_album")) {
      type = "Carousel";
      colorClass = "bg-amber-500/10 border-amber-500/20 text-amber-300";
    } else if (campaignLower.includes("image")) {
      type = "Image";
      colorClass = "bg-emerald-500/10 border-emerald-500/20 text-emerald-300";
    } else if (adsetLower.includes("story") || campaignLower.includes("story")) {
      type = "Story";
      colorClass = "bg-purple-500/10 border-purple-500/20 text-purple-300";
    } else if (feedType === "paid") {
      type = "Ad Creative";
      colorClass = "bg-indigo-500/10 border-indigo-500/20 text-indigo-300";
    }

    return (
      <span className={`text-[8.5px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border ${colorClass}`}>
        {type}
      </span>
    );
  };

  // Leadgen section forms rendering is disabled per user request to display leads directly inside ad/post rows.
  const allLeadgenLeads = useMemo(
    () => leadgenData?.forms?.flatMap((form: any) => form.leads || []) ?? [],
    [leadgenData]
  );

  const isInstagramLead = (lead: any) => lead?.platform === "ig" || lead?.platform === "instagram";

  const platformOrganicLeads = useMemo(() => {
    if (feedType === "paid") return [];
    return allLeadgenLeads.filter((lead: any) => {
      if (!lead || !lead.is_organic) return false;
      const isIg = isInstagramLead(lead) || (!lead.platform && feedType === "instagram");
      return feedType === "instagram" ? isIg : !isIg;
    });
  }, [feedType, allLeadgenLeads]);

  const ads = useMemo(() => {
    if (feedType === "paid") {
      return paidData?.ads ?? [];
    }
    return organicData?.posts ?? [];
  }, [feedType, paidData, organicData]);

  const filteredAndSortedAds = useMemo(() => {
    let list = [...ads];

    // 1. Search Filter
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (ad) =>
          ad.name.toLowerCase().includes(q) ||
          ad.campaign_name.toLowerCase().includes(q) ||
          ad.adset_name.toLowerCase().includes(q)
      );
    }

    // 2. Status Filter
    if (statusFilter === "active") {
      list = list.filter((ad) => ad.effective_status === "ACTIVE" || ad.effective_status === "IN_PROCESS");
    } else if (statusFilter === "paused") {
      list = list.filter((ad) => ad.effective_status === "PAUSED");
    }

    // 3. Sort
    list.sort((a, b) => {
      let valA: any;
      let valB: any;

      if (sortBy === "name") {
        valA = a.name.toLowerCase();
        valB = b.name.toLowerCase();
        return sortDesc ? valB.localeCompare(valA) : valA.localeCompare(valB);
      } else if (sortBy === "date") {
        valA = Date.parse(a.created_time || "") || 0;
        valB = Date.parse(b.created_time || "") || 0;
      } else if (sortBy === "likes") {
        valA = a.post_engagement?.likes ?? 0;
        valB = b.post_engagement?.likes ?? 0;
      } else if (sortBy === "comments") {
        valA = a.post_engagement?.comments_count ?? 0;
        valB = b.post_engagement?.comments_count ?? 0;
      } else if (sortBy === "shares") {
        valA = a.post_engagement?.shares ?? 0;
        valB = b.post_engagement?.shares ?? 0;
      } else if (sortBy === "views") {
        valA = a.video_views ?? 0;
        valB = b.video_views ?? 0;
      } else if (["spend", "impressions", "clicks", "purchases", "roas"].includes(sortBy)) {
        const placementValue = (ad: any) => {
          const placements = Array.isArray(ad.placements) ? ad.placements : [];
          if (placements.length === 0) return 0;
          if (sortBy === "spend") return placements.reduce((sum: number, p: any) => sum + Number(p.spend || 0), 0);
          if (sortBy === "impressions") return placements.reduce((sum: number, p: any) => sum + Number(p.impressions || 0), 0);
          if (sortBy === "clicks") return placements.reduce((sum: number, p: any) => sum + Number(p.clicks || 0), 0);
          if (sortBy === "purchases") return placements.reduce((sum: number, p: any) => sum + Number(p.purchases || 0), 0);
          const spend = placements.reduce((sum: number, p: any) => sum + Number(p.spend || 0), 0);
          const purchaseValue = placements.reduce((sum: number, p: any) => sum + Number(p.purchase_value || 0), 0);
          return spend > 0 ? purchaseValue / spend : 0;
        };
        valA = placementValue(a);
        valB = placementValue(b);
      }

      const numA = Number(valA || 0);
      const numB = Number(valB || 0);
      return sortDesc ? numB - numA : numA - numB;
    });

    return list;
  }, [ads, search, statusFilter, sortBy, sortDesc]);

  const handleSort = (field: typeof sortBy) => {
    if (sortBy === field) {
      setSortDesc(!sortDesc);
    } else {
      setSortBy(field);
      setSortDesc(true);
    }
  };

  const galleryRows = useMemo(() => {
    const rows = filteredAndSortedAds.flatMap((ad: any) => {
      const placements = feedType === "paid" && !ad.isVirtualLeadsRow && Array.isArray(ad.placements) && ad.placements.length > 0 ? ad.placements : [null];
      return placements.map((placement: any, placementIndex: number) => ({
        ad,
        placement,
        placementIndex,
        placementCount: placements.length,
      }));
    });

    if (!["spend", "impressions", "clicks", "purchases", "roas"].includes(sortBy)) {
      return rows;
    }

    const getRowValue = (row: any) => {
      const p = row.placement;
      if (!p) return 0;
      if (sortBy === "spend") return Number(p.spend || 0);
      if (sortBy === "impressions") return Number(p.impressions || 0);
      if (sortBy === "clicks") return Number(p.clicks || 0);
      if (sortBy === "purchases") return Number(p.purchases || 0);
      return Number(p.spend || 0) > 0 ? Number(p.purchase_value || 0) / Number(p.spend || 1) : 0;
    };

    return [...rows].sort((a, b) => {
      const diff = getRowValue(b) - getRowValue(a);
      return sortDesc ? diff : -diff;
    });
  }, [feedType, filteredAndSortedAds, sortBy, sortDesc]);

  const galleryPageSize = 50;
  const galleryPageCount = Math.max(1, Math.ceil(galleryRows.length / galleryPageSize));
  const paginatedGalleryRows = useMemo(() => {
    const startIndex = (galleryPage - 1) * galleryPageSize;
    return galleryRows.slice(startIndex, startIndex + galleryPageSize);
  }, [galleryPage, galleryRows]);

  useEffect(() => {
    setGalleryPage(1);
  }, [feedType, search, statusFilter, sortBy, sortDesc]);

  useEffect(() => {
    if (galleryPage > galleryPageCount) {
      setGalleryPage(galleryPageCount);
    }
  }, [galleryPage, galleryPageCount]);

  const renderHeader = (label: string, field: typeof sortBy, _align?: "left" | "right" | "center") => {
    const active = sortBy === field;
    const Icon = !active ? ArrowUpDown : sortDesc ? ArrowDown : ArrowUp;
    return (
      <th
        onClick={() => handleSort(field)}
        className="cursor-pointer select-none px-3 py-2.5 text-center"
      >
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span>{label}</span>
          <Icon size={10} aria-hidden="true" className={active ? "" : "opacity-50"} />
        </span>
      </th>
    );
  };

  const getAdLeads = (ad: any) => {
    if (ad.isVirtualLeadsRow) return ad.leads || [];
    if (feedType !== "paid") return [];
    return allLeadgenLeads.filter((l: any) => {
      if (!l) return false;
      if (l.is_organic) return false;
      const matchesId = l.ad_id && ad.id && String(l.ad_id) === String(ad.id);
      const matchesName = l.ad_name && ad.name && String(l.ad_name).toLowerCase() === String(ad.name).toLowerCase();
      return matchesId || matchesName;
    });
  };

  const renderPlacementStack = (ad: any, field: "placement" | "spend" | "impressions" | "clicks" | "purchases" | "roas" | "likes" | "shares" | "views") => {
    const placements = Array.isArray(ad.placements) ? ad.placements : [];
    if (feedType !== "paid" || ad.isVirtualLeadsRow || placements.length === 0) {
      return <span className="text-dark-text3">-</span>;
    }

    return (
      <div className="space-y-1">
        {placements.map((p: any, idx: number) => {
          const roas = Number(p.spend || 0) > 0 ? Number(p.purchase_value || 0) / Number(p.spend || 1) : 0;
          const value =
            field === "placement" ? `${cleanPlacement(p.channel)} / ${cleanPlacement(p.position)}` :
            field === "spend" ? fmtMoney(p.spend) :
            field === "impressions" ? fmtNum(p.impressions) :
            field === "clicks" ? fmtNum(p.clicks) :
            field === "purchases" ? fmtNum(p.purchases) :
            field === "likes" ? fmtNum(ad.post_engagement?.likes ?? 0) :
            field === "shares" ? fmtNum(ad.post_engagement?.shares ?? 0) :
            field === "views" ? fmtNum(ad.video_views) :
            roas > 0 ? `${roas.toFixed(2)}x` : "-";

          return (
            <div key={idx} className={field === "placement" ? "max-w-[220px] truncate capitalize text-dark-text" : "tabular-nums"}>
              {value}
            </div>
          );
        })}
      </div>
    );
  };

  const renderDemographicsPanel = (ad: any) => {
    if (!ad?.demographics) {
      return <div className="text-xs text-dark-text3 italic py-4">No demographics splits available.</div>;
    }

    const ageSpends: Record<string, number> = {};
    for (const ag of AGE_GROUPS) ageSpends[ag] = ad.demographics.age_groups?.[ag]?.spend ?? 0;
    const totalSpend = Object.values(ageSpends).reduce((sum, value) => sum + value, 0);
    const female = ad.demographics.female?.spend ?? 0;
    const male = ad.demographics.male?.spend ?? 0;
    const other = ad.demographics.other?.spend ?? 0;

    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        <div className="rounded-xl border border-dark-border/40 bg-dark-bg3/20 p-4">
          <div className="mb-3 text-[10px] font-bold uppercase tracking-widest text-indigo-400">Age Split</div>
          <AgeBar ageSpends={ageSpends} totalSpend={totalSpend} />
          <div className="mt-3 grid grid-cols-2 gap-2">
            {AGE_GROUPS.map((ag) => (
              <div key={ag} className="flex items-center justify-between gap-2 rounded-lg bg-dark-bg2/50 px-2 py-1">
                <span className="font-bold text-dark-text2">{ag}</span>
                <span className="font-mono text-dark-text3">{fmtMoney(ageSpends[ag] || 0)}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-dark-border/40 bg-dark-bg3/20 p-4">
          <div className="mb-3 text-[10px] font-bold uppercase tracking-widest text-indigo-400">Gender Split</div>
          <GenderBar female={female} male={male} other={other} />
          <div className="mt-3 space-y-2">
            <div className="flex justify-between rounded-lg bg-dark-bg2/50 px-2 py-1 text-pink-400"><span>Female</span><span>{fmtMoney(female)}</span></div>
            <div className="flex justify-between rounded-lg bg-dark-bg2/50 px-2 py-1 text-blue-400"><span>Male</span><span>{fmtMoney(male)}</span></div>
            <div className="flex justify-between rounded-lg bg-dark-bg2/50 px-2 py-1 text-gray-400"><span>Other</span><span>{fmtMoney(other)}</span></div>
          </div>
        </div>
      </div>
    );
  };

  const renderLeadsTable = (
    leads: any[],
    options: { fallbackPlatform?: "facebook" | "instagram"; maxHeightClass?: string } = {}
  ) => {
    if (leads.length === 0) {
      return <div className="text-xs text-dark-text3 italic py-2">No lead entries found.</div>;
    }

    const allKeys = Array.from(
      new Set(leads.flatMap((lead: any) => Object.keys(lead.raw_fields || {})))
    ) as string[];

    return (
      <div className={`${options.maxHeightClass || "max-h-[220px]"} overflow-auto rounded-lg border border-dark-border/40 bg-dark-bg2/40`}>
        <ColorableTable id="MetaGalleryTab-1"><table className="w-full text-left text-xs font-medium text-dark-text2">
          <thead>
            <tr className="bg-dark-bg2 text-[10px] uppercase tracking-wider text-dark-text3 border-b-2 border-dark-border font-semibold">
              <th className="px-2 py-2.5">Platform Source</th>
              {allKeys.map((key) => (
                <th key={key} className="px-2 py-2.5 capitalize">
                  {key.replace(/_/g, " ")}
                </th>
              ))}
              <th className="px-2 py-2.5 text-right">Date Submitted</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-dark-border/50 font-sans">
            {leads.map((lead: any, idx: number) => {
              const isIg = isInstagramLead(lead) || (!lead.platform && options.fallbackPlatform === "instagram");
              const label = isIg ? "Instagram" : "Facebook";
              const mode = lead.is_organic ? "Organic" : "Paid Ad";
              const badgeColor = isIg
                ? "bg-pink-500/10 text-pink-300 border border-pink-500/15"
                : "bg-blue-500/10 text-blue-300 border border-blue-500/15";

              return (
                <tr key={idx} className="hover:bg-dark-bg3/50 h-10">
                  <td className="px-2 py-2">
                    <span className={`text-[8.5px] font-bold uppercase px-1.5 py-0.5 rounded ${badgeColor}`}>
                      {label} ({mode})
                    </span>
                  </td>
                  {allKeys.map((key) => (
                    <td key={key} className="px-2 py-2 text-dark-text font-bold font-mono">
                      {lead.raw_fields?.[key] || "N/A"}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-right text-dark-text3 font-medium">
                    {new Date(lead.created_time).toLocaleString()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>
    );
  };

  if (isLoading) {
    return (
      <>
        {socialOnly && <OrdersToolbar><FilterToolbar {...toolbarProps} /></OrdersToolbar>}
      <PageLoadingBoundary skeletonKey="social_media" name="Social Media" loading={isLoading} error={isError} scope="local" contentOnly tab={feedType}>
<BodySkeleton name="Meta Gallery" kind="table" labels={["Platform Source","Date Submitted","Media Gallery","Preview","Platform","Status"]} rows={4} />
</PageLoadingBoundary>
      </>
    );
  }


  if (isError) {
    return (
      <>
        {socialOnly && <OrdersToolbar><FilterToolbar {...toolbarProps} /></OrdersToolbar>}
      <PageLoadingBoundary skeletonKey="social_media" name="Social Media" loading={isLoading} error={isError} scope="local" contentOnly tab={feedType}>
<div className="card border-red-500/20 bg-red-500/5 text-red-300 text-xs p-4 flex items-center justify-between">
        <span>Error loading gallery data: {(error as any)?.data?.detail || "Unknown error"}</span>
        <button onClick={() => refetch()} className="btn-primary flex items-center gap-1.5 py-1">
          <RefreshCw size={11} /> Retry
        </button>
      </div>
</PageLoadingBoundary>
      </>
    );
  }

  const tableControls = <FilterToolbar {...toolbarProps}
            csvExport={{ tableIds: ["MetaGalleryTab-2"], filename: `social-media-${feedType}.csv` }}
            pinned={<PinnedColumnsDropdown tabs={[{ value: "facebook", label: "Facebook" }, ...(socialAccess.instagram ? [{ value: "instagram", label: "Instagram" }] : [])]} selectedTab={feedType} onTabChange={value => setFeedTypeState(value as "facebook" | "instagram")} columns={nativeColumns.filter(column => visibleKeys.includes(column.key))} pinned={pins} onToggle={key => setPinsByFeed(previous => { const selected = previous[feedType] || []; return { ...previous, [feedType]: selected.includes(key) ? selected.filter(item => item !== key) : selected.length < 2 ? [...selected, key] : selected }; })} onClear={() => setPinsByFeed(previous => ({ ...previous, [feedType]: [] }))} />}
            columns={<PC.MasterToolbar native={{
              columns: [...new Set([...columnOrder, ...nativeKeys])].map(key => nativeColumns.find(column => column.key === key)).filter(Boolean).map(column => column!.label),
              visibleColumns: nativeColumns.filter(column => visibleKeys.includes(column.key)).map(column => column.label), lockedColumns: ["Post"],
              onToggleColumn: label => { const key = nativeColumns.find(column => column.label === label)?.key; if (!key || key === "name") return; setHiddenColumns(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]); },
              onShowAll: () => setHiddenColumns([]), onReset: () => { setHiddenColumns([]); setColumnOrder(nativeKeys); },
              onReorder: (source, target) => { const from = nativeColumns.find(column => column.label === source)?.key; const to = nativeColumns.find(column => column.label === target)?.key; if (!from || !to) return; const next = [...effectiveOrder]; next.splice(next.indexOf(from), 1); next.splice(next.indexOf(to), 0, from); setColumnOrder(next); },
              columnOverrides: Object.fromEntries(nativeColumns.map(column => [column.label, columnAppearance[column.key] || {}])),
              onUpdateOverride: (label, patch) => { const key = nativeColumns.find(column => column.label === label)?.key; if (key) setColumnAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } })); },
            }} />}
  />;

  return (
    <PageLoadingBoundary skeletonKey="social_media" name="Social Media" loading={isLoading} error={isError} scope="local" contentOnly tab={feedType}>
<PC.Provider panelKey="social_media" resizable allowCustom={socialOnly} columnStyles={columnAppearance} onColumnStyleChange={(key, patch) => setColumnAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...patch } }))}>
<AdjustableColumnsProvider key={feedType} scope={`socialMedia.${feedType}`} columns={nativeColumns.map(column => ({ ...column, width: column.key === "preview" ? 76 : column.key === "name" ? 320 : Math.max(168, column.label.length * 8 + 156) }))} order={columnOrder} onOrderChange={setColumnOrder} locked={pins} disabled={!socialOnly}>
<div className="w-full min-w-0 space-y-4">
      {socialOnly && <OrdersToolbar>{tableControls}</OrdersToolbar>}

      {/* Feed Type Selector & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-dark-bg2 border border-dark-border rounded-xl p-4">
        {!embeddedPaidOnly && <div className="flex items-center gap-2">
          <CustomDropdown ariaLabel="Gallery source" value={feedType} onChange={value => {
            setFeedTypeState(value as "paid" | "instagram" | "facebook"); setExpandedAd(null); setExpandedForm(null); setShowPlatformLeads(false);
          }} options={[...(!socialOnly ? [{ value: "paid", label: "Paid Ads" }] : []), { value: "facebook", label: "Facebook" }, ...(!socialOnly || socialAccess.instagram ? [{ value: "instagram", label: "Instagram" }] : [])]} className="min-w-[130px]" portal matchTriggerWidth />

          {canGallery && <button
            onClick={() => setShowLocalMediaGallery(!showLocalMediaGallery)}
            className={`px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 transition-all ${
              showLocalMediaGallery
                ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                : "bg-dark-bg3 text-dark-text3 border-dark-border hover:text-dark-text hover:border-indigo-500/40"
            }`}
             title="Toggle Media Gallery"
          >
            <Layers size={13} />
            <span>Media Gallery</span>
          </button>}
        </div>}

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 md:justify-end">
          <div className="relative min-w-[160px] max-w-xs flex-1">
            <Search size={14} className="absolute left-3 top-2.5 text-dark-text3" />
            <input
              type="text"
              placeholder={feedType === "paid" ? "Search ads..." : "Search posts..."}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full bg-dark-bg3 border border-dark-border rounded-lg pl-9 pr-4 py-1.5 text-xs text-dark-text outline-none focus:border-indigo-500/50 transition-colors placeholder:text-dark-text3"
            />
          </div>
          {socialOnly && <>
            <CustomDropdown ariaLabel="Post status" value={statusFilter} onChange={value => setStatusFilter(value as "all" | "active" | "paused")} options={[{ value: "all", label: "All statuses" }, { value: "active", label: "Active" }, { value: "paused", label: "Paused" }]} className="min-w-[130px]" portal matchTriggerWidth />

          </>}
          {feedType === "paid" && (
            <div className="flex items-center gap-1 bg-dark-bg3 border border-dark-border rounded-lg p-0.5 text-xs">
              <button
                onClick={() => setStatusFilter("all")}
                className={`px-2.5 py-1 rounded-md font-semibold transition-all ${
                  statusFilter === "all" ? "bg-indigo-500/10 text-indigo-300" : "text-dark-text3 hover:text-dark-text2"
                }`}
              >
                All
              </button>
              <button
                onClick={() => setStatusFilter("active")}
                className={`px-2.5 py-1 rounded-md font-semibold transition-all ${
                  statusFilter === "active" ? "bg-emerald-500/10 text-emerald-300" : "text-dark-text3 hover:text-dark-text2"
                }`}
              >
                Active
              </button>
              <button
                onClick={() => setStatusFilter("paused")}
                className={`px-2.5 py-1 rounded-md font-semibold transition-all ${
                  statusFilter === "paused" ? "bg-amber-500/10 text-amber-300" : "text-dark-text3 hover:text-dark-text2"
                }`}
              >
                Paused
              </button>
            </div>
          )}
          {feedType !== "paid" && canLeads && (
            <button
              onClick={() => setShowPlatformLeads((value) => !value)}
              className={`px-3 py-1.5 rounded-lg border text-[10px] font-bold uppercase tracking-wide transition-all ${
                showPlatformLeads
                  ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                  : "bg-dark-bg3 text-dark-text3 border-dark-border hover:text-dark-text hover:border-indigo-500/40"
              }`}
            >
              Leads ({platformOrganicLeads.length})
            </button>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-dark-text3 border-dark-border font-semibold text-[11px] uppercase tracking-wider text-indigo-400">
            {filteredAndSortedAds.length} {feedType === "paid" ? "Ads" : "Posts"}
          </span>
        </div>
      </div>

      {!embeddedPaidOnly && canGallery && showLocalMediaGallery && (
        <div 
          className="relative bg-dark-bg2 border border-dark-border rounded-xl p-4 space-y-4 animate-fadeIn"
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setIsDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
              handleUploadToLibrary(e.dataTransfer.files[0]);
            }
          }}
        >
          {isDragging && (
            <div className="absolute inset-0 bg-indigo-500/10 backdrop-blur-[2px] border-2 border-dashed border-indigo-500 rounded-xl flex flex-col items-center justify-center gap-2 z-10 pointer-events-none animate-fadeIn">
              <Upload className="w-8 h-8 text-indigo-400 animate-bounce" />
              <span className="text-xs font-bold text-indigo-300 uppercase tracking-widest">Drop files to upload</span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border/40 pb-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-widest text-indigo-400">Media Gallery</h3>
              <p className="text-[10px] text-dark-text3 mt-0.5">Uses the shared cloud media library and ad-level local files.</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="file"
                id="library-file-input"
                className="hidden"
                accept="image/*,video/*"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    handleUploadToLibrary(e.target.files[0]);
                  }
                }}
              />
              <button
                onClick={() => document.getElementById("library-file-input")?.click()}
                disabled={isGalleryLoading}
                className="bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 hover:bg-indigo-500 hover:text-white px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wide flex items-center gap-1.5 transition-all disabled:opacity-50"
              >
                <Upload size={11} /> Browse
              </button>
              <RefreshButton onRefresh={() => fetchLocalMediaGallery()} refreshing={isGalleryLoading} />
            </div>
          </div>

          {<PageLoadingBoundary compact loading={!!(isGalleryLoading && localMediaItems.length === 0)} skeleton={<BodySkeleton name="Meta Gallery" kind="media" rows={4} />}>{isGalleryLoading && localMediaItems.length === 0 ? null : localMediaItems.length === 0 ? (
            <div className="text-center py-8 text-dark-text3 italic text-[11px]">
              No media files found. Click "Browse" to upload files to your shared library.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[300px] overflow-y-auto pr-1">
              {localMediaItems.map((item: any) => (
                <div key={`${item.source}-${item.id}`} className="bg-dark-bg3/25 border border-dark-border/40 rounded-xl p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {item.media_type === "video" ? (
                      <div
                        onClick={() => {
                          setLightboxMedia({
                            url: getMediaUrl(item.file_path),
                            type: "video",
                            title: item.file_name,
                          });
                        }}
                        className="w-12 h-12 rounded-md bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0 cursor-zoom-in hover:bg-indigo-500/20 transition-all"
                        title="Click to play video"
                      >
                        <MonitorPlay size={16} />
                      </div>
                    ) : (
                      <img
                        src={getMediaUrl(item.file_path)}
                        alt=""
                        onClick={() => {
                          setLightboxMedia({
                            url: getMediaUrl(item.file_path),
                            type: "image",
                            title: item.file_name,
                          });
                        }}
                        className="w-12 h-12 rounded-md object-cover border border-dark-border shrink-0 cursor-zoom-in hover:border-indigo-500 hover:ring-2 hover:ring-indigo-500/20 transition-all"
                        title="Click to view full size"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-bold text-dark-text truncate font-sans text-[11px]" title={item.file_name}>
                        {item.file_name}
                      </div>
                      <div className="text-[9px] text-dark-text3 font-bold uppercase mt-0.5 flex items-center gap-1.5">
                        <span>{item.media_type}</span>
                        <span className="w-1 h-1 rounded-full bg-dark-border/80"></span>
                        <span className="text-indigo-400 font-semibold">{item.source_label}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => {
                        setLightboxMedia({
                          url: getMediaUrl(item.file_path),
                          type: item.media_type,
                          title: item.file_name,
                        });
                      }}
                      className="w-7 h-7 rounded-lg bg-dark-bg3 hover:bg-indigo-500/10 hover:text-indigo-300 flex items-center justify-center text-dark-text3 border border-dark-border/40 transition-all"
                      title="View file"
                    >
                      <Eye size={12} />
                    </button>
                    <a
                      href={getMediaUrl(item.file_path)}
                      download={item.file_name}
                      target="_blank"
                      rel="noreferrer"
                      className="w-7 h-7 rounded-lg bg-dark-bg3 hover:bg-emerald-500/10 hover:text-emerald-300 flex items-center justify-center text-dark-text3 border border-dark-border/40 transition-all"
                      title="Download file"
                    >
                      <Download size={12} />
                    </a>
                    <button
                      onClick={async () => {
                        if (!confirm(`Are you sure you want to delete ${item.file_name}?`)) return;
                        setIsGalleryLoading(true);
                        try {
                          const token = localStorage.getItem("tdo_token");
                          const url = item.source === "library"
                            ? `/api/ads/meta/media-library/${item.id}`
                            : `/api/ads/meta/attachments/${item.id}`;
                          const res = await fetch(url, {
                            method: "DELETE",
                            headers: token ? { Authorization: `Bearer ${token}` } : {}
                          });
                          if (res.ok) {
                            await fetchLocalMediaGallery();
                          } else {
                            alert("Failed to delete media.");
                          }
                        } catch (e) {
                          console.error(e);
                        } finally {
                          setIsGalleryLoading(false);
                        }
                      }}
                      className="w-7 h-7 rounded-lg bg-dark-bg3 hover:bg-red-500/10 hover:text-red-300 flex items-center justify-center text-dark-text3 border border-dark-border/40 transition-all"
                      title="Delete file"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}</PageLoadingBoundary>}
        </div>
      )}

      {feedType !== "paid" && canLeads && showPlatformLeads && (
        <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border/40 bg-dark-bg3/20 px-4 py-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-indigo-400">
                {feedType === "instagram" ? "Instagram Organic Leads" : "Facebook Organic Leads"}
              </div>
              <div className="mt-1 text-[10px] text-dark-text3">
                Platform-level organic leads. Meta does not provide reliable post-level attribution in the current payload.
              </div>
            </div>
            <span className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-indigo-300">
              {platformOrganicLeads.length} Leads
            </span>
          </div>
          <div className="p-3">
            {renderLeadsTable(platformOrganicLeads, {
              fallbackPlatform: feedType,
              maxHeightClass: "max-h-[260px]",
            })}
          </div>
        </div>
      )}

        <div className="card flex min-w-0 max-h-[calc(100vh-230px)] flex-col overflow-hidden p-0">
          {!socialOnly && <div className="flex justify-end border-b border-dark-border px-3 py-2 empty:hidden"><PC.Toolbar /></div>}
          <div className="min-w-0 flex-1 overflow-auto [container-type:inline-size]">
            <ColorableTable id="MetaGalleryTab-2"><table data-fixed-columns className="w-full min-w-max text-xs table-fixed border-separate border-spacing-0">
              {socialOnly && <colgroup>{tableOrder.map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={key === "preview" ? 76 : key === "name" ? 320 : 200} />)}<PC.Cols /></colgroup>}
              <thead className="sticky top-0 z-[60] bg-dark-bg2">
                <PinnedTableRow columnKeys={nativeKeys} visibleKeys={visibleKeys} order={effectiveOrder} pinned={pins} appearance={socialOnly ? columnAppearance : {}} className="text-[11px] select-none [&>th]:bg-dark-bg2 [&>th]:py-2.5 [&>th]:align-middle [&>th]:text-center [&>th]:border-b-2 [&>th]:border-b-dark-border">                  <th className="px-3 py-2 w-12 text-center">Preview</th>
                  {socialOnly ? (
                    <>
                      {renderHeader("Post", "name", "left")}
                      <th className="px-2 py-2.5 text-left">Platform</th>
                      {renderHeader("Date", "date", "left")}
                      <th className="px-2 py-2.5 text-center">Status</th>
                      {renderHeader("Likes", "likes", "right")}
                      {renderHeader("Comments", "comments", "right")}
                      {renderHeader("Shares", "shares", "right")}
                      {renderHeader("Views", "views", "right")}
                      <th className="px-2 py-2.5 text-right">Leads</th>
                    </>
                  ) : (
                    <>
                      {renderHeader("Ad Name", "name", "left")}
                      <th className="px-2 py-2.5 text-center">Status</th>
                      <th className="px-2 py-2.5 text-left">Placement / Position</th>
                      {renderHeader("Spend", "spend", "right")}
                      {renderHeader("Impressions", "impressions", "right")}
                      {renderHeader("Clicks", "clicks", "right")}
                      {renderHeader("Purchases", "purchases", "right")}
                      {renderHeader("ROAS", "roas", "right")}
                      {renderHeader("Likes", "likes", "right")}
                      {renderHeader("Shares", "shares", "right")}
                      {renderHeader("Views", "views", "right")}
                    </>
                  )}
                  <PC.Headers />
                </PinnedTableRow>
              </thead>
              <tbody className="divide-y divide-dark-border/50">
                {filteredAndSortedAds.length === 0 && (
                  <tr>
                    <PC.Span>
                      <td colSpan={visibleKeys.length} className="py-16 text-center text-dark-text3">
                        <MonitorPlay size={32} className="mx-auto mb-3 text-dark-border2" />
                        <p className="text-xs font-semibold text-dark-text2 mb-1">No {feedType === "paid" ? "ads" : "posts"} found</p>
                        <p className="text-xs">Try adjusting your filters or date range.</p>
                      </td>
                    </PC.Span>
                  </tr>
                )}
                {paginatedGalleryRows.map(({ ad, placement: p, placementIndex: idx, placementCount }) => {
                  const previewThumb = ad.thumbnail_url || ad.image_url || "";
                  const previewDisplayUrl = proxiedMetaImageUrl(previewThumb);
                  const canShowPreviewImage = Boolean(previewDisplayUrl) && !failedPreviewImages[ad.id];
                  const adLeads = getAdLeads(ad);
                  const pRoas = p && Number(p.spend || 0) > 0 ? Number(p.purchase_value || 0) / Number(p.spend || 1) : 0;
                  const isLastPlacement = idx === placementCount - 1;
                  return (
                          <PinnedTableRow columnKeys={nativeKeys} visibleKeys={visibleKeys} order={effectiveOrder} pinned={pins} appearance={socialOnly ? columnAppearance : {}} key={`${ad.id}-${idx}`} className={`h-[52px] hover:bg-dark-bg3/50 transition-colors [&>td]:align-middle [&>td]:text-center [&>td]:border-b [&>td]:border-b-dark-border/50${socialOnly ? " [&>td]:!text-center [&>td_.flex]:justify-center" : ""}`}>
                            <td className="px-3 py-2 text-center align-middle">
                              {ad.isVirtualLeadsRow ? (
                                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md border border-indigo-500/20 bg-indigo-500/10 text-indigo-400" title="Lead Gen Forms">
                                  <Users size={18} />
                                </div>
                              ) : canShowPreviewImage ? (
                                <img
                                  src={previewDisplayUrl}
                                  alt=""
                                  onError={() => setFailedPreviewImages((prev) => ({ ...prev, [ad.id]: true }))}
                                  onLoad={(e) => {
                                    if (feedType === "paid" && isLikelyBlankPreviewImage(e.currentTarget)) {
                                      setFailedPreviewImages((prev) => ({ ...prev, [ad.id]: true }));
                                    }
                                  }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    let type: "image" | "video" | "reel" | "embed" = "image";
                                    const urlLower = (ad.preview_url || "").toLowerCase();
                                    const mediaUrl = String(ad.media_url || "");
                                    const embedUrl = buildEmbeddedMediaUrl(ad.preview_url || "");
                                    let mediaUrlForModal = previewThumb;

                                    if (feedType === "paid") {
                                      if (ad.video_url) {
                                        type = "video";
                                        mediaUrlForModal = ad.video_url;
                                      } else {
                                        openMetaAdPreview(ad, proxiedMetaImageUrl(ad.image_url || previewThumb));
                                        return;
                                      }
                                    } else if (embedUrl) {
                                      type = "embed";
                                      mediaUrlForModal = embedUrl;
                                    } else if (urlLower.includes("/reel/") || isDirectVideoUrl(mediaUrl)) {
                                      type = "reel";
                                      mediaUrlForModal = mediaUrl || previewThumb;
                                    } else if (ad.video_views > 0) {
                                      type = "video";
                                      mediaUrlForModal = mediaUrl || previewThumb;
                                    }

                                    setLightboxMedia({
                                      url: mediaUrlForModal,
                                      type,
                                      title: ad.name,
                                      fallbackUrl: previewDisplayUrl,
                                      externalUrl: ad.preview_url || undefined,
                                    });
                                  }}
                                  onMouseEnter={(e) => {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    setHoveredMedia({ url: previewDisplayUrl, type: "image", x: rect.right + 15, y: rect.top - 80 });
                                  }}
                                  onMouseMove={(e) => {
                                    if (hoveredMedia) setHoveredMedia((prev) => (prev ? { ...prev, y: e.clientY - 120 } : null));
                                  }}
                                  onMouseLeave={() => setHoveredMedia(null)}
                                  className="inline-block h-10 w-10 cursor-zoom-in rounded-md border border-dark-border object-cover transition-all hover:border-indigo-500 hover:brightness-110 hover:ring-2 hover:ring-indigo-500/30"
                                  title="Hover to preview | Click to play Reel or view large"
                                />
                              ) : (
                                <div
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (feedType === "paid") openMetaAdPreview(ad, previewDisplayUrl);
                                  }}
                                  className="inline-flex h-10 w-10 cursor-zoom-in flex-col items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3 transition-colors hover:border-indigo-500 hover:text-indigo-300"
                                  title={feedType === "paid" ? "Click to open Meta ad preview" : "No static media image available from Meta"}
                                >
                                  {previewLoadingAdId === ad.id ? <SkBlock width={32} height={32} /> : <MonitorPlay size={12} />}
                                  <span className="mt-0.5 text-[7px] font-bold tracking-wide text-dark-text3">{mediaTileLabel(ad)}</span>
                                </div>
                              )}
                            </td>

                            <td className="min-w-[200px] max-w-[320px] px-2 py-2 align-middle">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <div className="truncate font-bold leading-snug text-dark-text" title={ad.name}>{ad.name}</div>
                                {ad.preview_url && (
                                  <a href={ad.preview_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex shrink-0 items-center gap-0.5 text-indigo-400 hover:text-indigo-300" title="View live post">
                                    <ExternalLink size={10} />
                                  </a>
                                )}
                              </div>
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                {renderFormatBadge(ad)}
                                {ad.created_time && (
                                  <span className="shrink-0 select-none rounded border border-dark-border/40 bg-dark-bg3 px-1 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wide text-dark-text3">
                                    {new Date(ad.created_time).toLocaleDateString()}
                                  </span>
                                )}
                                {ad.isVirtualLeadsRow ? (
                                  <div className="truncate text-[10px] text-dark-text3">Platform: <span className="text-dark-text2 capitalize">{feedType} Organic</span></div>
                                ) : (
                                  <div className="truncate text-[10px] text-dark-text3">C: <span className="text-dark-text2">{ad.campaign_name}</span> | A: <span className="text-dark-text2">{ad.adset_name}</span></div>
                                )}
                              </div>
                            </td>                            {socialOnly ? (
                              <>
                                <td className="px-2 py-2 text-left align-middle text-[11px] font-semibold capitalize text-dark-text">{feedType === "instagram" ? "Instagram" : "Facebook"}</td>
                                <td className="px-2 py-2 text-left align-middle text-[11px] font-semibold tabular-nums text-dark-text2">{ad.created_time ? new Date(ad.created_time).toLocaleDateString() : "-"}</td>
                                <td className="px-2 py-2 text-center align-middle"><DeliveryBadge status={ad.effective_status} /></td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-pink-400">{fmtNum(ad.post_engagement?.likes ?? 0)}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-blue-400">{fmtNum(ad.post_engagement?.comments_count ?? 0)}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-emerald-400">{fmtNum(ad.post_engagement?.shares ?? 0)}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-indigo-400">{fmtNum(ad.video_views)}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-cyan-300">{fmtNum(adLeads.length)}</td>
                              </>
                            ) : (
                              <>
                                <td className="px-2 py-2 text-center align-middle"><DeliveryBadge status={ad.effective_status} /></td>
                                <td className="min-w-[230px] px-2 py-2 text-left align-middle text-[11px] font-semibold capitalize text-dark-text">{p ? `${cleanPlacement(p.channel)} / ${cleanPlacement(p.position)}` : "-"}</td>
                                <td className="px-2 py-2 text-right align-middle text-[11px] font-semibold tabular-nums">{p ? fmtMoney(p.spend) : "-"}</td>
                                <td className="px-2 py-2 text-right align-middle text-[11px] font-semibold tabular-nums">{p ? fmtNum(p.impressions) : "-"}</td>
                                <td className="px-2 py-2 text-right align-middle text-[11px] font-semibold tabular-nums">{p ? fmtNum(p.clicks) : "-"}</td>
                                <td className="px-2 py-2 text-right align-middle text-[11px] font-semibold tabular-nums">{p ? fmtNum(p.purchases) : "-"}</td>
                                <td className={`px-2 py-2 text-right align-middle text-[11px] font-bold tabular-nums ${pRoas >= 3 ? "text-emerald-400" : pRoas >= 1.5 ? "text-amber-400" : "text-red-400"}`}>{pRoas > 0 ? `${pRoas.toFixed(2)}x` : "-"}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-pink-400">{fmtNum(ad.post_engagement?.likes ?? 0)}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-emerald-400">{fmtNum(ad.post_engagement?.shares ?? 0)}</td>
                                <td className="px-2 py-2 text-right align-middle font-semibold tabular-nums text-indigo-400">{fmtNum(ad.video_views)}</td>
                              </>
                            )}
                            <PC.Cells rowId={ad.id ? `${ad.id}:${idx}` : null} />
                          </PinnedTableRow>
                  );
                })}
              </tbody>
            </table></ColorableTable>
          </div>
          <ProductTablePagination page={galleryPage} totalPages={galleryPageCount} pageSize={galleryPageSize} totalCount={galleryRows.length} noun={socialOnly ? "posts" : "rows"} onPageChange={setGalleryPage} />
        </div>

      {insightAd && (
        <div
          className="tdo-dialog-scrim fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setInsightAd(null)}
        >
          <div
            className="max-h-[88vh] w-[min(96vw,980px)] overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-dark-border/50 px-5 py-4">
              <div className="min-w-0">
                <div className="truncate text-xs font-bold text-dark-text">{insightAd.name}</div>
                <div className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                  Demographics and leads
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInsightAd(null)}
                className="rounded-md border border-dark-border bg-dark-bg3 p-1.5 text-dark-text3 hover:text-dark-text"
                title="Close"
              >
                <X size={15} />
              </button>
            </div>

            <div className="border-b border-dark-border/40 px-5 py-3">
              <div className="inline-flex rounded-lg border border-dark-border bg-dark-bg3/50 p-0.5 text-[10px] font-bold uppercase tracking-wide">
                <button
                  type="button"
                  onClick={() => setInsightTab("demographics")}
                  className={`rounded-md px-3 py-1.5 transition-colors ${
                    insightTab === "demographics" ? "bg-indigo-500/15 text-indigo-300" : "text-dark-text3 hover:text-dark-text"
                  }`}
                >
                  Demographics
                </button>
                <button
                  type="button"
                  onClick={() => setInsightTab("leads")}
                  className={`rounded-md px-3 py-1.5 transition-colors ${
                    insightTab === "leads" ? "bg-indigo-500/15 text-indigo-300" : "text-dark-text3 hover:text-dark-text"
                  }`}
                >
                  Leads ({getAdLeads(insightAd).length})
                </button>
              </div>
            </div>

            <div className="max-h-[62vh] overflow-auto p-5">
              {insightTab === "demographics"
                ? renderDemographicsPanel(insightAd)
                : renderLeadsTable(getAdLeads(insightAd), {
                    fallbackPlatform: feedType === "paid" ? undefined : feedType,
                    maxHeightClass: "max-h-[52vh]",
                  })}
            </div>
          </div>
        </div>
      )}

      {lightboxMedia && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
          onClick={() => setLightboxMedia(null)}
        >
          <div 
            className={`relative max-h-[94vh] bg-dark-bg2 border border-dark-border rounded-2xl overflow-hidden shadow-2xl flex flex-col ${
              lightboxMedia.type === "html"
                ? "w-[min(96vw,500px)] p-2 sm:p-3 gap-2"
                : "w-[min(92vw,520px)] p-4 gap-4"
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-dark-border/40 pb-2">
              <div className="min-w-0">
              <span className="block text-xs font-bold text-dark-text uppercase tracking-wide truncate">
                {lightboxMedia.title || "Media Preview"}
              </span>
              {lightboxMedia.type === "html" && (
                <span className="mt-0.5 block text-[10px] font-semibold text-dark-text3">
                  Rendered by Meta Preview
                </span>
              )}
              </div>
              <button 
                onClick={() => setLightboxMedia(null)}
                className="shrink-0 rounded-md p-1 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
                title="Close preview"
              >
                <X size={14} />
              </button>
            </div>

            {/* Media Content */}
            <div
              className={`flex items-center justify-center rounded-xl overflow-hidden ${
                lightboxMedia.type === "html"
                  ? "h-[min(78vh,760px)] bg-white"
                  : "h-[min(72vh,720px)] bg-black/35"
              }`}
            >
              {lightboxMedia.type === "html" ? (
                <iframe
                  srcDoc={buildMetaPreviewSrcDoc(lightboxMedia.url)}
                  title={lightboxMedia.title || "Ad Preview"}
                  sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                  className="w-full h-full border-0 bg-white"
                />
              ) : lightboxMedia.type === "embed" ? (
                <iframe
                  src={lightboxMedia.url}
                  title={lightboxMedia.title || "Reel Preview"}
                  allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
                  allowFullScreen
                  className="h-full aspect-[9/16] max-w-full rounded-lg border-0 bg-black"
                />
              ) : lightboxMedia.type === "video" || lightboxMedia.type === "reel" ? (
                <video 
                  src={lightboxMedia.url} 
                  controls 
                  autoPlay 
                  playsInline
                  poster={lightboxMedia.fallbackUrl}
                  onError={() => {
                    if (lightboxMedia.fallbackUrl) {
                      setLightboxMedia({ ...lightboxMedia, url: lightboxMedia.fallbackUrl, type: "image" });
                    }
                  }}
                  className="h-full max-w-full rounded-lg object-contain"
                />
              ) : (
                <img 
                  src={lightboxMedia.url} 
                  alt="" 
                  className="h-full max-w-full rounded-lg object-contain"
                />
              )}
            </div>

            {/* Footer info */}
            <div className="flex items-center justify-between text-[10px] text-dark-text3">
              <div className="flex items-center gap-2">
                <span className="font-bold text-indigo-400">
                  {lightboxMedia.type === "html" ? "Meta Ad Preview" : `${lightboxMedia.type} Preview`}
                </span>
                {lightboxMedia.type === "html" ? (
                  <>
                    <span className="w-1 h-1 rounded-full bg-dark-border2" />
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([buildMetaPreviewSrcDoc(lightboxMedia.url)], { type: "text/html" });
                        const previewUrl = URL.createObjectURL(blob);
                        window.open(previewUrl, "_blank", "noopener,noreferrer");
                        window.setTimeout(() => URL.revokeObjectURL(previewUrl), 60000);
                      }}
                      className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 font-semibold"
                    >
                      <span>Open Preview</span>
                      <ExternalLink size={10} />
                    </button>
                  </>
                ) : lightboxMedia.externalUrl && (
                  <>
                    <span className="w-1 h-1 rounded-full bg-dark-border2" />
                    <a
                      href={lightboxMedia.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 font-semibold"
                    >
                      <span>View Live Post</span>
                      <ExternalLink size={10} />
                    </a>
                  </>
                )}
              </div>
              <span>Click outside or press Esc to close</span>
            </div>
          </div>
        </div>
      )}

      {hoveredMedia && (
        <div 
          className="fixed z-40 bg-dark-bg2 border border-dark-border rounded-xl shadow-2xl p-1 pointer-events-none w-56 h-56 overflow-hidden flex items-center justify-center"
          style={{
            left: `${hoveredMedia.x}px`,
            top: `${hoveredMedia.y}px`,
          }}
        >
          {hoveredMedia.type === "video" || hoveredMedia.type === "reel" ? (
            <video 
              src={hoveredMedia.url} 
              autoPlay 
              muted 
              loop 
              playsInline
              className="w-full h-full object-cover rounded-lg"
            />
          ) : (
            <img 
              src={hoveredMedia.url} 
              alt="" 
              onError={() => setHoveredMedia(null)}
              className="w-full h-full object-cover rounded-lg"
            />
          )}
        </div>
      )}
      {attachmentPreview && (
        <PreviewLightbox
          url={attachmentPreview.url}
          filename={attachmentPreview.filename}
          onClose={() => setAttachmentPreview(null)}
        />
      )}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
          onClick={() => setDeleteTarget(null)}
        >
          <div
            className="w-[min(92vw,420px)] bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl p-5 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-[11px] font-bold text-red-300 uppercase tracking-widest">Remove attachment</div>
                <div className="mt-2 text-dark-text2 leading-relaxed">
                  Delete <span className="font-bold text-dark-text">{deleteTarget.file_name}</span> from this ad?
                </div>
              </div>
              <button
                onClick={() => setDeleteTarget(null)}
                className="text-dark-text3 hover:text-dark-text"
                title="Close"
              >
                <X size={16} />
              </button>
            </div>
            <div className="mt-5 flex items-center justify-end gap-2 border-t border-dark-border/40 pt-4">
              <button
                onClick={() => setDeleteTarget(null)}
                className="btn-secondary py-1.5 px-4 font-bold text-[10px] uppercase tracking-wide"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  setIsMediaLoading(true);
                  try {
                    const token = localStorage.getItem("tdo_token");
                    const res = await fetch(`/api/ads/meta/attachments/${deleteTarget.id}`, {
                      method: "DELETE",
                      headers: token ? { Authorization: `Bearer ${token}` } : {}
                    });
                    if (res.ok) {
                      await fetchAdAttachments(deleteTarget.adId);
                      setDeleteTarget(null);
                    }
                  } catch (e) {
                    console.error(e);
                  } finally {
                    setIsMediaLoading(false);
                  }
                }}
                disabled={isMediaLoading}
                className="bg-red-500/15 text-red-200 border border-red-500/25 hover:bg-red-500 hover:text-white px-4 py-1.5 rounded-md text-[10px] font-bold uppercase tracking-wide transition-all disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
      {composerOpen && composerMedia && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-md animate-fadeIn"
          onClick={() => setComposerOpen(false)}
        >
          <div 
            className="relative w-[min(92vw,480px)] bg-dark-bg2 border border-dark-border rounded-2xl overflow-hidden shadow-2xl p-5 flex flex-col gap-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-dark-border/40 pb-2">
              <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-widest">
                Post Composer
              </span>
              <button 
                onClick={() => setComposerOpen(false)}
                className="text-dark-text3 hover:text-dark-text font-bold text-xs"
              >
                ?
              </button>
            </div>

            {/* Media Info / Preview */}
            <div className="flex items-center gap-3 bg-dark-bg3/20 border border-dark-border/20 p-3 rounded-xl">
              {composerMedia.media_type === "video" ? (
                <div className="w-12 h-12 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
                  <MonitorPlay size={18} />
                </div>
              ) : (
                <img
                  src={getMediaUrl(composerMedia.file_path)}
                  alt=""
                  className="w-12 h-12 rounded-lg object-cover border border-dark-border shrink-0"
                />
              )}
              <div className="min-w-0">
                <div className="font-bold text-dark-text truncate font-sans text-[11px]">
                  {composerMedia.file_name}
                </div>
                <div className="text-[9px] text-dark-text3 uppercase font-bold mt-0.5 tracking-wider font-mono">
                  Type: {composerMedia.media_type}
                </div>
              </div>
            </div>

            {/* Platform Selection */}
            <div>
              <span className="block text-dark-text3 font-semibold mb-2">Publish Target Platform(s)</span>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 cursor-pointer text-dark-text2 hover:text-dark-text select-none">
                  <input
                    type="checkbox"
                    checked={composerPlatforms.facebook}
                    onChange={(e) => setComposerPlatforms({ ...composerPlatforms, facebook: e.target.checked })}
                    className="rounded border-dark-border/60 bg-dark-bg3/30 text-indigo-500 focus:ring-indigo-500/30"
                  />
                  <span>Facebook Page</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-dark-text2 hover:text-dark-text select-none">
                  <input
                    type="checkbox"
                    checked={composerPlatforms.instagram}
                    onChange={(e) => setComposerPlatforms({ ...composerPlatforms, instagram: e.target.checked })}
                    className="rounded border-dark-border/60 bg-dark-bg3/30 text-indigo-500 focus:ring-indigo-500/30"
                  />
                  <span>Instagram Business</span>
                </label>
              </div>
            </div>

            {/* Platform-specific captions */}
            <div className="space-y-3">
              {composerPlatforms.facebook && (
                <div>
                  <label className="block text-dark-text3 font-semibold mb-1">Facebook caption</label>
                  <textarea
                    value={composerCaptions.facebook}
                    onChange={(e) => setComposerCaptions({ ...composerCaptions, facebook: e.target.value })}
                    placeholder="Facebook caption..."
                    className="w-full h-20 bg-dark-bg3/30 border border-dark-border/60 rounded-lg p-2 text-dark-text focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30 font-sans resize-none"
                  />
                </div>
              )}
              {composerPlatforms.instagram && (
                <div>
                  <label className="block text-dark-text3 font-semibold mb-1">Instagram caption</label>
                  <textarea
                    value={composerCaptions.instagram}
                    onChange={(e) => setComposerCaptions({ ...composerCaptions, instagram: e.target.value })}
                    placeholder="Instagram caption and hashtags..."
                    className="w-full h-20 bg-dark-bg3/30 border border-dark-border/60 rounded-lg p-2 text-dark-text focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30 font-sans resize-none"
                  />
                </div>
              )}
            </div>

            {publishingStatus && (
              <div className="bg-indigo-500/5 border border-indigo-500/20 text-indigo-300 rounded-lg p-2 text-[10px] font-mono whitespace-pre-wrap leading-relaxed">
                {publishingStatus}
              </div>
            )}

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 border-t border-dark-border/40 pt-3 mt-1">
              <button
                onClick={() => setComposerOpen(false)}
                className="btn-secondary py-1.5 px-4 font-bold text-[10px] uppercase tracking-wide"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  if (!composerPlatforms.facebook && !composerPlatforms.instagram) {
                    alert("Please select at least one platform to publish to.");
                    return;
                  }
                  
                  setPublishingStatus("Publishing, please wait... (this might take a few seconds)");
                  
                  const targets: string[] = [];
                  if (composerPlatforms.facebook) targets.push("facebook");
                  if (composerPlatforms.instagram) targets.push("instagram");
                  
                  let success = true;
                  let msg = "";
                  
                  for (const platform of targets) {
                    setPublishingStatus(`Posting to ${platform === "facebook" ? "Facebook Page" : "Instagram"}...`);
                    const formData = new FormData();
                    formData.append("ad_id", expandedAd || "");
                    formData.append("platform", platform);
                    formData.append("file_path", composerMedia.file_path);
                    formData.append("caption", composerCaptions[platform as "facebook" | "instagram"]);
                    
                    try {
                      const token = localStorage.getItem("tdo_token");
                      const res = await fetch("/api/ads/meta/publish", {
                        method: "POST",
                        body: formData,
                        headers: token ? { Authorization: `Bearer ${token}` } : {}
                      });
                      const data = await res.json();
                      if (res.ok) {
                        msg += `? Successfully published to ${platform}!\n`;
                      } else {
                        success = false;
                        msg += `? Failed on ${platform}: ${data.detail || "Unknown error"}\n`;
                      }
                    } catch (e: any) {
                      success = false;
                      msg += `? Failed on ${platform}: ${e.message}\n`;
                    }
                  }
                  
                  setPublishingStatus(msg);
                  if (success) {
                    setTimeout(() => {
                      setComposerOpen(false);
                      setPublishingStatus(null);
                      if (expandedAd) fetchAdAttachments(expandedAd);
                    }, 2500);
                  }
                }}
                className="btn-primary py-1.5 px-5 font-bold text-[10px] uppercase tracking-wide"
              >
                Publish Now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
</AdjustableColumnsProvider>
</PC.Provider>
</PageLoadingBoundary>
  );
}











