export type InputSaveState = {
  status: "pending" | "saving" | "saved" | "error";
  value: string;
  error?: string;
};

type PendingInput = {
  value: string;
  revision: number;
  savedRevision: number;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
};

type Options<Key extends string | number> = {
  write: (key: Key, value: string) => Promise<void>;
  onState: (key: Key, state: InputSaveState) => void;
  delayMs?: number;
};

/** One ordered writer per input key; newer drafts replace queued drafts. */
export class InputSaveQueue<Key extends string | number = number> {
  private readonly entries = new Map<Key, PendingInput>();
  private readonly options: Options<Key>;

  constructor(options: Options<Key>) {
    this.options = options;
  }

  enqueue(key: Key, value: string): void {
    const entry = this.entries.get(key) ?? { value, revision: 0, savedRevision: 0 };
    clearTimeout(entry.timer);
    entry.value = value;
    entry.revision += 1;
    this.entries.set(key, entry);
    this.options.onState(key, { status: "pending", value });
    entry.timer = setTimeout(() => {
      // The error is exposed through onState; keep the draft available for retry.
      void this.flush(key).catch(() => undefined);
    }, this.options.delayMs ?? 600);
  }

  pendingValue(key: Key): string | undefined {
    const entry = this.entries.get(key);
    return entry && entry.revision !== entry.savedRevision ? entry.value : undefined;
  }

  hasPending(): boolean {
    return [...this.entries.values()].some(entry => entry.revision !== entry.savedRevision);
  }

  async flush(key: Key): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    if (entry.running) return entry.running;
    if (entry.revision === entry.savedRevision) return;
    const running = this.writePending(key, entry);
    entry.running = running;
    try {
      await running;
    } finally {
      entry.running = undefined;
    }
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map(row => this.flush(row)));
  }

  private async writePending(key: Key, entry: PendingInput): Promise<void> {
    while (entry.savedRevision !== entry.revision) {
      const { value, revision } = entry;
      this.options.onState(key, { status: "saving", value });
      try {
        await this.options.write(key, value);
      } catch (cause) {
        clearTimeout(entry.timer);
        this.options.onState(key, {
          status: "error",
          value: entry.value,
          error: cause instanceof Error ? cause.message : "Unable to save this input. Please retry.",
        });
        throw cause;
      }
      entry.savedRevision = revision;
    }
    this.options.onState(key, { status: "saved", value: entry.value });
  }
}
