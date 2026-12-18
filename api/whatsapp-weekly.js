import { RESTAURANTS, baliToday, daysAgo, getManagers, getOpenFindings, isCronRequest, mgrsOf, sendProactive, visitsSince } from "./_shared.js";

export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: "Unauthorized" });

  const recipient = getManagers().find((m) => /arunabh/i.test(m.name));
  if (!recipient) return res.status(200).json({ skipped: "no manager named Arunabh is configured" });

  const today = baliToday();
  const from = daysAgo(6, today);
  const [recent, open] = await Promise.all([visitsSince(from), getOpenFindings({ days: 365, limit: 1000 })]);

  const byManager = {};
  for (const v of recent) for (const m of mgrsOf(v)) byManager[m] = (byManager[m] || 0) + 1;
  const managerPart = Object.entries(byManager).map(([m, n]) => `${m} ${n}`).join(", ") || "none";

  const outletPart = RESTAURANTS.map((r) => `${r} ${open.filter((v) => v.restaurant === r).reduce((n, v) => n + v.issues.filter((i) => i.status === "open").length, 0)}`).join(", ");

  const oldest = open.reduce((a, v) => (!a || v.visitDate < a.visitDate ? v : a), null);
  const oldestPart = oldest ? `Oldest open: ${oldest.restaurant}, ${Math.round((Date.parse(today) - Date.parse(oldest.visitDate)) / 86400000)} days.` : "No open findings.";

  const body = `${from} to ${today}: ${recent.length} ${recent.length === 1 ? "visit" : "visits"} (${managerPart}). Open issues: ${outletPart}. ${oldestPart} Details: https://catering-crm-ten.vercel.app/visits-dashboard.html`;
  const result = await sendProactive(recipient.number, "WHATSAPP_WEEKLY_TEMPLATE_NAME", [body], `Weekly Chowk visit summary, ${body}`);

  return res.status(200).json({ to: recipient.name, body, result });
}
