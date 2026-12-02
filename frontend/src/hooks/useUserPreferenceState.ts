import { Dispatch, SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import { loadUserPreference, saveUserPreference } from "../lib/columnPrefs";

/** React state persisted in localStorage and isolated to the logged-in user. */
export function useUserPreferenceState<T>(
  key: string,
  initialValue: T | (() => T),
  canWrite = true,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    const fallback = typeof initialValue === "function"
      ? (initialValue as () => T)()
      : initialValue;
    return loadUserPreference<T>(key, fallback);
  });

  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;
  useEffect(() => {
    if (canWriteRef.current) saveUserPreference(key, value);
  }, [key, value, canWrite]);
  const setWritableValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    if (canWriteRef.current) setValue(next);
  }, []);

  return [value, setWritableValue];
}
