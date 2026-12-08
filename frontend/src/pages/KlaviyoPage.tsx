// Email / Klaviyo dashboard → the new Email Marketing page (/v2/email-marketing): same AI master template, pop-up and data (backend/v2/sources/email_marketing.py).
import { MasterTemplate } from "../v2/templates/master/MasterTemplate";
import { emailMarketing } from "../v2/pages/emailMarketing";

export default function KlaviyoPage({ canEdit = false }: { canEdit?: boolean }) {
  return <MasterTemplate config={emailMarketing} canEdit={canEdit} />;
}
