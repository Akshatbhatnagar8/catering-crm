import { baliToday, getManagers, getMeta, setMeta, isCronRequest, mgrsOf, sendProactive, visitsSince } from "./_shared.js";

export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: "Unauthorized" });

  const today = baliToday();
  const todaysVisits = await visitsSince(today);
  const results = [];

  for (const manager of getManagers()) {
    const meta = await getMeta(manager.number);
    let skip = null;
    if (todaysVisits.some((v) => v.visitDate === today && mgrsOf(v).includes(manager.name))) skip = "already logged today";
    else if (meta.noVisitDate === today) skip = "said no visit today";
    else if (meta.lastInboundDate === today) skip = "already replied today";
    else if (meta.nudgedDate !== today) skip = "no nudge was sent today";
    else if (meta.followedUpDate === today) skip = "already followed up";
    if (skip) {
      results.push({ manager: manager.name, skipped: skip });
      continue;
    }

    const text = `Psst ${manager.name}, Chowky again 🥟 Today's visit is still not logged. Reply here to start, or say "no visit" if you didn't go.`;
    const result = await sendProactive(manager.number, "WHATSAPP_FOLLOWUP_TEMPLATE_NAME", [manager.name], text);
    await setMeta(manager.number, { followedUpDate: today }, meta);
    results.push({ manager: manager.name, result });
  }

  return res.status(200).json({ results });
}
