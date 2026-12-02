/* Each board's icon and colour, picked from its dot in the left panel, after ClickUp's. */
import { useCallback, useRef, useState } from "react";
import {
  Activity, Archive, Award, BarChart3, Bell, Book, Bookmark, Bot, Box, Brain, Briefcase, Brush, Bug, Building2, Calendar, Camera, ChartPie, Check, ClipboardList, Clock, Cloud, Code, Coffee, Coins, Compass,
  Cpu, CreditCard, Crown, Database, Diamond, DollarSign, Download, Eye, Factory, FileText, Film, Flag, FlaskConical, Flame, Folder, Gift, Globe, GraduationCap, Hammer, Handshake, Hash, Headphones, Heart, Home,
  Image, Inbox, Key, Laptop, Layers, Leaf, Lightbulb, Link2, ListChecks, Lock, Mail, Map, Megaphone, MessageCircle, Mic, Monitor, Moon, Music, Newspaper, Package, Palette, PenTool, Phone, PieChart, Plane, Puzzle,
  Recycle, Rocket, Scissors, Search, Send, Settings, Share2, Shield, ShoppingBag, ShoppingCart, Smartphone, Sparkles, Star, Store, Sun, Tag, Target, Trophy, Truck, Tv, Umbrella, Users, Video, Wallet, Wrench, Zap,
  type LucideIcon,
} from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { useEscapeLayer } from "./escape";

const ICONS: Record<string, LucideIcon> = {
  Activity, Archive, Award, BarChart3, Bell, Book, Bookmark, Bot, Box, Brain, Briefcase, Brush, Bug, Building2, Calendar, Camera, ChartPie, Check, ClipboardList, Clock, Cloud, Code, Coffee, Coins, Compass,
  Cpu, CreditCard, Crown, Database, Diamond, DollarSign, Download, Eye, Factory, FileText, Film, Flag, FlaskConical, Flame, Folder, Gift, Globe, GraduationCap, Hammer, Handshake, Hash, Headphones, Heart, Home,
  Image, Inbox, Key, Laptop, Layers, Leaf, Lightbulb, Link2, ListChecks, Lock, Mail, Map, Megaphone, MessageCircle, Mic, Monitor, Moon, Music, Newspaper, Package, Palette, PenTool, Phone, PieChart, Plane, Puzzle,
  Recycle, Rocket, Scissors, Search, Send, Settings, Share2, Shield, ShoppingBag, ShoppingCart, Smartphone, Sparkles, Star, Store, Sun, Tag, Target, Trophy, Truck, Tv, Umbrella, Users, Video, Wallet, Wrench, Zap,
};
/** The one palette for boards, status columns and traffic lights. */
export const COLORS = ["#7B68EE", "#4466FF", "#579BFC", "#0AA5A0", "#00B884", "#FDAB3D", "#F25C62", "#E5484D", "#A25DDC", "#64748B"];
const spaced = (name: string) => name.replace(/([a-z])([A-Z0-9])/g, "$1 $2");

/** The palette as a row of round swatches; the chosen one is ringed. */
export function ColorSwatches({ value, onPick }: { value?: string | null; onPick: (color: string) => void }) {
  return (
    <div className="tm-bi-colors" role="group" aria-label="Colour">
      {COLORS.map((c) => {
        const on = c.toLowerCase() === (value ?? "").toLowerCase();
        return <button key={c} type="button" className={on ? "on" : ""} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={on} onClick={() => onPick(c)} />;
      })}
    </div>
  );
}

/** A coloured dot that opens the palette: a status column's or a traffic light's colour. */
export function ColorDot({ color, label, onPick, disabled }: { color: string; label: string; onPick: (color: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  return (
    <>
      <button ref={anchor} type="button" className="tm-cdot" style={{ ["--c" as string]: color }} disabled={disabled}
        aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}
        onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} />
      {open && (
        <AnchoredPopover anchorRef={anchor} width={280} onClose={close} className="tm-e tm-menu tm-bi">
          <ColorSwatches value={color} onPick={(c) => { onPick(c); close(); }} />
        </AnchoredPopover>
      )}
    </>
  );
}

/** A board's mark: its icon in its colour, or the plain dot. */
export function BoardGlyph({ icon, color, size = 15 }: { icon?: string | null; color: string; size?: number }) {
  const Icon = icon ? ICONS[icon] : undefined;
  return Icon ? <Icon size={size} style={{ color, flex: "none" }} aria-hidden /> : <span className="tm-sp-dot" style={{ background: color }} aria-hidden />;
}

export function BoardIconButton({ name, icon, color, onChange }: { name: string; icon?: string | null; color: string; onChange: (icon: string | null, color: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); setQuery(""); }, []);
  useEscapeLayer(close, open);
  const words = query.trim().toLowerCase();
  const shown = Object.keys(ICONS).filter((key) => spaced(key).toLowerCase().includes(words));
  return (
    <>
      <button ref={anchor} type="button" className="tm-bi-btn" aria-label={`Change icon of ${name}`} title="Change icon" aria-haspopup="dialog" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}><BoardGlyph icon={icon} color={color} /></button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={296} onClose={close} className="tm-e tm-menu tm-bi">
          <div className="tm-bi-head"><b>Icon</b><button type="button" className="tm-link" onClick={() => { onChange(null, null); close(); }}>Reset</button></div>
          <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder="Search..." aria-label="Search icons" value={query} onChange={(e) => setQuery(e.target.value)} />
          <ColorSwatches value={color} onPick={(c) => onChange(icon ?? null, c)} />
          <div className="tm-bi-grid">
            {shown.map((key) => {
              const Icon = ICONS[key];
              return <button key={key} type="button" className={key === icon ? "on" : ""} title={spaced(key)} aria-label={spaced(key)} aria-pressed={key === icon} onClick={() => { onChange(key, color); close(); }}><Icon size={17} aria-hidden /></button>;
            })}
          </div>
          {!shown.length && <p className="tm-muted px-2 py-3 text-center text-xs">No icon found</p>}
        </AnchoredPopover>
      )}
    </>
  );
}
