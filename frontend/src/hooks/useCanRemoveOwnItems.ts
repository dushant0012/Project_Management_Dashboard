/* Who may remove tools, tool-tabs and pushed components.

   Every one of these lives in the signed-in person's OWN preferences
   (`/api/preferences/<key>`, keyed by user id). Whatever a person sees on these
   surfaces is therefore something they added themselves, and removing it only
   changes their own screen — nobody else's copy is touched.

   So anyone may remove their own items. Removing another person's items is not
   possible from a dashboard at all: those records are reachable only through
   Settings → Recycle Bin, which is limited to the primary administrator.

   Every permanent removal is still recorded in the Recycle Bin, so the primary
   administrator can see who removed what and restore it. */
export function useCanRemoveOwnItems(): boolean {
  return true;
}
