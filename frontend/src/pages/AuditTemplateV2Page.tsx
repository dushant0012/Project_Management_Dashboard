import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { LayoutTemplate, PanelTop, Megaphone, Search, Headset } from "lucide-react";
import { PageSkeleton } from "../v2/ui/Skeleton";
import { useV2Access } from "../v2/access/useV2Access";
import { AuditTemplate } from "../v2/templates/audit/AuditTemplate";
import { AuditPopupPanel } from "../v2/templates/audit/AuditPopupPanel";
import { AuditTopBlocksPanel } from "../v2/templates/audit/AuditTopBlocks";
import { auditTemplateSample } from "../v2/pages/auditTemplate";
import { seo } from "../v2/pages/seo";
import { customerService } from "../v2/pages/customerService";
import { ads } from "../v2/pages/ads";

const PANELS = [
  { slug: "template", label: "Template", config: auditTemplateSample, icon: LayoutTemplate },
  { slug: "popup", label: "Pop-up", config: auditTemplateSample, icon: PanelTop },
  { slug: "seo", label: "SEO", config: seo, icon: Search },
  { slug: "customer-service", label: "Customer Service", config: customerService, icon: Headset },
  { slug: "ads", label: "Ads", config: ads, icon: Megaphone },
] as const;
const TARGETS = ["seo", "customer-service", "ads"] as const;

/** The AI audit template: the Audit template's Board view in the AI master look, on sample rows and on SEO, Customer Service and Ads. */
export default function AuditTemplateV2Page() {
  const access = useV2Access();
  const [params, setParams] = useSearchParams();
  const available = PANELS.filter((p) => (p.slug === "template" || p.slug === "popup" ? TARGETS.some((t) => access.canOpen(t)) : access.canOpen(p.slug)));
  const selected = available.find((p) => p.slug === (params.get("panel") ?? "template")) ?? available[0];
  // The Pop-up panel opens straight into the pop-up, on a sample record.
  const opened = useRef(false);
  useEffect(() => {
    if (selected?.slug !== "popup") { opened.current = false; return; }
    if (!opened.current && !params.get("row")) { opened.current = true; setParams({ panel: "popup", row: "audit-sample-1" }); }
  }, [selected?.slug, params, setParams]);
  if (!access.ready) return <PageSkeleton />;
  if (access.failed) return <p className="p-6 text-red-500" role="alert">Could not load panel access. Refresh to retry.</p>;
  if (!selected) return <p className="p-6">You need access to SEO, Customer Service or Ads to open this workspace.</p>;
  const canEdit = selected.slug === "template" || selected.slug === "popup" ? TARGETS.some((t) => access.canEdit(t)) : access.canEdit(selected.slug);
  return (
    <AuditTemplate key={selected.slug} config={selected.config} canEdit={canEdit}
      nav={<nav className="v2-panel-nav" aria-label="AI audit template panels">
        {available.map((p) => (
          <button key={p.slug} type="button" aria-pressed={selected.slug === p.slug} onClick={() => setParams({ panel: p.slug })}>
            <p.icon size={16} aria-hidden="true" /><span>{p.label}</span>
          </button>
        ))}
      </nav>}
      tabsExtra={selected.slug === "template" ? <AuditTopBlocksPanel canEdit={TARGETS.some((t) => access.canEdit(t))} /> : undefined}
      panels={<>
      {selected.slug === "popup" && <AuditPopupPanel canEdit={TARGETS.some((t) => access.canEdit(t))} onPreview={() => setParams({ panel: "popup", row: "audit-sample-1" })} />}
    </>} />
  );
}

