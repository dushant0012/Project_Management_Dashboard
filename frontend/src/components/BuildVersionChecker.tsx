import { ReactNode, useEffect } from "react";

declare const __APP_BUILD_VERSION__: string;

const VERSION_URL = "/build-version.json";
const CHECK_INTERVAL_MS = 60_000;
const RELOAD_GUARD_KEY = "tdo:build-reload-version";

type BuildVersionResponse = { version?: string };

function readReloadGuard(): string | null {
  try {
    return window.sessionStorage.getItem(RELOAD_GUARD_KEY);
  } catch {
    return null;
  }
}

function writeReloadGuard(version: string) {
  try {
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, version);
  } catch {
    // A blocked storage implementation should not prevent normal app use.
  }
}

async function fetchBuildVersion(): Promise<string | null> {
  try {
    const response = await fetch(`${VERSION_URL}?t=${Date.now()}`, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return null;

    const payload = (await response.json()) as BuildVersionResponse;
    return typeof payload.version === "string" ? payload.version : null;
  } catch {
    // A temporary network failure should never interrupt the dashboard.
    return null;
  }
}

export function BuildVersionChecker({ children }: { children: ReactNode }) {
  useEffect(() => {
    let disposed = false;

    const checkForUpdate = async () => {
      const latestVersion = await fetchBuildVersion();
      if (
        disposed ||
        !latestVersion ||
        latestVersion === __APP_BUILD_VERSION__ ||
        readReloadGuard() === latestVersion
      ) {
        return;
      }

      writeReloadGuard(latestVersion);
      window.location.reload();
    };

    void checkForUpdate();
    const intervalId = window.setInterval(() => void checkForUpdate(), CHECK_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void checkForUpdate();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      disposed = true;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  return children;
}