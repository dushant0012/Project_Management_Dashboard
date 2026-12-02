// Client-side mirror of backend typed_sort_value: numbers and dates compare by
// value instead of text, so "$1,200" sorts after "$90" and dates sort by time.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const INVISIBLE_RE = /[​-‍⁠﻿ ]/g;

const cleanCell = (value: unknown) => String(value ?? "").replace(INVISIBLE_RE, " ").trim();

function cellNumber(text: string): number | null {
  const negative = text.startsWith("(") && text.endsWith(")");
  const clean = text.replace(/USD|EUR|GBP|INR|CAD|AUD/gi, "").replace(/[$€£₹,%\s()]/g, "");
  if (!/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(clean)) return null;
  const parsed = Number(clean);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -Math.abs(parsed) : parsed;
}

function cellDate(text: string): number | null {
  let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (match) return Date.UTC(+match[1], +match[2] - 1, +match[3], +(match[4] || 0), +(match[5] || 0), +(match[6] || 0));
  match = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (match) {
    const year = match[3].length === 2 ? 2000 + +match[3] : +match[3];
    return Date.UTC(year, +match[1] - 1, +match[2], +(match[4] || 0), +(match[5] || 0));
  }
  match = text.match(/^([a-z]{3})[a-z]*\.?[\s.-]+(\d{1,2}),?[\s.-]+(\d{4})/i);
  if (match) {
    const month = MONTHS.indexOf(match[1].toLowerCase());
    if (month >= 0) return Date.UTC(+match[3], month, +match[2]);
  }
  return null;
}

/** Compare two table cells by inferred type; empty cells always sort last. */
export function compareCells(left: unknown, right: unknown, direction: 1 | -1 = 1): number {
  const leftText = cleanCell(left);
  const rightText = cleanCell(right);
  if (!leftText && !rightText) return 0;
  if (!leftText) return 1;
  if (!rightText) return -1;
  const leftNumber = cellNumber(leftText);
  const rightNumber = cellNumber(rightText);
  if (leftNumber !== null && rightNumber !== null) return (leftNumber - rightNumber) * direction;
  const leftDate = cellDate(leftText);
  const rightDate = cellDate(rightText);
  if (leftDate !== null && rightDate !== null) return (leftDate - rightDate) * direction;
  // Typed values group ahead of free text so one odd cell cannot jump to the top.
  const leftTyped = leftNumber !== null || leftDate !== null;
  const rightTyped = rightNumber !== null || rightDate !== null;
  if (leftTyped !== rightTyped) return (leftTyped ? -1 : 1) * direction;
  return leftText.localeCompare(rightText, undefined, { numeric: true, sensitivity: "base" }) * direction;
}
