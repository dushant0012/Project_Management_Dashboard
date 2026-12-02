import { useCallback, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { useEscapeLayer } from "../task_management/escape";
import { PILL_TONES } from "./shared";

interface Site { siteUrl: string; permissionLevel: string }

const host = (url: string) => url.replace(/^sc-domain:|^https?:\/\/|\/$/g, "").replace(/^www\./, "");
const kind = (url: string) => (url.startsWith("sc-domain:") ? "Domain" : "URL prefix");
const tone = (url: string) => PILL_TONES[[...host(url)].reduce((a, c) => a + c.charCodeAt(0), 0) % PILL_TONES.length];

function Monogram({ url, size = 28 }: { url: string; size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-md text-[12px] font-semibold uppercase"
      style={{ width: size, height: size, color: tone(url), background: `color-mix(in srgb, ${tone(url)} 14%, transparent)` }}>
      {host(url)[0]}
    </span>
  );
}

/** Search Console property picker in the Task Management menu style (tm-menu + search). */
export default function PropertySwitcher({ value, sites, onPick }: { value: string; sites: Site[]; onPick: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); setQ(""); }, []);
  useEscapeLayer(close, open);
  const list = sites.filter(s => host(s.siteUrl).includes(q.trim().toLowerCase()));

  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen(v => !v)} aria-haspopup="listbox" aria-expanded={open}
        aria-label={`Property: ${host(value)}`}
        className={`flex h-10 max-w-[280px] shrink-0 cursor-pointer items-center gap-2.5 rounded-md border bg-dark-bg2 py-1 pl-1.5 pr-2.5 text-left transition-colors duration-150 hover:bg-dark-bg3 ${open ? "border-dark-accent" : "border-dark-border"}`}>
        <Monogram url={value} />
        <span className="hidden min-w-0 leading-tight sm:block">
          <span className="block truncate text-[13px] font-semibold text-dark-text">{host(value)}</span>
          <span className="block text-[11px] text-dark-text3">{kind(value)} property</span>
        </span>
        <ChevronDown size={14} className={`ml-1 text-dark-text3 transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={300} align="start" onClose={close} className="tm-e tm-menu">
          <div className="lbl">Search Console properties</div>
          <label className="mb-1 flex h-8 items-center gap-2 rounded-md border border-dark-border px-2.5 text-[13px] text-dark-text3 focus-within:border-dark-accent">
            <Search size={13} />
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Find a property"
              className="min-w-0 flex-1 bg-transparent text-dark-text outline-none placeholder:text-dark-text3" />
          </label>
          <div role="listbox" aria-label="Properties" className="tm-menu-list">
            {list.map(s => (
              <button key={s.siteUrl} type="button" role="option" aria-selected={s.siteUrl === value}
                onClick={() => { close(); if (s.siteUrl !== value) onPick(s.siteUrl); }}>
                <Monogram url={s.siteUrl} size={26} />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate font-medium">{host(s.siteUrl)}</span>
                  <span className="block text-[11px] text-dark-text3">{kind(s.siteUrl)}</span>
                </span>
                {s.siteUrl === value && <Check size={14} className="text-dark-accent" />}
              </button>
            ))}
            {!list.length && <div className="px-2.5 py-3 text-[13px] text-dark-text3">No property matches “{q}”</div>}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}
