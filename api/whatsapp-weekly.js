import { baliToday, getManagers, getMeta, isCronRequest, sendProactive, setMeta } from "./_shared.js";

// Monday: a short offer to every manager. The detailed review is sent when they reply yes
// (see send_weekly_review in whatsapp-webhook.js), inside the 24h reply window.
export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: "Unauthorized" });

  const managers = getManagers();
  if (!managers.length) return res.status(200).json({ skipped: "no managers configured" });

  const today = baliToday();
  const results = [];
  for (const manager of managers) {
    const text = `Hey ${manager.name}! Chowky here 🥟 Your weekly wrap-up is ready. Want a detailed review of what was found, what got fixed and what's still open? Just reply yes.`;
    const result = await sendProactive(manager.number, "WHATSAPP_WEEKLY_TEMPLATE_NAME", [manager.name], text);
    await setMeta(manager.number, { weeklyOfferDate: today }, await getMeta(manager.number));
    results.push({ manager: manager.name, result });
  }

  return res.status(200).json({ results });
}
