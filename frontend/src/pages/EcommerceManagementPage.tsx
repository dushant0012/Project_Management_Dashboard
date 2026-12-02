import { useLocation } from "react-router-dom";
import EcommerceGrid from "../components/ecommerce/EcommerceGrid";
import { ECOMMERCE_SECTION } from "../lib/ecommerce";

interface Props {
  auth: {
    user: { id?: number; name: string; role: string } | null;
    canEdit: (section: string) => boolean;
  };
}

/** Every Ecommerce Management dashboard — built-in or added from the sidebar "+"
    — lives at /ecommerce-management/d/<key> and is stored in the database. */
export default function EcommerceManagementPage({ auth }: Props) {
  const { pathname } = useLocation();
  const dashboardKey = decodeURIComponent(pathname.split("/ecommerce-management/d/")[1]?.split("/")[0] || "discounts");
  const canEdit = auth.user?.role === "admin" || auth.canEdit(ECOMMERCE_SECTION);
  return (
    <div className="h-full min-h-0 bg-dark-bg">
      <EcommerceGrid key={dashboardKey} dashboardKey={dashboardKey} canEdit={canEdit} />
    </div>
  );
}
