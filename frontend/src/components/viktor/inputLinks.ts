export type InputSegment =
  | { type: "text"; text: string }
  | { type: "link"; text: string; href: string };

const LINK_PATTERN = /(?:https?:\/\/|www\.|mailto:|tel:)[^\s<>"`]+/gi;
const LINK_BOUNDARY = /[\s([{='"<>]/;
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const CLOSING_BRACKETS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function trimLinkPunctuation(candidate: string, precedingCharacter: string): string {
  let link = candidate;
  const hasQueryOrFragment = /[?#]/.test(candidate);
  while (link) {
    const last = link.at(-1)!;
    const opening = CLOSING_BRACKETS[last];
    const unbalancedClosing = opening && link.split(last).length > link.split(opening).length;
    const closingWrapper = unbalancedClosing && (!hasQueryOrFragment || opening === precedingCharacter);
    const closingQuote = last === "'" && precedingCharacter === "'";
    // Query/hash punctuation can be part of a signed URL and must remain unchanged.
    const trailingProse = !hasQueryOrFragment && /[.,;!']/.test(last);
    if (!trailingProse && !closingWrapper && !closingQuote) break;
    link = link.slice(0, -1);
  }
  return link;
}

function safeLinkHref(text: string): string | undefined {
  try {
    const url = new URL(/^www\./i.test(text) ? `https://${text}` : text);
    if (!SAFE_PROTOCOLS.has(url.protocol)) return;
    if ((url.protocol === "mailto:" || url.protocol === "tel:") && !url.pathname) return;
    return url.href;
  } catch {
    return;
  }
}

/** Link rendering is derived only; joining segment text always restores the exact sheet value. */
export function parseInputLinks(value: string): InputSegment[] {
  const segments: InputSegment[] = [];
  let textStart = 0;

  for (const match of value.matchAll(LINK_PATTERN)) {
    const start = match.index;
    if (start > 0 && !LINK_BOUNDARY.test(value[start - 1])) continue;

    const text = trimLinkPunctuation(match[0], value[start - 1] ?? "");
    const href = safeLinkHref(text);
    if (!href) continue;

    if (start > textStart) segments.push({ type: "text", text: value.slice(textStart, start) });
    segments.push({ type: "link", text, href });
    textStart = start + text.length;
  }

  if (textStart < value.length) segments.push({ type: "text", text: value.slice(textStart) });
  return segments;
}

export function getInputText(value: string): string {
  return parseInputLinks(value).filter((segment) => segment.type === "text").map((segment) => segment.text).join("");
}

export function normalizeInputLink(value: string): string | undefined {
  const candidate = value.trim();
  const segments = parseInputLinks(candidate);
  if (segments.length === 1 && segments[0].type === "link" && segments[0].text === candidate) return candidate;
}

/** Replace one URL occurrence without reformatting any surrounding cell content. */
export function replaceInputLink(value: string, index: number, replacement: string): string {
  if (!Number.isInteger(index) || index < 0) return value;
  const link = replacement.trim() ? normalizeInputLink(replacement) : "";
  if (link === undefined) return value;

  let linkIndex = 0;
  return parseInputLinks(value).map((segment) => {
    if (segment.type === "link" && linkIndex++ === index) return link;
    return segment.text;
  }).join("");
}

export function appendInputLink(value: string, link: string): string {
  const normalizedLink = normalizeInputLink(link);
  if (!normalizedLink) return value;
  const separator = value && !/[\r\n]$/.test(value) ? "\n" : "";
  return `${value}${separator}${normalizedLink}`;
}

export function replaceInputText(value: string, text: string): string {
  if (getInputText(value) === text) return value;
  return parseInputLinks(value)
    .filter((segment) => segment.type === "link")
    .reduce((updatedValue, segment) => appendInputLink(updatedValue, segment.text), text);
}
