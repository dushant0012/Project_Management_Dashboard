import { OrderFilterDisplayContext } from "../../lib/orderFilterDisplay";
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Keep controls inside their original page/provider tree, while displaying
// them in the Orders header. This preserves permissions and saved settings.
export const OrdersToolbarContext = createContext<{ target: HTMLDivElement | null; metaTarget?: HTMLDivElement | null; productLayout?: boolean; actionsTarget?: HTMLDivElement | null } | null>(null);

export function OrdersToolbar({ children }: { children: ReactNode }) {
  const toolbar = useContext(OrdersToolbarContext);
  return toolbar ? (toolbar.target ? createPortal(children, toolbar.target) : null) : <div className="tdo-filter-bar tdo-header-controls">{children}</div>;
}

export function OrdersPageTitle({ children }: { children: ReactNode }) {
  return useContext(OrdersToolbarContext) ? null : <>{children}</>;
}

/** Extra light pills under the tab title (e.g. the data source). Outside a workspace they render in place. */
export function OrdersPageMeta({ children }: { children: ReactNode }) {
  const toolbar = useContext(OrdersToolbarContext);
  return toolbar ? (toolbar.metaTarget ? createPortal(children, toolbar.metaTarget) : null) : <>{children}</>;
}

/** Keep search and filters next to their table, below the summary cards. */
export function OrdersFilters({ children, target }: { children: ReactNode; target?: HTMLElement | null }) {
  const toolbar = useContext(OrdersToolbarContext);
  const row = toolbar?.productLayout ? <div className="orders-filters mb-2 flex w-full flex-wrap items-center justify-start gap-2" aria-label="Order filters">{children}</div> : <>{children}</>;
  const content = <OrderFilterDisplayContext.Provider value={Boolean(toolbar?.productLayout)}>{row}</OrderFilterDisplayContext.Provider>;
  return target ? createPortal(content, target) : content;
}
export function OrdersActions({ children }: { children: ReactNode }) {
  const toolbar = useContext(OrdersToolbarContext);
  return toolbar?.productLayout ? (toolbar.actionsTarget ? createPortal(children, toolbar.actionsTarget) : null) : <>{children}</>;
}
