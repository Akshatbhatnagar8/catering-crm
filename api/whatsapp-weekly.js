import {
  RESTAURANTS,
  baliToday,
  daysAgo,
  getManagers,
  getOpenFindings,
  isCronRequest,
  mgrsOf,
  normalizeIssues,
  sendProactive,
  visitsSince,
} from "./_shared.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (d) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]}`;
const clip = (s, n = 230) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const bali = (iso) => new Date(Date.parse(iso) + 8 * 3600 * 1000).toISOString().slice(0, 10);

export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: "Unauthorized" });

  const recipient = getManagers().find((m) => /arunabh/i.test(m.name));
  if (!recipient) return res.status(200).json({ skipped: "no manager named Arunabh is configured" });

  const today = baliToday();
  const from = daysAgo(6, today);
  const [recent60, openVisits] = await Promise.all([visitsSince(daysAgo(60, today)), getOpenFindings({ days: 365, limit: 1000 })]);

  // every visit once, with issues normalised
  const byId = new Map();
  for (const v of [...recent60, ...openVisits]) byId.set(v.id, { ...v, issues: normalizeIssues(v) });
  const visits = [...byId.values()];
  const flat = visits.flatMap((v) => v.issues.map((i) => ({ i, v })));

  const week = visits.filter((v) => v.visitDate >= from && v.visitDate <= today);
  const openIssues = flat.filter((x) => x.i.status === "open");

  /* 1. visits */
  const perManager = {};
  for (const v of week) for (const m of mgrsOf(v)) perManager[m] = (perManager[m] || 0) + 1;
  const mgrPart = Object.entries(perManager).map(([m, n]) => `${m} ${n}`).join(", ");
  const missed = RESTAURANTS.filter((r) => !week.some((v) => v.restaurant === r));
  const visitsLine = week.length
    ? `${plural(week.length, "visit", "visits")} (${mgrPart}). ${missed.length ? `Not visited: ${missed.join(", ")}` : "All 4 outlets covered"}`
    : "No visits logged this week";

  /* 2. issues */
  const raised = week.reduce((n, v) => n + v.issues.length, 0);
  const resolved = flat.filter((x) => x.i.status === "resolved" && x.i.resolvedAt && bali(x.i.resolvedAt) >= from && bali(x.i.resolvedAt) <= today).length;
  const oldest = openIssues.reduce((a, x) => (!a || x.v.visitDate < a.v.visitDate ? x : a), null);
  const byOutlet = RESTAURANTS.map((r) => `${r} ${openIssues.filter((x) => x.v.restaurant === r).length}`).join(", ");
  const dishCount = {};
  for (const { i, v } of flat.filter((x) => x.i.type === "food" && x.v.visitDate >= daysAgo(27, today))) {
    const k = (i.item || "").trim();
    if (k) dishCount[k] = (dishCount[k] || 0) + 1;
  }
  const repeat = Object.entries(dishCount).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1])[0];
  const issuesLine = `${raised} raised, ${resolved} resolved, ${openIssues.length} open now${oldest ? ` (oldest ${days(oldest.v.visitDate, today)}d)` : ""}. Open by outlet: ${byOutlet}.${repeat ? ` Repeat dish: ${repeat[0]} ${repeat[1]}x in 4 weeks.` : ""}`;

  /* 3. stock-outs */
  const stockOpen = openIssues.filter((x) => x.i.type === "stock_out");
  const stockWeek = flat.filter((x) => x.i.type === "stock_out" && x.v.visitDate >= from && x.v.visitDate <= today);
  const stockNames = [...new Set(stockOpen.map((x) => x.i.item || x.i.text))];
  const stockLine = stockOpen.length
    ? `${stockOpen.length} still to order (${stockNames.slice(0, 5).join(", ")}). ${stockWeek.length} reported this week`
    : `Nothing to order. ${stockWeek.length} reported this week`;

  /* 4. needs attention (oldest non-stock issues) */
  const attention = openIssues
    .filter((x) => x.i.type !== "stock_out")
    .sort((a, b) => a.v.visitDate.localeCompare(b.v.visitDate))
    .slice(0, 3)
    .map((x) => `${x.i.text} at ${x.v.restaurant}, ${days(x.v.visitDate, today)}d${x.i.assignee ? ` (${x.i.assignee})` : " (unassigned)"}`);
  const attentionLine = attention.length ? attention.join("; ") : "Nothing outstanding";

  /* 5. open tasks by person */
  const tasks = {};
  for (const x of openIssues) if (x.i.assignee) tasks[x.i.assignee] = (tasks[x.i.assignee] || 0) + 1;
  const unassigned = openIssues.filter((x) => !x.i.assignee).length;
  const taskParts = Object.entries(tasks).map(([n, c]) => `${n} ${c}`);
  const tasksLine = taskParts.length || unassigned
    ? `${taskParts.join(", ") || "none assigned"}${unassigned ? `. Unassigned: ${unassigned}` : ""}`
    : "None open";

  const range = `${fmt(from)} to ${fmt(today)}`;
  const params = [range, visitsLine, issuesLine, stockLine, attentionLine, tasksLine].map((p) => clip(p));
  const link = "https://catering-crm-ten.vercel.app/visits-dashboard.html";
  const fallback = [
    `Chowky's weekly wrap-up, ${params[0]}`,
    `Visits: ${params[1]}`,
    `Issues: ${params[2]}`,
    `Stock-outs: ${params[3]}`,
    `Needs attention: ${params[4]}`,
    `Open tasks: ${params[5]}`,
    `Full dashboard: ${link}`,
  ].join("\n\n");

  const result = await sendProactive(recipient.number, "WHATSAPP_WEEKLY_TEMPLATE_NAME", params, fallback);
  return res.status(200).json({ to: recipient.name, params, result });
}
