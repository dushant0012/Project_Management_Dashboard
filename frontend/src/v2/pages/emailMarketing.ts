/**
 * Email Marketing — Klaviyo campaigns and flows, audited.
 * Data: backend/v2/sources/email_marketing.py. Template: Audit.
 */
import { childrenTab, trendTab } from "../popup/tabs";
import type { AuditCheck, AuditConfig } from "../templates/audit/types";
import type { TreeRow } from "../types";
import { formatValue } from "../ui/format";

const num = (r: TreeRow, k: string) => (typeof r.fields[k] === "number" ? (r.fields[k] as number) : 0);
const pct = (v: number) => formatValue("percent", v);
const isCampaign = (r: TreeRow) => r.fields.type === "Campaign";
const sentAtLeast = (n: number) => (r: TreeRow) => num(r, "delivered") >= n;
const campaignWithVolume = (r: TreeRow) => isCampaign(r) && sentAtLeast(500)(r);
const flowWithVolume = (r: TreeRow) => !isCampaign(r) && sentAtLeast(100)(r);

/**
 * Rules of thumb for retail email. Campaigns go to the whole list, so they get
 * lower click targets than flows, which are triggered by what a shopper did.
 * Open rate is not judged: Klaviyo counts every open (Apple Mail opens too).
 */
const prevNum = (r: TreeRow, k: string) => (typeof r.prev?.[k] === "number" ? (r.prev[k] as number) : 0);

const checks: AuditCheck[] = [
  {
    // Against its own normal, not a fixed rule: a flow earning far less than it did last period.
    key: "below-own-normal",
    label: "Earning less than usual",
    severity: "attention",
    applies: (r) => r.group === "flows" && !r.parent_id && prevNum(r, "revenue") >= 300,
    fails: (r) => num(r, "revenue") < prevNum(r, "revenue") * 0.6,
    explain: (r) => `${formatValue("currency", num(r, "revenue"))} this period vs ${formatValue("currency", prevNum(r, "revenue"))} the period before (${Math.round((1 - num(r, "revenue") / prevNum(r, "revenue")) * 100)}% down).`,
    fix: (r) => [
      `Open "${r.title}" in Klaviyo and check it's live and the trigger still fires (look at "received" by day).`,
      "Check the email that dropped most: subject, products shown, and that links still work.",
      "Check fewer people entered the flow (list or sign-up form changes) rather than the emails themselves.",
      "Fix the cause, then watch the next 7 days against its usual.",
    ],
  },
  {
    key: "campaign-click-low",
    label: "Low click rate",
    severity: "problem",
    applies: campaignWithVolume,
    fails: (r) => num(r, "click_rate") < 1,
    explain: (r) => `${pct(num(r, "click_rate"))} of recipients clicked. Campaigns should reach at least 1.5%.`,
    fix: [
      "Check the subject line and first screen: one clear offer and one button above the fold.",
      "Make sure every image and button links to the right product or collection page.",
      "Send the next campaign to engaged subscribers only (opened or clicked in the last 90 days).",
      "A/B test two subject lines and two hero images on the next send.",
    ],
  },
  {
    key: "campaign-click-soft",
    label: "Click rate below target",
    severity: "attention",
    applies: (r) => campaignWithVolume(r) && num(r, "click_rate") >= 1,
    fails: (r) => num(r, "click_rate") < 1.5,
    explain: (r) => `${pct(num(r, "click_rate"))} clicked; the target for campaigns is 1.5%.`,
    fix: [
      "Move the main button higher and make it stand out.",
      "Use fewer products per email so the choice is easier.",
      "Try a send time when this audience was most active.",
    ],
  },
  {
    key: "flow-click-low",
    label: "Low click rate",
    severity: "problem",
    applies: flowWithVolume,
    fails: (r) => num(r, "click_rate") < 3,
    explain: (r) => `${pct(num(r, "click_rate"))} clicked. Flow emails should reach at least 5%.`,
    fix: (r) => [
      `Open "${r.title}" in Klaviyo and check the trigger still matches what the shopper did.`,
      "Show the exact product the shopper viewed or left in the cart, with a clear button.",
      "Check the delay before this email; too late and the shopper has moved on.",
      "Test a new subject line on this email only.",
    ],
  },
  {
    key: "flow-click-soft",
    label: "Click rate below target",
    severity: "attention",
    applies: (r) => flowWithVolume(r) && num(r, "click_rate") >= 3,
    fails: (r) => num(r, "click_rate") < 5,
    explain: (r) => `${pct(num(r, "click_rate"))} clicked; the target for flow emails is 5%.`,
    fix: [
      "Add the shopper's product with a 'Back to your bag' style button at the top.",
      "Cut text so the button is visible without scrolling on mobile.",
    ],
  },
  {
    key: "no-revenue",
    label: "No revenue",
    severity: "attention",
    applies: (r) => r.fields.type === "Flow email" && sentAtLeast(200)(r),
    fails: (r) => num(r, "revenue") === 0,
    explain: (r) => `Delivered ${formatValue("number", num(r, "delivered"))} times with no attributed orders.`,
    fix: (r) => [
      `Check that "${r.title}" links go to live, in-stock products.`,
      "Add an incentive or social proof (reviews, best sellers) to this step.",
      "If it still earns nothing after the change, remove it from the flow or merge it with the step before.",
    ],
  },
  {
    key: "bounce-high",
    label: "High bounce rate",
    severity: "problem",
    applies: sentAtLeast(100),
    fails: (r) => num(r, "bounce_rate") > 5,
    explain: (r) => `${pct(num(r, "bounce_rate"))} bounced. Above 5% hurts deliverability; clean the list or check the trigger.`,
    fix: [
      "In Klaviyo, suppress profiles that hard-bounced.",
      "Check how new profiles enter this list or flow; block fake or mistyped emails at sign-up.",
      "Add a double opt-in or email check on the sign-up form.",
    ],
  },
  {
    key: "bounce-soft",
    label: "Bounce rate rising",
    severity: "attention",
    applies: (r) => sentAtLeast(100)(r) && num(r, "bounce_rate") <= 5,
    fails: (r) => num(r, "bounce_rate") > 2,
    explain: (r) => `${pct(num(r, "bounce_rate"))} bounced; keep it under 2%.`,
    fix: [
      "Suppress profiles that bounced more than once.",
      "Watch the next sends; if it passes 5%, clean the list.",
    ],
  },
  {
    key: "spam-high",
    label: "Spam complaints",
    severity: "problem",
    applies: sentAtLeast(100),
    // At least two complaints, so one click on a small send isn't flagged.
    fails: (r) => num(r, "spam_rate") > 0.1 && num(r, "spam") >= 2,
    explain: (r) => `${pct(num(r, "spam_rate"))} marked it as spam. Gmail and Yahoo start filtering above 0.1%.`,
    fix: [
      "Stop sending to people who haven't opened in 6 months (sunset them).",
      "Make the unsubscribe link easy to find at the top and bottom.",
      "Check the email matches what people signed up for and how often they were told to expect it.",
    ],
  },
  {
    key: "unsub-high",
    label: "High unsubscribes",
    severity: "attention",
    applies: sentAtLeast(100),
    fails: (r) => num(r, "unsub_rate") > 0.5,
    explain: (r) => `${pct(num(r, "unsub_rate"))} unsubscribed; above 0.5% means the message or frequency is off.`,
    fix: [
      "Lower how often this audience gets emails, or offer a 'less often' option.",
      "Check the content matches what this segment buys.",
    ],
  },
];

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export const emailMarketing: AuditConfig = {
  key: "email-marketing",
  bot: "email-bot",
  title: "Email Marketing",
  // The Overview is the audit (every campaign and flow, with its findings), so no separate Audits tab; one Tasks area.
  sections: ["audit", "tasks", "connections"],
  description: "Every Klaviyo campaign and flow, with the emails inside each flow, checked against our targets.",
  nameLabel: "Campaign / flow",
  searchPlaceholder: "Search name or subject…",
  defaultDays: 30,
  checks,
  isIdle: (r) => num(r, "delivered") === 0 && num(r, "revenue") === 0,
  idleLabel: "No sends",
  childNoun: ["email", "emails"],
  deriveTotals: (s) => {
    const d = s.delivered || 0;
    return d
      ? {
          open_rate: round((s.opened / d) * 100),
          click_rate: round((s.clicked / d) * 100),
          unsub_rate: round((s.unsubscribed / d) * 100),
          bounce_rate: round((s.bounced / d) * 100),
          spam_rate: round((s.spam / d) * 100, 3),
          conversion_rate: round((s.orders / d) * 100),
          revenue_per_recipient: round(s.revenue / d),
        }
      : {};
  },
  stats: [
    { label: "Revenue", key: "revenue", type: "currency" },
    { label: "Delivered", key: "delivered", type: "number" },
    { label: "Click rate", key: "click_rate", type: "percent", hint: "Clicks ÷ delivered" },
    { label: "Conversion", key: "conversion_rate", type: "percent", hint: "Orders ÷ delivered" },
    { label: "Rev / recipient", key: "revenue_per_recipient", type: "currency" },
    { label: "Bounce rate", key: "bounce_rate", type: "percent" },
  ],
  hiddenColumns: ["subject", "opened", "clicked", "unsubscribed", "bounced", "spam", "preview_image", "status"],
  initialSort: { id: "revenue", desc: true },
  popup: {
    kindOf: (r) => String(r.fields.type || "Email"),
    highlight: ["revenue", "orders", "click_rate", "conversion_rate"],
    badgeFields: ["type", "status"],
    tabs: [childrenTab("Emails", ["delivered", "click_rate", "conversion_rate", "revenue"]), trendTab],
  },
};
