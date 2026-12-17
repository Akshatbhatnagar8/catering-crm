const WA_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;

const MANAGERS = [
  { number: process.env.MANAGER_1_NUMBER, name: process.env.MANAGER_1_NAME || "there" },
  { number: process.env.MANAGER_2_NUMBER, name: process.env.MANAGER_2_NAME || "there" },
  { number: process.env.MANAGER_3_NUMBER, name: process.env.MANAGER_3_NAME || "there" },
].filter((m) => m.number);

async function sendWhatsAppMessage(to, text) {
  const res = await fetch(
    `https://graph.facebook.com/v19.0/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${WA_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body: text },
      }),
    }
  );
  return res.json();
}

export default async function handler(req, res) {
  // Only allow cron calls or GET for testing
  if (req.method !== "GET" && req.headers["authorization"] !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const results = [];
  for (const manager of MANAGERS) {
    const msg = `Hi ${manager.name}! 👋 Did you visit any of The Chowk restaurants today? If yes, reply and I'll help you log your visit and findings.`;
    const result = await sendWhatsAppMessage(manager.number, msg);
    results.push({ manager: manager.name, result });
  }

  res.status(200).json({ sent: results.length, results });
}
