/* Add Asset: when the typed Style Code already exists, each chosen file is shown
 * beside the stored file OF THE SAME NAME so the user decides per file.
 *
 *   skip    — keep what is stored; the chosen file is not uploaded.
 *   replace — upload the chosen file, then delete the stored asset it replaces.
 *
 * A file byte-for-byte identical to its stored pair can only be skipped.
 *
 * A file with no stored counterpart is uploaded unless the user chooses skip. */

export type ReplaceChoice = "skip" | "replace" | "upload";

export interface StoredAsset {
  id: string;
  type: string;
  fileName: string;
  byteSize?: number;
}

/** Pairs a chosen file with the stored asset of the SAME FILE NAME
 * (case-insensitive), and with nothing otherwise. Each stored asset pairs at
 * most once.
 *
 * Name is the only signal on purpose. Pairing a leftover stored asset by media
 * type — what this used to fall back to — asked the user to Skip or Replace an
 * image that merely happened to be the next one stored for the style, which is
 * not a duplicate in any sense they can act on. An unmatched file is simply a
 * new file. */
export function pairWithStored<A extends StoredAsset>(
  files: readonly { name: string; type?: string }[],
  stored: readonly A[],
): (A | null)[] {
  const free = [...stored];
  return files.map(file => {
    const index = free.findIndex(asset => asset.fileName.toLowerCase() === file.name.toLowerCase());
    return index < 0 ? null : free.splice(index, 1)[0];
  });
}

export interface UploadPlan<F, A> {
  /** Files to upload, with the stored asset each one replaces (null = plain add). */
  uploads: { file: F; replaces: A | null }[];
  skipped: F[];
}

/** SHA-256 of a chosen file, hex, for comparing with its stored pair. */
export async function fileSha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Only same-size pairs can be identical, so only those are worth hashing. */
export const mayBeIdentical = (file: { size: number }, stored: StoredAsset & { isStoredInR2?: boolean }) =>
  Boolean(stored.isStoredInR2) && stored.byteSize === file.size;

/** A paired file defaults to skip: nothing stored changes unless Replace is chosen. */
export function planUploads<F extends { name: string; type?: string }, A extends StoredAsset>(
  files: readonly F[],
  stored: readonly A[],
  choices: Readonly<Record<number, ReplaceChoice>>,
  identical: ReadonlySet<number> = new Set(),
): UploadPlan<F, A> {
  const pairs = pairWithStored(files, stored);
  const plan: UploadPlan<F, A> = { uploads: [], skipped: [] };
  files.forEach((file, i) => {
    const existing = pairs[i];
    if (!existing) {
      if (choices[i] === "skip") plan.skipped.push(file);
      else plan.uploads.push({ file, replaces: null });
    }
    else if (choices[i] === "replace" && !identical.has(i)) plan.uploads.push({ file, replaces: existing });
    else plan.skipped.push(file);
  });
  return plan;
}
