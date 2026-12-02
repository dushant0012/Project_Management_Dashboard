export type SyncStoreMessage = {
  status: "synced" | "failed" | "missing" | "pending";
  text: string;
};

type StoreResult = {
  store: string;
  status: SyncStoreMessage["status"];
  fields?: string[];
  message?: string;
};

const FIELD_NAMES: Record<string, string> = {
  retail: "Price",
  wholesale: "Price",
  google_label: "Google Label",
  tags: "Tags",
};

function googleLabelName(value: unknown): string {
  const raw = String(value ?? "");
  const match = raw.match(/^__(?:google_label_change|cleared_google_label)__:(custom_label_\d+)(?::|$)/);
  const index = match?.[1]?.match(/\d+$/)?.[0] || "0";
  return `Google Label ${index}`;
}

function storeName(store: string): string {
  return ({ tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM", faire: "Faire", faire_im: "Faire IM" } as Record<string, string>)[store.toLowerCase()] || store.toUpperCase();
}

function changedValue(field: string, value: unknown): string {
  if (field === "retail" || field === "wholesale") {
    const amount = Number(String(value).replace(/[$,]/g, ""));
    return Number.isFinite(amount) ? `$${amount.toFixed(2)}` : String(value);
  }
  if (field === "google_label" && String(value) === "") return "cleared";
  if (Array.isArray(value)) return value.join(", ") || "cleared";
  return String(value);
}

export function friendlySyncError(message: string): string {
  const raw = message.trim();
  if (!raw) return "The store could not complete this update. Please try again.";

  let text = raw;
  try {
    const jsonStart = Math.min(
      ...[raw.indexOf("["), raw.indexOf("{")].filter(index => index >= 0),
    );
    const parsed = JSON.parse(jsonStart >= 0 ? raw.slice(jsonStart) : raw);
    const messages: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === "string" && value.trim()) messages.push(value.trim());
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        ["message", "error", "errors", "detail"].forEach(key => {
          if (record[key] !== undefined) collect(record[key]);
        });
      }
    };
    collect(parsed);
    text = messages[0] || "";
  } catch {
    // Keep handling plain-text errors below.
  }

  const parsedMessage = text !== raw ? text.trim() : "";
  const normalized = (parsedMessage || raw).toLowerCase();
  if (/owner(?:id|\s+id)?[^a-z]+does not exist|owner does not exist/.test(normalized)) {
    return "The store rejected this update because the selected owner no longer exists. Please choose a valid owner and try again.";
  }
  if (/permission|access denied|unauthorized|forbidden/.test(normalized)) {
    return "The store did not allow this update. Please check the store connection and permissions.";
  }
  if (/metafield|graphql|usererror|invalid.*field|field.*invalid/.test(normalized)) {
    return parsedMessage
      ? `Dashboard data was saved, but the store rejected the update: ${parsedMessage}`
      : "Dashboard data was saved, but the store could not save this update. Please refresh the product and try again.";
  }
  if (/conflict|409|already exists|changed since/.test(normalized)) {
    return "The product changed in the store. Please refresh the product and try again.";
  }
  if (/not found|404|missing product/.test(normalized)) {
    return "This product could not be found in the store. Please check its connection.";
  }
  const readable = parsedMessage || text;
  return readable.length > 180 ? `${readable.slice(0, 177).trimEnd()}…` : readable;
}

function googleLabelChange(value: unknown): string {
  const marker = "__cleared_google_label__:";
  const raw = String(value ?? "");
  if (raw.startsWith("__google_label_change__:")) {
    const parts = raw.split(":");
    try {
      const change = JSON.parse(parts.slice(2).join(":")) as { from?: string; to?: string };
      return `updated from ${change.from || "empty"} to ${change.to || "cleared"}`;
    } catch {
      return "updated";
    }
  }
  if (raw.startsWith(marker)) return `${raw.slice(marker.length)} cleared`;
  return raw === "" ? "cleared" : `updated to ${changedValue("google_label", value)}`;
}

export function syncLogStoreMessages(fields: Record<string, unknown>, results: StoreResult[], fallbackMessage?: string | null): SyncStoreMessage[] {
  return results.map(result => {
    const store = storeName(result.store);
    const googleLabelField = result.fields?.includes("google_label") && fields.google_label !== undefined;
    if (result.status === "synced" && googleLabelField) {
      return { status: result.status, text: `${store}: ${googleLabelName(fields.google_label)} ${googleLabelChange(fields.google_label)}` };
    }
    if (result.message) return { status: result.status, text: `${store}: ${result.status === "failed" ? friendlySyncError(result.message) : result.message}` };
    if (result.status !== "synced") {
      const message = fallbackMessage?.trim()
        ? result.status === "failed" ? friendlySyncError(fallbackMessage) : fallbackMessage.trim()
        : (result.status === "missing" ? "Product is not connected" : result.status === "pending" ? "Sync pending" : "Sync failed");
      return { status: result.status, text: `${store}: ${message}` };
    }

    const changed = (result.fields?.length ? result.fields : Object.keys(fields))
      .filter(field => FIELD_NAMES[field] && fields[field] !== undefined)
      .map(field => `${field === "google_label" ? googleLabelName(fields[field]) : FIELD_NAMES[field]} ${field === "google_label" ? googleLabelChange(fields[field]) : `updated to ${changedValue(field, fields[field])}`}`);
    return { status: result.status, text: `${store}: ${changed.join("; ") || "Synced successfully"}` };
  });
}
