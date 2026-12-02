export interface AccessVersions {
  access: number;
  directory: number;
  menu: number;
  reach_outs?: number;
  audit?: number;
}

export type AccessUpdate = { type: "versions"; versions: AccessVersions } | { type: "session-ended" };

/** Decode only the two event types exposed by the authenticated access stream. */
export function parseAccessUpdate(block: string): AccessUpdate | null {
  let event = "";
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (event === "session-ended") return { type: "session-ended" };
  if (event !== "versions") return null;
  try {
    const value = JSON.parse(data.join("\n")) as AccessVersions;
    if (!value || ![value.access, value.directory, value.menu].every(version => Number.isSafeInteger(version) && version >= 0)) return null;
    if (value.reach_outs !== undefined && (!Number.isSafeInteger(value.reach_outs) || value.reach_outs < 0)) return null;
    if (value.audit !== undefined && (!Number.isSafeInteger(value.audit) || value.audit < 0)) return null;
    return { type: "versions", versions: { access: value.access, directory: value.directory, menu: value.menu, ...(value.reach_outs === undefined ? {} : { reach_outs: value.reach_outs }), ...(value.audit === undefined ? {} : { audit: value.audit }) } };
  } catch { return null; }
}

/**
 * One authenticated stream for all of this browser's tabs. Each open stream holds one of the
 * browser's ~6 connections to the dashboard's host, so with a stream per tab six open tabs left
 * no connection for anything else and pages sat on their skeletons. One tab (holding a Web Lock)
 * keeps the stream and passes every event to the others over a BroadcastChannel; when that tab
 * closes the lock frees and another tab takes over. Without Web Locks it falls back to one per tab.
 */
export function subscribeAccessUpdates({ token, onUpdate }: {
  token: string;
  onUpdate: (event: AccessUpdate) => void;
}): () => void {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks || typeof BroadcastChannel === "undefined") return openAccessStream({ token, onUpdate });
  // Tabs signed in as someone else get their own lock and channel.
  let hash = 5381;
  for (let i = 0; i < token.length; i += 1) hash = ((hash * 33) ^ token.charCodeAt(i)) >>> 0;
  const key = `tdo-access-updates:${hash.toString(36)}`;
  const channel = new BroadcastChannel(key);
  const waiting = new AbortController();
  let stopped = false;
  let closeStream: (() => void) | null = null;
  let release: (() => void) | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    waiting.abort();
    closeStream?.();
    release?.();
    channel.close();
  };
  const deliver = (event: AccessUpdate) => {
    if (stopped) return;
    onUpdate(event);
    if (event.type === "session-ended") stop();
  };
  channel.onmessage = (message: MessageEvent<AccessUpdate>) => deliver(message.data);
  void locks.request(key, { signal: waiting.signal }, () => new Promise<void>((resolve) => {
    if (stopped) { resolve(); return; }
    release = resolve;
    closeStream = openAccessStream({ token, onUpdate: (event) => {
      try { channel.postMessage(event); } catch { /* channel already closed */ }
      deliver(event);
    } });
  })).catch(() => { /* stopped before this tab's turn */ });
  return stop;
}

/** The stream itself; reconnects do not reload the page. */
function openAccessStream({ token, onUpdate }: {
  token: string;
  onUpdate: (event: AccessUpdate) => void;
}): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = 1000;

  const connect = async () => {
    if (stopped) return;
    const connection = new AbortController();
    controller = connection;
    let lastData = Date.now();
    const idleTimer = setInterval(() => {
      if (Date.now() - lastData > 45000) connection.abort();
    }, 15000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch("/api/access-updates/stream", {
        headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
        cache: "no-store", signal: connection.signal,
      });
      if (stopped) return;
      if (response.status === 401 || response.status === 403) {
        stopped = true;
        onUpdate({ type: "session-ended" });
        return;
      }
      if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
        throw new Error("Access update stream unavailable");
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (!stopped) {
        const chunk = await reader.read();
        if (chunk.done || stopped) break;
        lastData = Date.now();
        pending += decoder.decode(chunk.value, { stream: true });
        if (pending.length > 65536) throw new Error("Access update event is too large");
        let separator: RegExpExecArray | null;
        while ((separator = /\r?\n\r?\n/.exec(pending))) {
          const block = pending.slice(0, separator.index);
          pending = pending.slice(separator.index + separator[0].length);
          const event = parseAccessUpdate(block);
          if (!event) continue;
          retryDelay = 1000;
          onUpdate(event);
          if (stopped || event.type === "session-ended") { stopped = true; break; }
        }
      }
    } catch {
      // Focus checks and the existing slow permission poll remain the fallback.
    } finally {
      clearInterval(idleTimer);
      connection.abort();
      try { await reader?.cancel(); } catch { /* connection already closed */ }
      reader?.releaseLock();
      if (!stopped) {
        retryTimer = setTimeout(() => { void connect(); }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 15000);
      }
    }
  };
  void connect();
  return () => {
    stopped = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    controller?.abort();
  };
}
