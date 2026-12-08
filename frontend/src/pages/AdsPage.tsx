// Ads dashboard → the new Ads page (/v2/ads): same AI audit template, pop-up and data (backend/v2/sources/ads.py).
import { AuditTemplate } from "../v2/templates/audit/AuditTemplate";
import { ads } from "../v2/pages/ads";

export default function AdsPage({ canEdit = false }: { canEdit?: boolean }) {
  return <AuditTemplate config={ads} canEdit={canEdit} />;
}
