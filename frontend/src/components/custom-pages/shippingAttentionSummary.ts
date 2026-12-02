/** Compact display labels only; the original reasons remain available in the tooltip. */
export function summarizeShippingAttention(reasons: string[]): string[] {
  const issues = reasons.filter(reason => reason.trim()).map(reason => {
    const value = reason.trim();
    const movement = value.match(/No confirmed carrier movement for (\d+) hours/i);
    if (movement) return { label: `No carrier movement for ${movement[1]}h`, priority: 10 };
    if (/^Unshipped after the confirmed ship-by date$/i.test(value)) return { label: "Ship-by date missed", priority: 10 };
    if (/^Shopify risk recommendation:/i.test(value)) return { label: "Risk review required", priority: 5 };
    if (/^Carrier reports a delivery exception$/i.test(value)) return { label: "Delivery exception", priority: 5 };
    if (/^Individual tracking confirmation unavailable for package /i.test(value)) return { label: "Tracking confirmation unavailable", priority: 30 };
    if (/^ShipStation label lookup returned no label or tracking details$/i.test(value)) return { label: "Label details unavailable", priority: 30 };
    if (/^ShipStation reports shipped\/label purchased, but label and movement evidence is unavailable$/i.test(value)) return { label: "Shipment confirmation unavailable", priority: 30 };
    if (/^Shipment movement is unknown; tracking or package coverage is unavailable$/i.test(value)) return { label: "Movement unknown", priority: 90 };
    // Preserve unfamiliar carrier/blocker wording instead of guessing a diagnosis.
    const concise = value.replace(/^Package\s+[^:]+:\s*/i, "").replace(/\s+/g, " ");
    const label = concise.length > 64 ? `${concise.slice(0, 61).replace(/\s+\S*$/, "")}…` : concise;
    return { label, priority: 20 };
  });
  // Generic movement uncertainty adds no useful detail when a specific issue is known.
  const specific = issues.some(issue => issue.priority < 90);
  return [...new Set(issues.filter(issue => !specific || issue.priority < 90)
    .sort((left, right) => left.priority - right.priority).map(issue => issue.label))];
}
