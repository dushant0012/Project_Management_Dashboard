import { useEffect, useRef, useState } from "react";
import { Film } from "lucide-react";

let activeStyleHubPlayer: HTMLVideoElement | null = null;

/** Only the selected asset on the active media tab may attach a video source. */
export function StyleHubVideo({ src, active, poster, onLoadedMetadata, className }: {
  src: string;
  active: boolean;
  poster?: string | null;
  onLoadedMetadata?: (event: React.SyntheticEvent<HTMLVideoElement, Event>) => void;
  className?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const enabled = active && visible;
  useEffect(() => {
    const element = video.current;
    if (!element || !enabled) return;
    element.src = src;
    element.muted = true;
    void element.play().catch(() => {
      // The autoplay attribute retries as the media becomes ready. Keeping this
      // rejection handled avoids a console error on slower connections.
    });
    return () => {
      element.pause();
      if (activeStyleHubPlayer === element) activeStyleHubPlayer = null;
      element.removeAttribute("src");
      element.load();
    };
  }, [src, enabled]);
  if (!enabled) return <span className="grid min-h-24 place-items-center text-slate-400"><Film size={32} /></span>;
  return <video
    ref={video}
    controls
    autoPlay
    muted
    playsInline
    preload="metadata"
    poster={poster || undefined}
    onLoadedMetadata={onLoadedMetadata}
    data-stylehub-player
    onPlay={(event) => {
      if (activeStyleHubPlayer && activeStyleHubPlayer !== event.currentTarget) activeStyleHubPlayer.pause();
      activeStyleHubPlayer = event.currentTarget;
    }}
    onPause={(event) => { if (activeStyleHubPlayer === event.currentTarget) activeStyleHubPlayer = null; }}
    onEnded={(event) => { if (activeStyleHubPlayer === event.currentTarget) activeStyleHubPlayer = null; }}
    className={className}
  />;
}

/** A lightweight, non-interactive first-frame preview for media library tiles. */
export function StyleHubVideoThumbnail({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="grid h-full w-full place-items-center bg-slate-900 text-slate-400"><Film size={18} /></span>;
  return (
    <span className="relative block h-full w-full">
      <video
        src={src}
        muted
        playsInline
        preload="metadata"
        aria-label={alt}
        tabIndex={-1}
        onError={() => setFailed(true)}
        className={className}
      />
      <span aria-hidden="true" className="absolute bottom-1 right-1 grid h-5 w-5 place-items-center rounded bg-black/65 text-white">
        <Film size={12} />
      </span>
    </span>
  );
}
