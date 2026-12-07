/**
 * Customer Service — who's waiting for a reply, what customers write about,
 * which mailboxes are slow, why they return and which styles cause it, and
 * what the Customer Service bot still needs. Data: Freshdesk tickets and REDO
 * returns in the dashboard, plus the CS Communication board.
 * Data: backend/v2/sources/customer_service.py. Template: Audit.
 */
import type { AuditConfig } from "../templates/audit/types";
import type { TreeRow } from "../types";

const n = (r: TreeRow, k: string, prev = false) => {
  const v = (prev ? r.prev : r.fields)?.[k];
  return typeof v === "number" ? v : 0;
};

export const customerService: AuditConfig = {
  key: "customer-service",
  auditBoard: true,
  bot: "cs-bot",
  title: "Customer Service",
  description: "Who's waiting for a reply, what customers write about, why they return, and what fixes the cause.",
  nameLabel: "Ticket / topic",
  searchPlaceholder: "Search subject, topic, style…",
  defaultDays: 30,
  checks: [
    {
      // Against its own normal: a topic customers write about much more than last period.
      key: "more-than-usual",
      label: "More than usual",
      severity: "attention",
      applies: (r) => r.group === "topics" && n(r, "tickets", true) >= 10,
      fails: (r) => n(r, "tickets") > n(r, "tickets", true) * 1.5,
      explain: (r) => `${n(r, "tickets")} tickets this period vs ${n(r, "tickets", true)} the period before.`,
      fix: (r) => [
        `Read the 10 newest "${r.title}" tickets and find what they have in common (a style, an order date, a shipping method)`,
        "Fix the cause where it starts (listing, shipping, a promo) rather than answering each one",
        "Write one saved reply for it so answers are fast meanwhile",
      ],
      human: "Frank approves anything that costs money (refunds, free shipping).",
    },
  ],
  isIdle: (r) => r.fields.state === "Have",
  idleLabel: "Done",
  stats: [
    { label: "Tickets", key: "tickets", type: "number", hint: "Created in the date range" },
    { label: "Open now", key: "open", type: "number" },
    { label: "Return items", key: "returns", type: "number", hint: "REDO, in the date range" },
    { label: "Returned too small", key: "too_small", type: "number", hint: "On the styles listed" },
    { label: "Returned too big", key: "too_big", type: "number", hint: "On the styles listed" },
  ],
  hiddenColumns: ["resolve_h", "created", "agent", "box_tickets", "box_open", "style_returns", "too_small", "too_big"],
  initialSort: { id: "_health", desc: true },
  popup: {
    kindOf: (r) => ({ waiting: "Ticket", topics: "Topic", mailboxes: "Mailbox", returns: "Return reason", fit: "Style", setup: "Setup" })[r.group ?? ""] ?? "Customer service",
    highlight: ["tickets", "box_tickets", "first_reply_h", "waiting_h", "open", "returns", "style_returns", "too_small", "too_big"],
    badgeFields: ["store", "topic", "state", "who"],
    tabs: [],
  },
};
