// SEO dashboard → the new SEO page (/v2/seo): same AI audit template, pop-up and data (backend/v2/sources/seo.py).
import { AuditTemplate } from "../v2/templates/audit/AuditTemplate";
import { seo } from "../v2/pages/seo";

export default function SEOPage({ canEdit = false }: { canEdit?: boolean }) {
  return <AuditTemplate config={seo} canEdit={canEdit} />;
}
