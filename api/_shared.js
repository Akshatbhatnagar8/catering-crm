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
  return [1, 2, 3]
    .map((i) => ({
      number: (process.env[`MANAGER_${i}_NUMBER`] || "").replace(/\D/g, ""),
      name: process.env[`MANAGER_${i}_NAME`] || "Manager",
    }))
    .filter((m) => m.number);
}

export const mgrsOf = (v) => (Array.isArray(v.visitedBy) ? v.visitedBy : [v.visitedBy].filter(Boolean));

export async function getOpenFindings({ days = 60, limit = 25 } = {}) {
  const cutoff = daysAgo(days);
  const rows = await getRows("visits", "data->>status=eq.open");
  return rows
    .map((r) => ({ ...r.data, id: r.id }))
    .filter((v) => (v.findings && v.findings.trim()) || (v.foodIssues && v.foodIssues.length))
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
