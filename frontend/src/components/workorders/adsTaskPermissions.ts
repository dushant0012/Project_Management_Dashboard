export function canAssignAdsTask(capabilities?: Record<string, boolean> | null): boolean {
  return capabilities?.create === true && capabilities?.assign === true;
}
