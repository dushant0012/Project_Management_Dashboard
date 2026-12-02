import { createContext, useContext, type ComponentProps, type ReactNode } from "react";

/** Workspaces supply a review only when the page renders its own title. */
export const PanelTitleApprovalContext = createContext<ReactNode>(null);

export function PanelTitle(props: ComponentProps<"h1">) {
  const approval = useContext(PanelTitleApprovalContext);
  const heading = <h1 {...props} />;
  if (!approval) return heading;
  return <div className={`panel-title-row flex flex-wrap items-center gap-3 ${props.className?.includes("max-lg:hidden") ? "max-lg:hidden" : ""}`}>
    {heading}
    <div className="relative shrink-0 text-left text-xs font-normal tracking-normal normal-case">{approval}</div>
  </div>;
}
