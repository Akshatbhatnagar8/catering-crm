import { RESTAURANTS, daysAgo, getOpenFindings, mgrsOf, normalizeIssues, visitsSince } from "./_shared.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (d) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]}`;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const bali = (iso) => new Date(Date.parse(iso) + 8 * 3600 * 1000).toISOString().slice(0, 10);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const SKIP_NOTE = "Completed from to-do list";
const MAX_ITEMS = 12;
const LINK = "https://catering-crm-ten.vercel.app/visits-dashboard.html";

function list(items, render) {
  const shown = items.slice(0, MAX_ITEMS).map(render);
  if (items.length > MAX_ITEMS) shown.push(`+${items.length - MAX_ITEMS} more on the dashboard`);
  return shown.join("\n");
}

/** Detailed weekly review for the last 7 days, as one or more WhatsApp messages. */
export async function buildWeeklyReport(today) {
  const from = daysAgo(6, today);
  const [recent, openVisits] = await Promise.all([visitsSince(daysAgo(60, today)), getOpenFindings({ days: 365, limit: 1000 })]);

  const byId = new Map();
  for (const v of [...recent, ...openVisits]) byId.set(v.id, { ...v, issues: normalizeIssues(v) });
  const visits = [...byId.values()];
  const flat = visits.flatMap((v) => v.issues.map((i) => ({ i, v })));

  const week = visits.filter((v) => v.visitDate >= from && v.visitDate <= today);
  const found = flat.filter((x) => x.v.visitDate >= from && x.v.visitDate <= today);
  const solved = flat.filter((x) => x.i.status === "resolved" && x.i.resolvedAt && bali(x.i.resolvedAt) >= from && bali(x.i.resolvedAt) <= today);
  const open = flat.filter((x) => x.i.status === "open").sort((a, b) => a.v.visitDate.localeCompare(b.v.visitDate));

  /* header + visits */
  const perManager = {};
  for (const v of week) for (const m of mgrsOf(v)) perManager[m] = (perManager[m] || 0) + 1;
  const mgrPart = Object.entries(perManager).map(([m, n]) => `${m} ${n}`).join(", ");
  const missed = RESTAURANTS.filter((r) => !week.some((v) => v.restaurant === r));
  const head = [
    `*Weekly review, ${fmt(from)} to ${fmt(today)}*`,
    "",
    week.length
      ? `Visits: ${plural(week.length, "visit", "visits")} (${mgrPart}). ${missed.length ? `Not visited: ${missed.join(", ")}.` : "All 4 outlets covered."}`
      : "Visits: none logged this week.",
    `Issues: ${found.length} found, ${solved.length} solved, ${open.length} still open.`,
  ].join("\n");

  /* found */
  const foundBlock = found.length
    ? `*Found this week (${found.length})*\n` +
      list(found, ({ i, v }) => `• ${i.text} · ${v.restaurant} · ${mgrsOf(v).join(" & ")}, ${fmt(v.visitDate)}${i.status === "resolved" ? " (solved)" : ""}`)
    : "*Found this week*\nNothing reported.";

  /* solved */
  const solvedBlock = solved.length
    ? `*Solved this week (${solved.length})*\n` +
      list(solved, ({ i, v }) => {
        const note = (i.note || "").trim();
        return `• ${i.text} · ${v.restaurant} · by ${i.resolvedBy || "unknown"}, ${fmt(bali(i.resolvedAt))}${note && note !== SKIP_NOTE ? ` (${note})` : ""}`;
      })
    : "*Solved this week*\nNothing was closed out.";

  /* still open, by outlet, stock-outs separate */
  const openIssues = open.filter((x) => x.i.type !== "stock_out");
  const stock = open.filter((x) => x.i.type === "stock_out");
  const openParts = [];
  for (const r of RESTAURANTS) {
    const items = openIssues.filter((x) => x.v.restaurant === r);
    if (!items.length) continue;
    openParts.push(
      `${r} (${items.length})\n` +
        list(items, ({ i, v }) => `• ${i.text} · ${days(v.visitDate, today)}d${i.assignee ? ` · ${i.assignee}` : " · unassigned"}`)
    );
  }
  const openBlock = `*Still open (${open.length})*\n` + (openParts.length ? openParts.join("\n\n") : "No open issues.");
  const stockBlock = stock.length
    ? `*Stock-outs to order (${stock.length})*\n` +
      list(stock, ({ i, v }) => `• ${i.item || i.text} · ${v.restaurant} · ${days(v.visitDate, today)}d${i.assignee ? ` · ${i.assignee}` : ""}`)
    : "";

  const foot = `Full dashboard: ${LINK}`;
  const sections = [head, solvedBlock, foundBlock, openBlock, stockBlock, foot].filter(Boolean);

  // WhatsApp caps a text at 4096 chars: pack whole sections into messages
  const messages = [];
  let cur = "";
  for (const s of sections) {
    const next = cur ? `${cur}\n\n${s}` : s;
    if (next.length > 3800 && cur) {
      messages.push(cur);
      cur = s;
    } else cur = next;
  }
  if (cur) messages.push(cur);
  return messages;
}
