/** Resolve identity columns before operational fields such as Status or Approval. */
export function commerceRecordTitle(row: Record<string, unknown>, kind: "products" | "collection"): string {
  const entries = Object.entries(row);
  const normalize = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
  const valueOf = (keys: string[]) => {
    for (const key of keys) {
      const value = entries.find(([header]) => normalize(header) === normalize(key))?.[1];
      if (typeof value !== "string" && typeof value !== "number") continue;
      const text = String(value).trim();
      if (text && !/^(https?:\/\/|www\.)/i.test(text) && !/^(null|undefined|untitled collection|—|-)$/i.test(text)) return text;
    }
    return "";
  };
  if (kind === "collection") return valueOf(["Collection Name", "Collection Title", "Collection", "Title", "Name"]) || "Collection details";
  const style = valueOf(["Style Number", "Style No", "Style", "SKU"]);
  const name = valueOf(["Product Name", "Product Title", "Product", "Title", "Name"]);
  return style && name && style.toLowerCase() !== name.toLowerCase() ? `${style} · ${name}` : style || name || "Product details";
}
