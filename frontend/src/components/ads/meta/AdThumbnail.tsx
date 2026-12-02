import { Image as ImageIcon } from "lucide-react";

export default function AdThumbnail({ src }: { src?: string | null }) {
  return <span data-ad-thumbnail aria-hidden="true" className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded border border-dark-border bg-dark-bg3 text-dark-text3">
    <ImageIcon size={16} />
    {src && <img key={src} src={src} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} className="absolute inset-0 h-full w-full bg-dark-bg2 object-cover" />}
  </span>;
}
