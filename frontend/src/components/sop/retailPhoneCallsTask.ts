export function isRetailPhoneCallsTask(taskName: string): boolean {
  return taskName.replace(/^\s*\d+[.)-]\s*/, "").trim().toLowerCase() === "retail phone calls";
}
