export type GmcSyncStatus = {
  source: string;
  interval_hours: number;
  status: string;
  last_synced_at: string | null;
  next_sync_at: string | null;
  stale: boolean;
  last_error: string | null;
};

/** Poll DB metadata; reload records only when a new snapshot is published. */
export function createGmcSyncPoller(options: {
  readStatus: () => Promise<GmcSyncStatus>;
  onStatus: (status: GmcSyncStatus) => void;
  onSnapshotChange: () => Promise<void>;
  isVisible: () => boolean;
}) {
  let stopped = false;
  let pending = false;
  let loadedVersion: string | null = null;
  return {
    async check() {
      if (stopped || pending || !options.isVisible()) return;
      pending = true;
      try {
        const status = await options.readStatus();
        if (stopped) return;
        options.onStatus(status);
        if (status.last_synced_at && status.last_synced_at !== loadedVersion) {
          await options.onSnapshotChange();
          if (!stopped) loadedVersion = status.last_synced_at;
        }
      } catch {
        // Keep displayed data; the next tick retries metadata and failed refreshes.
      } finally {
        pending = false;
      }
    },
    stop() { stopped = true; },
  };
}
