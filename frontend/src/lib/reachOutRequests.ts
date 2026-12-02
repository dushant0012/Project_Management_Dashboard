/** Keep the timestamp/key stable when the same form is retried after a lost response. */
export class ReachOutRetry {
  private draft: string | null = null;
  private value: { request_id: string; occurred_at: string } | null = null;

  forDraft(draft: string, timestamp: () => string, newId = () => crypto.randomUUID()) {
    if (draft !== this.draft || !this.value) {
      this.draft = draft;
      this.value = { request_id: newId(), occurred_at: timestamp() };
    }
    return this.value;
  }

  clear() { this.draft = null; this.value = null; }
}

/** Aborting also invalidates late responses from transports that ignore abort. */
export class LatestReachOutRequest {
  private current: AbortController | null = null;
  start() {
    this.cancel();
    const controller = new AbortController();
    this.current = controller;
    return { signal: controller.signal, isCurrent: () => this.current === controller && !controller.signal.aborted };
  }
  cancel() { this.current?.abort(); this.current = null; }
}
