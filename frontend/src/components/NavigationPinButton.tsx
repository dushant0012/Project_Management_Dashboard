import { Pin } from "lucide-react";

export default function NavigationPinButton({ label, pinned, onClick, tabIndex }: {
  label: string; pinned: boolean; onClick: () => void; tabIndex?: number;
}) {
  return <button type="button" onClick={onClick} tabIndex={tabIndex}
    title={pinned ? "Unpin from top" : "Pin to top"}
    aria-label={`${pinned ? "Unpin" : "Pin"} ${label}`} aria-pressed={pinned}
    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${pinned ? "bg-dark-bg3 text-dark-text2 opacity-100" : "text-dark-text3 opacity-0 hover:bg-dark-bg3 hover:text-dark-text group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"}`}>
    <Pin size={11} className={pinned ? "fill-current" : ""} />
  </button>;
}
