import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

type ImageAnchor = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
export type ImagePeek = { src: string; anchor: ImageAnchor };
export type CustomerImage = { src: string; title: string };

export function imagePeekPosition(anchor: ImageAnchor, viewport: { width: number; height: number }) {
  const gutter = Math.min(8, viewport.width / 2, viewport.height / 2);
  const size = Math.max(0, Math.min(240, viewport.width - gutter * 2, viewport.height - gutter * 2));
  const preferredLeft = anchor.right + 12 + size <= viewport.width - gutter
    ? anchor.right + 12 : anchor.left - 12 - size;
  return {
    size,
    left: Math.max(gutter, Math.min(preferredLeft, viewport.width - size - gutter)),
    top: Math.max(gutter, Math.min((anchor.top + anchor.bottom - size) / 2, viewport.height - size - gutter)),
  };
}

/** Body portals share the customer/draft dialogs' stacking context. */
export function CustomerImageOverlays({ preview, image, onClosePreview, onCloseImage, thumbUrl }: {
  preview: ImagePeek | null;
  image: CustomerImage | null;
  onClosePreview: () => void;
  onCloseImage: () => void;
  thumbUrl: (url: string, cssPx: number) => string;
}) {
  const closeButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!preview) return;
    // A scrolled thumbnail no longer has the captured viewport coordinates.
    window.addEventListener("scroll", onClosePreview, true);
    window.addEventListener("resize", onClosePreview);
    return () => {
      window.removeEventListener("scroll", onClosePreview, true);
      window.removeEventListener("resize", onClosePreview);
    };
  }, [preview, onClosePreview]);

  useEffect(() => {
    if (!image) return;
    const previousFocus = document.activeElement;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCloseImage();
      } else if (event.key === "Tab") {
        // Close is the only interactive control in this image dialog.
        event.preventDefault();
        closeButton.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [image, onCloseImage]);

  if (typeof document === "undefined") return null;
  const position = preview ? imagePeekPosition(preview.anchor, { width: window.innerWidth, height: window.innerHeight }) : null;

  return createPortal(<>
    {preview && position && !image && (
      <div
        aria-hidden="true"
        className="pointer-events-none fixed z-[220] rounded-md border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl shadow-black/50"
        style={{ left: position.left, top: position.top, width: position.size, height: position.size }}
      >
        <img src={thumbUrl(preview.src, position.size)} alt="" className="h-full w-full rounded object-contain" />
      </div>
    )}
    {image && (
      <div
        className="fixed inset-y-0 z-[210] flex flex-col items-center justify-center gap-3 bg-slate-950/85 p-6"
        style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
        onClick={onCloseImage}
        role="dialog"
        aria-modal="true"
        aria-label={image.title}
      >
        <img src={image.src} alt={image.title} onClick={event => event.stopPropagation()}
          className="min-h-0 max-h-[80vh] max-w-full rounded-md object-contain shadow-2xl shadow-black/60" />
        {/* Opaque semantic surfaces keep captions readable in both themes. */}
        <div className="flex min-w-0 max-w-full shrink-0 items-center gap-2" onClick={event => event.stopPropagation()}>
          <span className="min-w-0 max-w-3xl whitespace-normal break-words rounded-md border border-dark-border bg-dark-bg2 px-3 py-2 text-center text-sm font-semibold leading-5 text-dark-text shadow-lg">{image.title}</span>
          <button ref={closeButton} type="button" onClick={onCloseImage} aria-label="Close image"
            className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text shadow-lg transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dark-accent">
            <X size={15} />
          </button>
        </div>
      </div>
    )}
  </>, document.body);
}
