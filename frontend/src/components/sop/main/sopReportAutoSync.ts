// Poll only while this library is visible; the iframe checks whether R07 is open.
export function startReportAutoSync(poll: () => void, page = document, host = window): () => void {
  const check = () => { if (page.visibilityState === "visible") poll(); };
  const timer = host.setInterval(check, 15_000);
  page.addEventListener("visibilitychange", check);
  host.addEventListener("focus", check);
  check();
  return () => {
    host.clearInterval(timer);
    page.removeEventListener("visibilitychange", check);
    host.removeEventListener("focus", check);
  };
}
