const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;
const WA_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

const RESTAURANTS = ["Ubud", "Sanur", "Jimbaran", "Kuta"];

const SYSTEM_PROMPT = `You are a friendly operations assistant for The Chowk, an Indian catering restaurant group in Bali with 4 outlets: Ubud, Sanur, Jimbaran, and Kuta.

Your job is to collect a restaurant visit log from a manager via WhatsApp. Keep messages SHORT and conversational — this is WhatsApp, not a form.

Collect this information in a natural conversation:
1. Which restaurant(s) did they visit? (Ubud, Sanur, Jimbaran, Kuta)
2. What did they observe? (findings — quality, service, cleanliness, staff, maintenance)
3. Any food quality issues? If yes, ask which dishes and what was wrong (they can say "no" to skip)
4. What improvements or actions did they take or instruct?

Once you have everything, confirm with a brief summary and say you've logged it.

Rules:
- Keep each message under 3 sentences
- Be warm and professional
- If they say "nothing to report" or "all good", that's a valid visit — log it with no findings
- When you have enough info, output EXACTLY this JSON on its own line (nothing else on that line):
SAVE_VISIT:{"restaurant":"Ubud","findings":"...","foodIssues":[],"improvements":"..."}

For foodIssues use format: [{"item":"Dal Makhani","issue":"Too salty","severity":"major"}]
Severity options: minor, major, critical
Restaurant can be a comma-separated list if they visited multiple.`;

async function getConversationState(from) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/wa_conversations?id=eq.${from}&select=data`,
    { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } }
  );
  const rows = await res.json();
  return rows?.[0]?.data || { messages: [], stage: "greeting" };
}

async function saveConversationState(from, state) {
  await fetch(`${SUPABASE_URL}/rest/v1/wa_conversations`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify({ id: from, data: state }),
  });
}

async function clearConversation(from) {
  await fetch(`${SUPABASE_URL}/rest/v1/wa_conversations?id=eq.${from}`, {
    method: "DELETE",
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
  });
}

async function saveVisit(from, visitData) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const restaurants = visitData.restaurant.split(",").map((r) => r.trim());
  const visitDate = new Date().toISOString().slice(0, 10);

  // map manager name from phone number
  const MANAGER_MAP = {
    [process.env.MANAGER_1_NUMBER]: process.env.MANAGER_1_NAME || "Manager",
    [process.env.MANAGER_2_NUMBER]: process.env.MANAGER_2_NAME || "Manager",
    [process.env.MANAGER_3_NUMBER]: process.env.MANAGER_3_NAME || "Manager",
  };
  const managerName = MANAGER_MAP[from] || "Manager";

  for (const restaurant of restaurants) {
    const visitId = id + "_" + restaurant.toLowerCase().slice(0, 3);
    await fetch(`${SUPABASE_URL}/rest/v1/visits`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify({
        id: visitId,
        data: {
          id: visitId,
          visitedBy: [managerName],
          restaurant,
          visitDate,
          findings: visitData.findings || "",
          foodIssues: visitData.foodIssues || [],
          improvements: visitData.improvements || "",
          status: "open",
          createdAt: new Date().toISOString(),
          resolvedAt: null,
          resolvedBy: null,
          source: "whatsapp",
        },
      }),
    });
  }
}

async function sendWhatsAppMessage(to, text) {
  const waRes = await fetch(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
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
  });
  const waData = await waRes.json();
  console.log("WA send result:", JSON.stringify(waData));
}

export default async function handler(req, res) {
  // Webhook verification
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode === "subscribe" && token === VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).end();
  }

  if (req.method !== "POST") return res.status(405).end();

  const body = req.body;
  const entry = body?.entry?.[0];
  const change = entry?.changes?.[0];
  const message = change?.value?.messages?.[0];

  if (!message || message.type !== "text") return res.status(200).end();

  const from = message.from;
  const userText = message.text.body.trim();

  // Load conversation history
  const state = await getConversationState(from);
  state.messages.push({ role: "user", content: userText });

  // Call Claude via direct API fetch
  const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-5-20251101",
      max_tokens: 500,
      system: SYSTEM_PROMPT,
      messages: state.messages,
    }),
  });
  const claudeData = await claudeRes.json();
  const assistantText = claudeData.content?.[0]?.text;
  if (!assistantText) {
    console.error("Claude error:", JSON.stringify(claudeData));
    return res.status(200).end();
  }

  // Check if Claude wants to save a visit
  const saveMatch = assistantText.match(/SAVE_VISIT:(\{.*\})/);
  if (saveMatch) {
    try {
      const visitData = JSON.parse(saveMatch[1]);
      await saveVisit(from, visitData);
      await clearConversation(from);
      // Send the message without the JSON line
      const cleanMsg = assistantText.replace(/SAVE_VISIT:\{.*\}/, "").trim();
      await sendWhatsAppMessage(from, cleanMsg || "✅ Visit logged! See you tomorrow.");
    } catch (e) {
      await sendWhatsAppMessage(from, "✅ Visit logged! Thanks.");
      await clearConversation(from);
    }
  } else {
    state.messages.push({ role: "assistant", content: assistantText });
    await saveConversationState(from, state);
    await sendWhatsAppMessage(from, assistantText);
  }

  res.status(200).json({ status: "ok" });
}
