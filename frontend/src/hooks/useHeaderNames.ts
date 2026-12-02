import { useEffect, useState } from "react";
import { api } from "../lib/api";

/** Display names only, saved with the signed-in user's server preferences. */
export function useHeaderNames(scope: string) {
  const key = `header-names:${scope}`;
  const [saved, setSaved] = useState<{ key: string; names: Record<string, string> } | null>(null);
  useEffect(() => {
    let alive = true;
    void api.getPreference<Record<string, string>>(key).then(result => {
      if (alive) setSaved({ key, names: result.value || {} });
    }).catch(() => { /* Keep saving disabled if existing preferences could not load. */ });
    return () => { alive = false; };
  }, [key]);
  const names = saved?.key === key ? saved.names : {};
  const rename = async (column: string, name: string) => {
    if (saved?.key !== key) throw new Error("Header preferences are not loaded yet.");
    const next = { ...names };
    if (name === column) delete next[column]; else next[column] = name;
    await api.setPreference(key, next);
    setSaved({ key, names: next });
  };
  return { names, rename };
}
