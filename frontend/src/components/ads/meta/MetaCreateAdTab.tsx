import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { SkBlock } from "../../ui/SkeletonPrimitives";
import {  } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, Eye, Image as ImageIcon, Megaphone, PlayCircle, RefreshCw, Search, Trash2, Upload, Video } from "lucide-react";
import {
  useActivateMetaAdMutation,
  useCreateMetaPaidAdMutation,
  useGetMetaCampaignAdsetsQuery,
  useGetMetaLocalMediaQuery,
  useGetMetaProductSelectorQuery,
} from "../../../store/metaAdsApi";
import { PreviewLightbox } from "../../ui/PreviewLightbox";

type ProductOption = {
  id: number;
  style_number: string;
  product_url: string;
  vendor: string;
  tags: string;
  image_url: string;
};

type MediaOption = {
  id: number;
  source: "library" | "attachment";
  source_label: string;
  ad_id?: string;
  file_path: string;
  file_name: string;
  media_type: "image" | "video";
  caption?: string;
  uploaded_at?: string;
};

function statusClass(status: string) {
  const normalized = String(status || "").toUpperCase();
  if (normalized.includes("ACTIVE")) return "text-emerald-300 bg-emerald-500/10 border-emerald-500/20";
  if (normalized.includes("PAUSED")) return "text-amber-300 bg-amber-500/10 border-amber-500/20";
  return "text-dark-text3 bg-dark-bg3 border-dark-border";
}

export default function MetaCreateAdTab() {
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const [campaignId, setCampaignId] = useState("");
  const [adsetId, setAdsetId] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [selectedProduct, setSelectedProduct] = useState<ProductOption | null>(null);
  const [selectedMedia, setSelectedMedia] = useState<MediaOption | null>(null);
  const [adName, setAdName] = useState("");
  const [caption, setCaption] = useState("");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [previewMedia, setPreviewMedia] = useState<MediaOption | null>(null);
  const [mediaUploadStatus, setMediaUploadStatus] = useState<string | null>(null);
  const [mediaUploadError, setMediaUploadError] = useState<string | null>(null);
  const [deletingMediaKey, setDeletingMediaKey] = useState<string | null>(null);

  const {
    data: optionData,
    isLoading: optionsLoading,
    isFetching: optionsFetching,
    refetch: refetchOptions,
  } = useGetMetaCampaignAdsetsQuery();
  const {
    data: mediaData,
    isLoading: mediaLoading,
    isFetching: mediaFetching,
    refetch: refetchMedia,
  } = useGetMetaLocalMediaQuery();
  const {
    data: productData,
    isFetching: productsFetching,
  } = useGetMetaProductSelectorQuery({ search: productSearch, limit: 30 });
  const [createPaidAd, createState] = useCreateMetaPaidAdMutation();
  const [activateAd, activateState] = useActivateMetaAdMutation();

  const campaigns = optionData?.campaigns ?? [];
  const adsets = optionData?.adsets ?? [];
  const products: ProductOption[] = productData?.products ?? [];
  const media: MediaOption[] = mediaData?.media ?? [];

  const filteredAdsets = useMemo(
    () => adsets.filter((adset: any) => !campaignId || adset.campaign_id === campaignId),
    [adsets, campaignId],
  );

  const selectedAdset = filteredAdsets.find((adset: any) => adset.id === adsetId);
  const selectedCampaign = campaigns.find((campaign: any) => campaign.id === campaignId);
  const canCreate = Boolean(adsetId && selectedMedia && destinationUrl && adName.trim()) && !createState.isLoading;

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

  useEffect(() => {
    if (selectedProduct) {
      setDestinationUrl(selectedProduct.product_url);
      if (!adName.trim()) {
        setAdName(`${selectedProduct.style_number} - Existing Ad Set`);
      }
    }
  }, [selectedProduct]);

  useEffect(() => {
    if (selectedMedia && !caption.trim()) {
      setCaption(selectedMedia.caption || "");
    }
  }, [selectedMedia]);

  const submit = async () => {
    if (!canCreate || !selectedMedia) return;
    await createPaidAd({
      adset_id: adsetId,
      ad_name: adName.trim(),
      media_source: selectedMedia.source,
      media_id: selectedMedia.id,
      destination_url: destinationUrl.trim(),
      caption,
      product_style: selectedProduct?.style_number,
    });
  };

  const activateCreatedAd = async () => {
    const adId = createState.data?.ad_id;
    if (!adId || activateState.isLoading) return;
    await activateAd(adId);
  };

  const uploadLocalMedia = async (file: File | undefined) => {
    if (!file) return;
    setMediaUploadStatus(`Uploading ${file.name}...`);
    setMediaUploadError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("description", caption);

      const token = localStorage.getItem("tdo_token");
      const res = await fetch("/api/ads/meta/media-library", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.detail || "Upload failed");
      }

      const refreshed = await refetchMedia();
      const uploadedPath = body.file_path || "";
      const nextMedia = (refreshed.data?.media || []).find(
        (item: MediaOption) => item.source === "library" && item.file_path === uploadedPath,
      );
      if (nextMedia) {
        setSelectedMedia(nextMedia);
      }
      setMediaUploadStatus("Uploaded to media library");
    } catch (error) {
      setMediaUploadError(error instanceof Error ? error.message : "Upload failed");
      setMediaUploadStatus(null);
    } finally {
      if (mediaInputRef.current) {
        mediaInputRef.current.value = "";
      }
    }
  };

  const deleteLocalMedia = async (item: MediaOption) => {
    const isConfirmed = window.confirm(`Delete ${item.file_name}?`);
    if (!isConfirmed) return;

    const itemKey = `${item.source}-${item.id}`;
    setDeletingMediaKey(itemKey);
    setMediaUploadStatus(null);
    setMediaUploadError(null);
    try {
      const endpoint = item.source === "library"
        ? `/api/ads/meta/media-library/${item.id}`
        : `/api/ads/meta/attachments/${item.id}`;
      const token = localStorage.getItem("tdo_token");
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.detail || "Delete failed");
      }

      if (selectedMedia?.id === item.id && selectedMedia.source === item.source) {
        setSelectedMedia(null);
      }
      if (previewMedia?.id === item.id && previewMedia.source === item.source) {
        setPreviewMedia(null);
      }
      await refetchMedia();
      setMediaUploadStatus("Media deleted");
    } catch (error) {
      setMediaUploadError(error instanceof Error ? error.message : "Delete failed");
    } finally {
      setDeletingMediaKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-indigo-500/15 bg-indigo-500/5 px-4 py-3 flex items-start gap-3">
        <Megaphone size={16} className="text-indigo-300 mt-0.5 shrink-0" />
        <div>
          <div className="text-xs font-bold text-dark-text">Create paid ad in an existing ad set</div>
          <div className="text-[11px] text-dark-text3 mt-0.5">
            The new Meta ad is created as paused. Budget, audience, and channel placement stay controlled by the selected ad set.
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4">
        <div className="space-y-4">
          <div className="rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div>
                <div className="text-[10px] uppercase tracking-widest font-extrabold text-indigo-300">Existing Ad Set</div>
                <div className="text-[11px] text-dark-text3 mt-0.5">Choose where the new paid ad will be created.</div>
              </div>
              <button
                onClick={() => refetchOptions()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-1.5 text-[11px] text-dark-text2 hover:text-dark-text"
               aria-busy={optionsFetching} disabled={optionsFetching}>
                <RefreshCw size={12} />
                 {optionsFetching ? "Refreshing…" : "Refresh"} </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <label className="space-y-1.5">
                <span className="text-[11px] font-semibold text-dark-text3">Campaign</span>
                <select
                  value={campaignId}
                  onChange={(event) => {
                    setCampaignId(event.target.value);
                    setAdsetId("");
                  }}
                  className="input-field w-full text-xs"
                  disabled={optionsLoading}
                >
                  <option value="">All campaigns</option>
                  {campaigns.map((campaign: any) => (
                    <option key={campaign.id} value={campaign.id}>
                      {campaign.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="text-[11px] font-semibold text-dark-text3">Ad Set</span>
                <select
                  value={adsetId}
                  onChange={(event) => setAdsetId(event.target.value)}
                  className="input-field w-full text-xs"
                  disabled={optionsLoading}
                >
                  <option value="">Select existing ad set</option>
                  {filteredAdsets.map((adset: any) => (
                    <option key={adset.id} value={adset.id}>
                      {adset.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1.5 lg:col-span-2">
                <span className="text-[11px] font-semibold text-dark-text3">Product</span>
                <div className="relative">
                  <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
                  <input
                    value={productSearch}
                    onChange={(event) => setProductSearch(event.target.value)}
                    placeholder="Search and select product..."
                    className="input-field w-full pl-8 pr-9 text-xs"
                  />
                  {productsFetching && (
                    <SkBlock width={52} height={10} />
                  )}
                </div>
                <div className="max-h-[184px] overflow-auto rounded-lg border border-dark-border/50 bg-dark-bg3/30">
                  {products.length > 0 ? (
                    products.map((product) => (
                      <button
                        key={product.id}
                        onClick={() => setSelectedProduct(product)}
                        className={`flex w-full items-center gap-2 border-b border-dark-border/30 px-2.5 py-2 text-left last:border-b-0 transition-colors ${
                          selectedProduct?.id === product.id
                            ? "bg-indigo-500/10"
                            : "hover:bg-dark-bg2/70"
                        }`}
                      >
                        <div className="w-9 h-9 rounded-md border border-dark-border bg-dark-bg overflow-hidden shrink-0">
                          {product.image_url ? (
                            <img src={product.image_url} alt={product.style_number} className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-dark-text3">
                              <ImageIcon size={13} />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-dark-text truncate">{product.style_number}</div>
                          <div className="text-[10px] text-dark-text3 truncate">{product.vendor || "No vendor"}</div>
                        </div>
                        {selectedProduct?.id === product.id && (
                          <span className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-indigo-200">
                            Selected
                          </span>
                        )}
                      </button>
                    ))
                  ) : (
                    <div className="px-3 py-4 text-center text-[11px] text-dark-text3">
                      {productsFetching ? "Searching products..." : "No products found"}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {selectedAdset && (
              <div className="mt-3 rounded-lg border border-dark-border/50 bg-dark-bg3/40 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px]">
                <span className={`px-2 py-1 rounded-md border font-bold ${statusClass(selectedAdset.effective_status)}`}>
                  {selectedAdset.effective_status}
                </span>
                <span className="text-dark-text3">Campaign:</span>
                <span className="text-dark-text2 font-semibold">{selectedCampaign?.name || selectedAdset.campaign_id}</span>
                <span className="text-dark-text3">Platforms:</span>
                <span className="text-dark-text2 font-semibold">
                  {(selectedAdset.publisher_platforms || []).join(", ") || "Ad set default"}
                </span>
              </div>
            )}
            {selectedProduct && (
              <div className="mt-3 rounded-lg border border-indigo-500/20 bg-indigo-500/5 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-dark-text3">Product:</span>
                <span className="text-dark-text2 font-semibold">{selectedProduct.style_number}</span>
                {selectedProduct.vendor && (
                  <>
                    <span className="text-dark-text3">Vendor:</span>
                    <span className="text-dark-text2 font-semibold">{selectedProduct.vendor}</span>
                  </>
                )}
                {selectedProduct.product_url && (
                  <a
                    href={selectedProduct.product_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200"
                  >
                    <ExternalLink size={11} />
                    Product URL
                  </a>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div>
                <div className="text-[10px] uppercase tracking-widest font-extrabold text-indigo-300">Local Media</div>
                <div className="text-[11px] text-dark-text3 mt-0.5">Uses existing media library and ad local files.</div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={mediaInputRef}
                  type="file"
                  accept="image/*,video/*"
                  className="hidden"
                  onChange={(event) => uploadLocalMedia(event.target.files?.[0])}
                />
                <button
                  onClick={() => mediaInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-200 hover:border-indigo-400/60"
                >
                  <Upload size={12} />
                  Browse Local
                </button>
                <button
                  onClick={() => refetchMedia()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-1.5 text-[11px] text-dark-text2 hover:text-dark-text"
                 aria-busy={mediaFetching} disabled={mediaFetching}>
                  <RefreshCw size={12} />
                   {mediaFetching ? "Refreshing…" : "Refresh"} </button>
              </div>
            </div>
            {(mediaUploadStatus || mediaUploadError) && (
              <div
                className={`mb-3 rounded-lg border px-3 py-2 text-[11px] ${
                  mediaUploadError
                    ? "border-red-500/20 bg-red-500/10 text-red-300"
                    : "border-emerald-500/20 bg-emerald-500/10 text-emerald-300"
                }`}
              >
                {mediaUploadError || mediaUploadStatus}
              </div>
            )}
            {<PageLoadingBoundary compact loading={!!(mediaLoading)} skeleton={<BodySkeleton name="local media" kind="media" rows={3} />}>{mediaLoading ? null : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-[320px] overflow-auto pr-1">
                {media.map((item) => {
                  const Icon = item.media_type === "video" ? Video : ImageIcon;
                  return (
                    <div
                      key={`${item.source}-${item.id}`}
                      className={`rounded-lg border p-2 transition-colors ${
                        selectedMedia?.id === item.id && selectedMedia?.source === item.source
                          ? "border-indigo-400 bg-indigo-500/10"
                          : "border-dark-border bg-dark-bg3/40"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setSelectedMedia(item)}
                          className="w-14 h-14 rounded-md border border-dark-border bg-dark-bg overflow-hidden shrink-0"
                        >
                          {item.media_type === "image" ? (
                            <img src={getMediaUrl(item.file_path)} alt={item.file_name} className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-blue-300 bg-blue-500/10">
                              <Video size={18} />
                            </div>
                          )}
                        </button>
                        <button onClick={() => setSelectedMedia(item)} className="min-w-0 flex-1 text-left">
                          <div className="text-xs font-bold text-dark-text truncate">{item.file_name}</div>
                          <div className="flex items-center gap-1.5 mt-1 text-[9px] text-dark-text3">
                            <Icon size={10} />
                            <span>{item.media_type}</span>
                            <span>{item.source_label}</span>
                          </div>
                        </button>
                        <button
                          onClick={() => setPreviewMedia(item)}
                          className="w-8 h-8 rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 hover:text-indigo-300"
                          title="Preview"
                        >
                          <Eye size={14} className="mx-auto" />
                        </button>
                        <button
                          onClick={() => deleteLocalMedia(item)}
                          disabled={deletingMediaKey === `${item.source}-${item.id}`}
                          className="w-8 h-8 rounded-lg border border-red-500/20 bg-red-500/10 text-red-300 hover:border-red-400/50 disabled:opacity-60 disabled:cursor-not-allowed"
                          title="Delete media"
                         aria-busy={deletingMediaKey === `${item.source}-${item.id}`}>
                          {(
                            <Trash2 size={14} className="mx-auto" />
                          )}
                        {deletingMediaKey === `${item.source}-${item.id}` && <span className="sr-only">Working…</span>}</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}</PageLoadingBoundary>}
          </div>
        </div>

        <aside className="rounded-xl border border-dark-border bg-dark-bg2/50 p-4 h-max sticky top-4">
          <div className="text-[10px] uppercase tracking-widest font-extrabold text-indigo-300 mb-3">Ad Details</div>
          <div className="space-y-3">
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-semibold text-dark-text3">Ad Name</span>
              <input
                value={adName}
                onChange={(event) => setAdName(event.target.value)}
                className="input-field w-full text-xs"
                placeholder="New paid ad name..."
              />
            </label>
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-semibold text-dark-text3">Destination URL</span>
              <input
                value={destinationUrl}
                onChange={(event) => setDestinationUrl(event.target.value)}
                className="input-field w-full text-xs"
                placeholder="https://..."
              />
            </label>
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-semibold text-dark-text3">Caption / Primary Text</span>
              <textarea
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
                className="input-field w-full min-h-[140px] text-xs resize-none"
                placeholder="Write ad copy..."
              />
            </label>

            <button
              onClick={submit}
              disabled={!canCreate}
              className="btn-primary w-full justify-center disabled:opacity-50 disabled:cursor-not-allowed"
             aria-busy={createState.isLoading}>
              {<Megaphone size={13} />}
               {createState.isLoading ? "Creating…" : "Create Paused Ad"} </button>
          </div>

          {createState.isSuccess && (
            <div className="mt-4 rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-xs">
              <div className="flex items-center gap-2 text-emerald-300 font-bold">
                <CheckCircle2 size={14} />
                {activateState.isSuccess ? "Paid ad is active" : "Paid ad created as paused"}
              </div>
              <div className="mt-2 space-y-1 text-[11px] text-dark-text3">
                <div>Ad ID: <span className="text-dark-text2 font-mono">{createState.data?.ad_id}</span></div>
                <div>Creative ID: <span className="text-dark-text2 font-mono">{createState.data?.creative_id}</span></div>
              </div>
              {!activateState.isSuccess && (
                <button
                  onClick={activateCreatedAd}
                  disabled={activateState.isLoading}
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3 py-2 text-[11px] font-bold text-emerald-200 hover:border-emerald-400/70 disabled:opacity-60 disabled:cursor-not-allowed"
                 aria-busy={activateState.isLoading}>
                  {<PlayCircle size={13} />}
                   {activateState.isLoading ? "Working…" : "Activate Ad"} </button>
              )}
              {activateState.isError && (
                <div className="mt-3 rounded-lg border border-red-500/20 bg-red-500/10 p-2 text-[11px] text-red-300">
                  {(activateState.error as any)?.data?.detail || "Failed to activate ad."}
                </div>
              )}
            </div>
          )}

          {createState.isError && (
            <div className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-[11px] text-red-300">
              {(createState.error as any)?.data?.detail || "Failed to create paid ad."}
            </div>
          )}

          {destinationUrl && (
            <a
              href={destinationUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 text-[11px] text-indigo-300 hover:text-indigo-200"
            >
              <ExternalLink size={12} />
              Open destination
            </a>
          )}
        </aside>
      </div>

      {previewMedia && (
        <PreviewLightbox
          url={getMediaUrl(previewMedia.file_path)}
          filename={previewMedia.file_name}
          onClose={() => setPreviewMedia(null)}
        />
      )}
    </div>
  );
}
