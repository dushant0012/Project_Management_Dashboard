export type CleanPriorityText = "Urgent" | "High" | "Medium" | "Low" | "Normal";
export type TaskPriorityText = Exclude<CleanPriorityText, "Normal">;

/**
 * Priority values can come from a database, Google Sheet, or an older saved
 * workspace. Match the supported word and render one canonical label so
 * mojibake suffixes, emoji prefixes, and stray question marks never reach a
 * badge or selector.
 */
export function cleanPriorityText(
  value: unknown,
  fallback: CleanPriorityText = "Normal",
): CleanPriorityText {
  const text = String(value ?? "").trim().toLowerCase();
  if (text.includes("urgent") || text.includes("critical")) return "Urgent";
  if (text.includes("high")) return "High";
  if (text.includes("medium")) return "Medium";
  if (text.includes("low")) return "Low";
  if (text.includes("normal")) return "Normal";
  return fallback;
}

/** The task API accepts four priority values; Normal is a sheet-only label. */
export function cleanTaskPriorityText(
  value: unknown,
  fallback: TaskPriorityText = "Medium",
): TaskPriorityText {
  const cleaned = cleanPriorityText(value, fallback);
  return cleaned === "Normal" ? fallback : cleaned;
}
