import { channelName } from "./metaSource.ts";

export function attachPlacements(ad: any, byAd: Record<string, any[]> | undefined, loading: boolean) {
  const placements = byAd?.[String(ad.id)] ?? ad.placements ?? [];
  return { ...ad, placements, _placementsLoading: loading && placements.length === 0 };
}

export function aggregatePlacements(ads: any[]) {
  const groups = new Map<string, any>();
  for (const ad of ads) {
    for (const placement of ad.placements ?? []) {
      const key = `${placement.channel}|${placement.position}`;
      const group = groups.get(key) ?? { channel: placement.channel, position: placement.position, spend: 0 };
      group.spend += Number(placement.spend || 0);
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort((a, b) => b.spend - a.spend);
}

export function placementLabel(channel: string, position: string): string {
  const prefix = `${channel}_`;
  const rest = position.startsWith(prefix) ? position.slice(prefix.length) : position;
  return `${channelName(channel)} · ${channelName(rest)}`;
}

export function splitPlacements<T extends { spend?: number }>(placements: T[]): { active: T[]; idle: T[] } {
  const active = placements.filter(p => (p.spend ?? 0) > 0);
  return { active, idle: placements.filter(p => !((p.spend ?? 0) > 0)) };
}
