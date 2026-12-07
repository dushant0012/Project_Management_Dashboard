import { PopupApproval } from "../products/PanelApproval";
import type { ReactNode } from "react";
import "../task_management/template.css";
import "../products/productPopup.css";

/** Shared Collection-style header: navigation/actions, identity/status, then tabs. */
export function PopupHeader({ navigation, crumbs, actions, kind, title, status, image, subtitle, review = { kind: "detail", label: "Details" } }: {
  navigation?: ReactNode; crumbs?: ReactNode; actions?: ReactNode; kind?: ReactNode;
  title: ReactNode; status?: ReactNode; image?: ReactNode; subtitle?: ReactNode;
  /** Review is independent of a record's operational status badge. */
  review?: { kind: string; label: string } | null;
}) {
  return <header className="tm-e product-popup-header dashboard-popup-header shrink-0">
    <div className="tm-mh">
      <div className="popup-header-context">
        {navigation && <div className="product-popup-navigation">{navigation}</div>}
        <div className="tm-crumbs">{crumbs}</div>
      </div>
      <div data-popup-actions className="product-popup-actions popup-header-actions">{actions}</div>
    </div>
    <div className="tm-ttop">
      {kind && <div className="popup-header-kind">{kind}</div>}
      {image && <span className="product-popup-image">{image}</span>}
      <div className="popup-header-title">{title}</div>
      <div className="popup-header-status">{review && <PopupApproval kind={review.kind} label={review.label} />}{status}</div>
    </div>
    {subtitle && <div className="popup-header-subtitle">{subtitle}</div>}
  </header>;
}
