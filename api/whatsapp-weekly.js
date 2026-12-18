import { baliToday, getManagers, getMeta, isCronRequest, sendProactive, setMeta } from "./_shared.js";

// Monday: a short offer. The detailed review is sent when the manager replies yes
// (see send_weekly_review in whatsapp-webhook.js), inside the 24h reply window.
export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: "Unauthorized" });

  const recipient = getManagers().find((m) => /arunabh/i.test(m.name));
  if (!recipient) return res.status(200).json({ skipped: "no manager named Arunabh is configured" });

  const today = baliToday();
  const text = `Hey ${recipient.name}! Chowky here 🥟 Your weekly wrap-up is ready. Want a detailed review of what was found, what got fixed and what's still open? Just reply yes.`;
  const result = await sendProactive(recipient.number, "WHATSAPP_WEEKLY_TEMPLATE_NAME", [recipient.name], text);
  await setMeta(recipient.number, { weeklyOfferDate: today }, await getMeta(recipient.number));

  return res.status(200).json({ to: recipient.name, result });
}
