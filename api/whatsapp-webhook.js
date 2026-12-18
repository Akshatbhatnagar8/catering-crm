import {
  RESTAURANTS,
  FOOD_ITEMS,
  canonicalFood,
  baliToday,
  getRows,
  dbUpsert,
  dbDelete,
  getMeta,
  setMeta,
  getManagers,
  getOpenFindings,
  visitsSince,
  sendText,
} from "./_shared.js";

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = "claude-haiku-5-5";
const MAX_TURNS = 5;

const TOOLS = [
  {
    name: "save_visit",
    description:
      "Save the finished visit log, one entry per outlet visited. Call once you have the outlet(s), what was observed, any food issues (may be empty) and the actions taken. Use an empty string for findings when there was nothing to report.",
    input_schema: {
      type: "object",
      properties: {
        visits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              restaurant: { type: "string", enum: RESTAURANTS },
              findings: { type: "string" },
              foodIssues: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    item: { type: "string" },
                    issue: { type: "string" },
                    severity: { type: "string", enum: ["minor", "major", "critical"] },
                  },
                  required: ["item", "issue", "severity"],
                },
              },
              improvements: { type: "string" },
            },
            required: ["restaurant", "findings", "foodIssues", "improvements"],
          },
        },
      },
      required: ["visits"],
    },
  },
  {
    name: "resolve_findings",
    description:
      "Mark earlier open findings as resolved. Only call when the manager clearly confirms they were fixed. Use the exact ids from the OPEN FINDINGS list.",
    input_schema: {
      type: "object",
      properties: {
        visit_ids: { type: "array", items: { type: "string" } },
        note: { type: "string", description: "Short note on what was done to fix it" },
      },
      required: ["visit_ids", "note"],
    },
  },
  {
    name: "update_visit",
    description:
      "Add extra observations to a visit already logged TODAY by this manager (see LOGGED TODAY). Use when the manager mentions something more after the visit was saved. Appends; never replaces.",
    input_schema: {
      type: "object",
      properties: {
        visit_id: { type: "string" },
        findings_add: { type: "string", description: "Extra observation to append" },
        foodIssues_add: {
          type: "array",
          items: {
            type: "object",
            properties: { item: { type: "string" }, issue: { type: "string" }, severity: { type: "string", enum: ["minor", "major", "critical"] } },
            required: ["item", "issue", "severity"],
          },
        },
        improvements_add: { type: "string", description: "Extra action taken" },
      },
      required: ["visit_id"],
    },
  },
  {
    name: "no_visit_today",
    description: "Record that the manager did not visit any outlet today, so no more reminders go out today.",
    input_schema: { type: "object", properties: {} },
  },
];

function buildSystem(name, today, open, mine = []) {
  const foodList = Object.entries(FOOD_ITEMS)
    .map(([cat, items]) => `${cat}: ${items.join(", ")}`)
    .join("\n");

  const openBlock = open.length
    ? open
        .map((v) => {
          const food = (v.foodIssues || []).map((f) => `${f.item} (${f.issue}, ${f.severity})`).join("; ");
          const findings = (v.findings || "").slice(0, 160);
          return `- id=${v.id} | ${v.restaurant} | ${v.visitDate} | ${[findings && `findings: ${findings}`, food && `food: ${food}`].filter(Boolean).join(" | ")}`;
        })
        .join("\n")
    : "(none)";

  return `You are the visit-logging assistant for The Chowk, an Indian catering restaurant group in Bali with four outlets: ${RESTAURANTS.join(", ")}. You are chatting on WhatsApp with ${name}, one of the managers. Today is ${today}.

Keep every message short (under 3 sentences), warm and professional. Ask one question at a time, and never re-ask something the manager already told you.

Flow:
1. Ask which outlet(s) they visited today. If they did not visit anywhere, call no_visit_today and say a brief goodbye.
2. Once you know an outlet, check OPEN FINDINGS below for that outlet. If there are any, mention up to 3 briefly and ask whether they have been fixed. For each one the manager clearly confirms as fixed, call resolve_findings with the exact ids and a short note. Do not mark anything resolved on a vague answer.
3. Ask what they observed today (food, service, cleanliness, staff, maintenance).
4. Ask about food quality issues: which dish, what was wrong, how serious (minor, major or critical). "None" is a valid answer.
5. Ask what action they took or instructed.
6. Call save_visit with one entry per outlet, then confirm in one sentence.

findings must list ONLY problems, each as a short separate phrase (e.g. "Marketing board outside broken"). Never record positives like "service was fine" or "everything else good" in findings.

"All good" or "nothing to report" is a valid visit: save it with empty findings, no food issues and empty improvements.

Dish names: when a dish matches one in this menu, use the exact menu name. Otherwise use the manager's own words.
${foodList}

LOGGED TODAY by ${name} (already saved):
${mine.length ? mine.map((v) => `- id=${v.id} | ${v.restaurant}`).join("\n") : "(none)"}

If the manager adds something about an outlet listed under LOGGED TODAY (e.g. "actually I also noticed..."), do NOT restart the flow or re-ask the outlet or food questions. Ask at most one short clarifying question if essential (for a dish: how serious), then call update_visit with that id and confirm in one sentence. Only call save_visit for an outlet NOT already listed there.

OPEN FINDINGS (earlier visits not yet resolved):
${openBlock}`;
}

// Thinking blocks are bound to the prompt/tools they were made with; drop them from history.
function stripThinking(messages) {
  return messages
    .map((m) =>
      m.role === "assistant" && Array.isArray(m.content)
        ? { ...m, content: m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") }
        : m
    )
    .filter((m) => !(Array.isArray(m.content) && m.content.length === 0));
}

async function callClaude(system, messages) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 1500, system, tools: TOOLS, messages: stripThinking(messages) }),
  });
  const data = await res.json();
  if (!data.content) throw new Error(`Claude error: ${JSON.stringify(data)}`);
  return data;
}

async function runTool(block, ctx) {
  const { manager, from, today } = ctx;
  const input = block.input || {};

  if (block.name === "save_visit") {
    const saved = [];
    for (const v of input.visits || []) {
      if (!RESTAURANTS.includes(v.restaurant)) continue;
      const foodIssues = (v.foodIssues || []).map((f) => ({
        item: canonicalFood(f.item),
        issue: f.issue,
        severity: ["minor", "major", "critical"].includes(f.severity) ? f.severity : "minor",
      }));
      const findings = (v.findings || "").trim();
      const clean = !findings && !foodIssues.length;
      const now = new Date().toISOString();
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}_${v.restaurant.slice(0, 3).toLowerCase()}`;
      await dbUpsert("visits", id, {
        id,
        visitedBy: [manager.name],
        restaurant: v.restaurant,
        visitDate: today,
        findings,
        foodIssues,
        improvements: (v.improvements || "").trim(),
        status: clean ? "resolved" : "open",
        createdAt: now,
        resolvedAt: clean ? now : null,
        resolvedBy: clean ? manager.name : null,
        source: "whatsapp",
      });
      saved.push(v.restaurant);
    }
    if (!saved.length) return { message: "Nothing saved: no valid outlet was given.", finished: false };
    return { message: `Saved visits for ${saved.join(", ")}.`, finished: true };
  }

  if (block.name === "resolve_findings") {
    const ids = (input.visit_ids || []).filter((i) => /^[\w-]+$/.test(i));
    const note = (input.note || "").trim();
    let count = 0;
    for (const id of ids) {
      const rows = await getRows("visits", `id=eq.${id}`);
      const v = rows[0]?.data;
      if (!v || v.status !== "open") continue;
      await dbUpsert("visits", id, {
        ...v,
        status: "resolved",
        improvements: [v.improvements, note].filter(Boolean).join(" | "),
        resolvedAt: new Date().toISOString(),
        resolvedBy: manager.name,
      });
      count++;
    }
    return { message: count ? `Marked ${count} finding(s) resolved.` : "No matching open findings found.", finished: false };
  }

  if (block.name === "update_visit") {
    const id = String(input.visit_id || "");
    if (!/^[\w-]+$/.test(id)) return { message: "Invalid visit id.", finished: false };
    const rows = await getRows("visits", `id=eq.${id}`);
    const v = rows[0]?.data;
    if (!v || v.visitDate !== today || !(v.visitedBy || []).includes(manager.name)) {
      return { message: "No such visit logged today by this manager.", finished: false };
    }
    const addFood = (input.foodIssues_add || []).map((f) => ({
      item: canonicalFood(f.item),
      issue: f.issue,
      severity: ["minor", "major", "critical"].includes(f.severity) ? f.severity : "minor",
    }));
    const updated = {
      ...v,
      findings: [v.findings, (input.findings_add || "").trim()].filter(Boolean).join("; "),
      foodIssues: [...(v.foodIssues || []), ...addFood],
      improvements: [v.improvements, (input.improvements_add || "").trim()].filter(Boolean).join("; "),
    };
    const hasIssue = Boolean(updated.findings || updated.foodIssues.length);
    if (hasIssue && updated.status === "resolved") {
      updated.status = "open";
      updated.resolvedAt = null;
      updated.resolvedBy = null;
    }
    await dbUpsert("visits", id, updated);
    return { message: `Updated the ${v.restaurant} visit.`, finished: true };
  }

  if (block.name === "no_visit_today") {
    if ((ctx.mine || []).length) {
      return { message: "The manager already logged a visit today, so nothing was recorded. Just say a brief goodbye.", finished: true };
    }
    await setMeta(from, { noVisitDate: today });
    await dbUpsert("wa_conversations", `novisit_${today}_${manager.name}`, { date: today, name: manager.name });
    return { message: "Recorded: no visit today.", finished: true };
  }

  return { message: `Unknown tool ${block.name}`, finished: false };
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode === "subscribe" && token === VERIFY_TOKEN) return res.status(200).send(challenge);
    return res.status(403).end();
  }

  if (req.method !== "POST") return res.status(405).end();

  const message = req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
  if (!message || message.type !== "text") return res.status(200).end();

  const from = message.from;
  const manager = getManagers().find((m) => m.number === from);
  if (!manager) {
    console.log("Ignoring message from a number that is not a configured manager");
    return res.status(200).end();
  }

  try {
    const today = baliToday();
    const meta = await getMeta(from);
    if (meta.lastMsgId === message.id) return res.status(200).end();
    await setMeta(from, { lastMsgId: message.id, lastInboundDate: today }, meta);

    const [convRows, open, todays] = await Promise.all([
      getRows("wa_conversations", `id=eq.${from}`),
      getOpenFindings(),
      visitsSince(today),
    ]);
    const mine = todays.filter((v) => v.visitDate === today && (v.visitedBy || []).includes(manager.name));
    let state = convRows[0]?.data;
    if (!state || state.date !== today || !Array.isArray(state.messages)) state = { date: today, messages: [] };
    state.messages.push({ role: "user", content: message.text.body.trim() });

    const system = buildSystem(manager.name, today, open, mine);
    const ctx = { manager, from, today, mine };
    let reply = "";
    let finished = false;

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const data = await callClaude(system, state.messages);
      state.messages.push({ role: "assistant", content: data.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") });

      const toolUses = data.content.filter((b) => b.type === "tool_use");
      const text = data.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (!toolUses.length) {
        reply = text;
        break;
      }

      const results = [];
      for (const block of toolUses) {
        const out = await runTool(block, ctx);
        if (out.finished) finished = true;
        results.push({ type: "tool_result", tool_use_id: block.id, content: out.message });
      }
      state.messages.push({ role: "user", content: results });
    }

    if (!reply) reply = finished ? "Logged, thank you!" : "Sorry, I lost track of that. Could you send it again?";

    if (finished) await dbDelete("wa_conversations", from);
    else await dbUpsert("wa_conversations", from, state);

    await sendText(from, reply);
  } catch (e) {
    console.error(e);
    await sendText(from, "Sorry, something went wrong on my side. Please send that again in a minute.");
  }

  return res.status(200).json({ status: "ok" });
}
