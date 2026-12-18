const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const WA_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;

export const RESTAURANTS = ["Ubud", "Sanur", "Jimbaran", "Kuta"];

export const FOOD_ITEMS = {
  Starters: ["Samosa", "Aloo Tikki", "Paneer Tikka", "Chicken Tikka", "Seekh Kebab", "Hara Bhara Kebab", "Dahi Puri", "Pani Puri", "Bhel Puri", "Spring Roll", "Chicken 65", "Fish Tikka", "Vegetable Cutlet", "Chaat", "Papdi Chaat"],
  Soups: ["Tomato Shorba", "Dal Shorba", "Sweet Corn Soup", "Mulligatawny", "Lentil Soup"],
  "Mains – Veg": ["Dal Makhani", "Dal Tadka", "Chana Masala", "Rajma", "Paneer Butter Masala", "Paneer Tikka Masala", "Shahi Paneer", "Palak Paneer", "Matar Paneer", "Kadai Paneer", "Aloo Gobi", "Bhindi Masala", "Baingan Bharta", "Mix Veg", "Aloo Matar", "Mushroom Masala", "Sarson da Saag"],
  "Mains – Non Veg": ["Butter Chicken", "Chicken Tikka Masala", "Chicken Curry", "Chicken Rogan Josh", "Chicken Do Pyaza", "Mutton Rogan Josh", "Mutton Curry", "Mutton Korma", "Fish Curry", "Prawn Masala", "Prawn Curry", "Lamb Biryani", "Keema Matar"],
  "Rice & Biryani": ["Steamed Rice", "Jeera Rice", "Veg Biryani", "Chicken Biryani", "Mutton Biryani", "Veg Pulao", "Peas Pulao", "Lemon Rice", "Curd Rice"],
  Breads: ["Naan", "Butter Naan", "Garlic Naan", "Roti", "Tandoori Roti", "Paratha", "Lachha Paratha", "Puri", "Bhatura", "Kulcha"],
  "Salads & Raita": ["Green Salad", "Kachumber Salad", "Boondi Raita", "Cucumber Raita", "Mix Veg Raita", "Onion Raita"],
  Condiments: ["Pickle", "Papad", "Green Chutney", "Tamarind Chutney", "Mint Chutney", "Butter"],
  Desserts: ["Gulab Jamun", "Rasgulla", "Kheer", "Gajar Halwa", "Suji Halwa", "Jalebi", "Rabri", "Kulfi", "Ice Cream", "Phirni", "Ras Malai", "Ladoo", "Barfi", "Halwa"],
  Beverages: ["Lassi (Sweet)", "Lassi (Salted)", "Mango Lassi", "Chai", "Masala Chai", "Cold Coffee", "Fresh Lime Soda", "Mango Juice", "Watermelon Juice", "Coconut Water"],
};

const FLAT_FOOD = Object.values(FOOD_ITEMS).flat();
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function canonicalFood(raw) {
  const n = norm(raw);
  if (!n) return String(raw).trim();
  const compact = n.replace(/ /g, "");
  const exact = FLAT_FOOD.find((f) => norm(f).replace(/ /g, "") === compact);
  if (exact) return exact;
  if (n.length >= 4) {
    const hits = FLAT_FOOD.filter((f) => {
      const fn = norm(f);
      return fn.includes(n) || n.includes(fn);
    });
    if (hits.length === 1) return hits[0];
  }
  return String(raw).trim();
}

// Bali is UTC+8 with no DST.
export function baliToday() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function daysAgo(n, from = baliToday()) {
  return new Date(Date.parse(from) - n * 86400000).toISOString().slice(0, 10);
}

export function isCronRequest(req) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret) && req.headers["authorization"] === `Bearer ${secret}`;
}

async function sb(path, opts = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...opts,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      ...opts.headers,
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

export async function getRows(table, filter) {
  return (await sb(`${table}?${filter}&select=id,data`)) || [];
}

export async function dbUpsert(table, id, data) {
  await sb(table, {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ id, data }),
  });
}

export async function dbDelete(table, id) {
  await sb(`${table}?id=eq.${id}`, { method: "DELETE" });
}

export async function getMeta(number) {
  const rows = await getRows("wa_conversations", `id=eq.meta_${number}`);
  return rows[0]?.data || {};
}

export async function setMeta(number, patch, base) {
  const current = base || (await getMeta(number));
  await dbUpsert("wa_conversations", `meta_${number}`, { ...current, ...patch });
}

export function getManagers() {
  return [1, 2, 3, 4, 5, 6]
    .map((i) => ({
      number: (process.env[`MANAGER_${i}_NUMBER`] || "").replace(/\D/g, ""),
      name: process.env[`MANAGER_${i}_NAME`] || "Manager",
    }))
    .filter((m) => m.number);
}

// Management team (Mei, Vicky, Yuli, Bertha, Komang): can log visits via Chowky any time,
// but get no daily nudge, follow-up or weekly offer. Env: TEAM_n_NUMBER / TEAM_n_NAME (n = 1..8).
export function getTeam() {
  return [1, 2, 3, 4, 5, 6, 7, 8]
    .map((i) => ({
      number: (process.env[`TEAM_${i}_NUMBER`] || "").replace(/\D/g, ""),
      name: process.env[`TEAM_${i}_NAME`] || "Team",
      team: true,
    }))
    .filter((m) => m.number);
}

export const getVisitors = () => [...getManagers(), ...getTeam()];

export const mgrsOf = (v) => (Array.isArray(v.visitedBy) ? v.visitedBy : [v.visitedBy].filter(Boolean));

/* ---------- per-issue model ----------
   A visit keeps `issues: [{id,type,text,item?,issue?,severity?,status,assignee,todoId,
   resolvedAt,resolvedBy,note}]`. `findings`, `foodIssues` and `status` are kept in sync
   so visits.html keeps working. Older visits without `issues` are derived on read. */
export const PEOPLE = ["Pawan","Pooja","Arunabh","Akshat","Anahita","Mei","Bertha","Yuli","Vicky","Komang","Elva","Intan","Kartika"];
export const ISSUE_TYPES = ["food", "stock_out", "maintenance", "service", "cleanliness", "other"];

export function normalizeIssues(v) {
  if (Array.isArray(v.issues)) return v.issues;
  const base = { status: v.status === "resolved" ? "resolved" : "open", assignee: "", resolvedAt: v.resolvedAt || null, resolvedBy: v.resolvedBy || null, note: "" };
  const out = [];
  (v.findings || "").split(/;\s*/).map((x) => x.trim()).filter(Boolean)
    .forEach((text, i) => out.push({ ...base, id: `${v.id}_L${i}`, type: "other", text }));
  (v.foodIssues || []).forEach((f, i) =>
    out.push({ ...base, id: `${v.id}_F${i}`, type: "food", item: f.item, issue: f.issue, severity: f.severity || "minor", text: `${f.item}: ${f.issue}` }));
  return out;
}

export function makeIssue(raw) {
  const type = ISSUE_TYPES.includes(raw.type) ? raw.type : "other";
  const item = type === "food" || type === "stock_out" ? canonicalFood(String(raw.item || "").trim()) : "";
  let text = String(raw.text || "").trim();
  if (type === "food") text = `${item}: ${String(raw.issue || "").trim() || "issue"}`;
  if (type === "stock_out" && !text) text = `${item} out of stock`;
  const issue = {
    id: `i_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    type,
    text,
    status: "open",
    assignee: PEOPLE.includes(raw.assignee) ? raw.assignee : "",
    todoId: null, resolvedAt: null, resolvedBy: null, note: "",
  };
  if (item) issue.item = item;
  if (type === "food") {
    issue.issue = String(raw.issue || "").trim();
    issue.severity = ["minor", "major", "critical"].includes(raw.severity) ? raw.severity : "minor";
  }
  return text ? issue : null;
}

export function withIssues(v, issues, by) {
  const open = issues.some((i) => i.status === "open");
  const wasOpen = v.status === "open";
  const now = new Date().toISOString();
  return {
    ...v,
    issues,
    findings: issues.filter((i) => i.type !== "food").map((i) => i.text).join("; "),
    foodIssues: issues.filter((i) => i.type === "food").map((i) => ({ item: i.item, issue: i.issue, severity: i.severity })),
    status: open ? "open" : "resolved",
    resolvedAt: open ? null : wasOpen || !v.resolvedAt ? now : v.resolvedAt,
    resolvedBy: open ? null : wasOpen || !v.resolvedBy ? by || v.resolvedBy || null : v.resolvedBy,
  };
}

const fmtDay = (d) => `${+d.slice(8)} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+d.slice(5, 7) - 1]}`;

export async function createTodoFor(visit, issue, assignedBy) {
  const id = `vi_${issue.id}`;
  const own = issue.assignee === assignedBy;
  const text = issue.type === "stock_out"
    ? `[Visit] ${assignedBy} reported at ${visit.restaurant} on ${fmtDay(visit.visitDate)}: ${issue.text}. Please order / restock.`
    : own
    ? `[Visit] Follow up from your ${visit.restaurant} visit on ${fmtDay(visit.visitDate)}: ${issue.text}`
    : `[Visit] ${assignedBy} assigned this to you from their ${visit.restaurant} visit on ${fmtDay(visit.visitDate)} and asked you to fix: ${issue.text}`;
  await dbUpsert("todos", id, { id, assignee: issue.assignee, text, done: false, doneAt: "", due: daysAgo(-2), recurring: "", bigRock: false, visitId: visit.id, issueId: issue.id });
  return id;
}

export async function completeTodo(todoId) {
  if (!todoId) return;
  const rows = await getRows("todos", `id=eq.${todoId}`);
  const t = rows[0]?.data;
  if (t && !t.done) await dbUpsert("todos", todoId, { ...t, done: true, doneAt: new Date().toISOString() });
}

export async function getOpenFindings({ days = 60, limit = 25 } = {}) {
  const cutoff = daysAgo(days);
  const rows = await getRows("visits", "data->>status=eq.open");
  return rows
    .map((r) => ({ ...r.data, id: r.id }))
    .map((v) => ({ ...v, issues: normalizeIssues({ ...v }) }))
    .filter((v) => v.issues.some((i) => i.status === "open"))
    .filter((v) => (v.visitDate || "") >= cutoff)
    .sort((a, b) => (b.visitDate || "").localeCompare(a.visitDate || ""))
    .slice(0, limit);
}

export async function visitsSince(date) {
  const rows = await getRows("visits", `data->>visitDate=gte.${date}`);
  return rows.map((r) => ({ ...r.data, id: r.id }));
}

async function waPost(body) {
  const res = await fetch(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WA_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });
  const data = await res.json();
  if (!res.ok) console.error("WA send failed:", JSON.stringify(data));
  return data;
}

export function sendText(to, text) {
  return waPost({ to, type: "text", text: { body: text } });
}

export function sendTemplate(to, name, params) {
  return waPost({
    to,
    type: "template",
    template: {
      name,
      language: { code: process.env.WHATSAPP_TEMPLATE_LANG || "en" },
      components: [
        {
          type: "body",
          parameters: params.map((p) => ({ type: "text", text: String(p).replace(/\s+/g, " ").trim() })),
        },
      ],
    },
  });
}

// Outside the 24h window WhatsApp only accepts approved templates; the text fallback only works inside it.
export function sendProactive(to, templateEnvVar, params, textFallback) {
  const template = process.env[templateEnvVar];
  return template ? sendTemplate(to, template, params) : sendText(to, textFallback);
}
