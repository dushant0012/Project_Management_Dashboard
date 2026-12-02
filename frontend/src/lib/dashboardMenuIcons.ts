import {
  BadgePercent, BarChart2, Bot, ClipboardList, Clock, FileText, FlaskConical, Folder, Handshake, Headphones,
  Image, Layers, LayoutDashboard, LayoutTemplate, ListChecks, Mail, Megaphone, Monitor,
  Package, PackageCheck, PackageSearch, PackageX, Palette, RefreshCw, RotateCcw, Ruler, Search, Settings,
  Share2, Shield, ShieldAlert, ShoppingBag, Star, Store,
  Trello, Truck, Users, Zap, PhoneMissed, TrendingUp,
  type LucideIcon,
} from "lucide-react";

const icons: Record<string, LucideIcon> = {
  BadgePercent, BarChart2, Bot, ClipboardList, Clock, FileText, FlaskConical, Folder, Handshake, Headphones,
  Image, Layers, LayoutDashboard, LayoutTemplate, ListChecks, Mail, Megaphone, Monitor,
  Package, PackageCheck, PackageSearch, PackageX, Palette, RefreshCw, RotateCcw, Ruler, Search, Settings,
  Share2, Shield, ShieldAlert, ShoppingBag, Star, Store,
  Trello, Truck, Users, Zap, PhoneMissed, TrendingUp,
};

export function dashboardIcon(name: string): LucideIcon {
  return icons[name] || LayoutDashboard;
}
