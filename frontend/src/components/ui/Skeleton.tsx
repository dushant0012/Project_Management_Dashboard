import React from "react";
import { RefreshCw } from "lucide-react";
import "./PageSkeleton.css";

/**
 * Skeleton loading placeholders — shows layout while data loads.
 * Matches company dark theme exactly.
 * Use instead of full-page spinners so users see structure immediately.
 */

interface SkeletonProps {
  className?: string
  style?: React.CSSProperties
}

/** Single static skeleton block (no shimmer sweep). */
export function Skeleton({ className = "", style }: SkeletonProps) {
  return (
    <div
      className={`tdo-skeleton-surface rounded-lg bg-dark-bg3/60 ${className}`}
      style={style}
    />
  )
}

/** KPI stat card skeleton — matches the small stat card layout */
export function StatCardSkeleton() {
  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4 space-y-2">
      <Skeleton className="h-3 w-20" />
      <Skeleton className="h-7 w-16" />
      <Skeleton className="h-2.5 w-24" />
    </div>
  )
}

/** Row of N stat card skeletons */
export function StatRowSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className={`grid grid-cols-${count} gap-4`}>
      {Array.from({ length: count }).map((_, i) => (
        <StatCardSkeleton key={i} />
      ))}
    </div>
  )
}

/** Chart area skeleton */
export function ChartSkeleton({ height = 200 }: { height?: number }) {
  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4">
      <Skeleton className="h-3.5 w-32 mb-4" />
      <Skeleton style={{ height }} />
    </div>
  )
}

/** Table skeleton — shows column headers + N ghost rows */
export function TableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden">
      {/* Header */}
      <div className="flex gap-4 px-4 py-3 border-b border-dark-border bg-dark-bg3/30">
        {Array.from({ length: cols }).map((_, i) => (
          <Skeleton key={i} className="h-3 flex-1" />
        ))}
      </div>
      {/* Rows */}
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex gap-4 px-4 py-3 border-b border-dark-border/50"
        >
          {Array.from({ length: cols }).map((_, j) => (
            <Skeleton key={j} className="h-3 flex-1" style={{ opacity: 1 - i * 0.1 }} />
          ))}
        </div>
      ))}
    </div>
  )
}

/** Full section skeleton — title + stat row + chart */
export function SectionSkeleton({ stats = 4, showChart = true }: { stats?: number; showChart?: boolean }) {
  return (
    <div className="space-y-4">
      <StatRowSkeleton count={stats} />
      {showChart && <ChartSkeleton />}
    </div>
  )
}

/** Inline loading indicator for partial refreshes — small and unobtrusive */
export function InlineLoader({ label = "Updating..." }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="flex items-center gap-2 text-xs text-dark-text3 py-1">
      <RefreshCw size={12} aria-hidden="true" />
      {label}
    </div>
  )
}
