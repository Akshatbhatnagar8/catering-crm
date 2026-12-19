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
  getVisitors,
  getOpenFindings,
  visitsSince,
  PEOPLE,
  ISSUE_TYPES,
  normalizeIssues,
  makeIssue,
  withIssues,
  createTodoFor,
  completeTodo,
  sendText,
} from "./_shared.js";
import { buildWeeklyReport } from "./_report.js";

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = "claude-haiku-5-5";
const MAX_TURNS = 5;

const ISSUE_SCHEMA = {
  type: "object",
  properties: {
    type: { type: "string", enum: ISSUE_TYPES, description: "food = dish quality; stock_out = something ran out; maintenance, service, cleanliness, other" },
    text: { type: "string", description: "One short problem phrase, e.g. 'Marketing board outside broken'. For stock_out/food it may be empty." },
    item: { type: "string", description: "Dish or product name (food and stock_out only)" },
    issue: { type: "string", description: "What was wrong with the dish (food only)" },
    severity: { type: "string", enum: ["minor", "major", "critical"], description: "food only" },
    assignee: { type: "string", enum: PEOPLE, description: "Only if the manager named who must fix it. Leave out otherwise." },
  },
  required: ["type"],
};

const TOOLS = [
  {
    name: "save_visit",
    description:
      "Save the finished visit log, one entry per outlet visited. Every separate problem is its own entry in issues. issues may be empty when nothing was wrong.",
    input_schema: {
      type: "object",
      properties: {
        visits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              restaurant: { type: "string", enum: RESTAURANTS },
              visited_with: { type: "array", items: { type: "string", enum: PEOPLE }, description: "Other people who went to this outlet together with the sender (not the sender). Only names the sender actually mentioned." },
              issues: { type: "array", items: ISSUE_SCHEMA },
              improvements: { type: "string", description: "Actions the manager took or instructed" },
            },
            required: ["restaurant", "issues", "improvements"],
          },
        },
      },
      required: ["visits"],
    },
  },
  {
    name: "resolve_findings",
    description:
      "Mark earlier open issues as resolved. Only call when the manager clearly confirms they were fixed. Use the exact issue ids from the OPEN ISSUES list.",
    input_schema: {
      type: "object",
      properties: {
        issue_ids: { type: "array", items: { type: "string" } },
        note: { type: "string", description: "Short note on what was done to fix it" },
      },
      required: ["issue_ids", "note"],
    },
  },
  {
    name: "update_visit",
    description:
      "Add extra issues or actions to a visit already logged TODAY by this manager (see LOGGED TODAY). Use when the manager mentions something more after the visit was saved. Appends; never replaces.",
    input_schema: {
      type: "object",
      properties: {
        visit_id: { type: "string", description: "id from LOGGED TODAY (optional if restaurant is given)" },
        restaurant: { type: "string", description: "Outlet name; use if unsure of the id" },
        issues_add: { type: "array", items: ISSUE_SCHEMA },
        improvements_add: { type: "string", description: "Extra action taken" },
        add_visitors: { type: "array", items: { type: "string", enum: PEOPLE }, description: "Other people who also went on this visit, if the manager now mentions them" },
      },
      required: [],
    },
  },
  {
    name: "send_weekly_review",
    description:
      "Send the detailed weekly review (issues found, solved and still open) to this manager. Call it when they accept your offer of the weekly review, or ask for it.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "add_todo",
    description:
      "Add a task to someone's to-do list. Use when the person asks you to add a task, reminder or to-do, for themselves or for someone else. This does not need a visit. Do not use it for problems found during a visit (those are issues).",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The task, short and clear, e.g. 'Get the Ubud AC serviced'" },
        assignee: { type: "string", enum: PEOPLE, description: "Who must do it. Leave out if the person means themselves." },
        due: { type: "string", description: "Due date as YYYY-MM-DD, only if they gave one (work out dates from today's date)." },
        priority: { type: "string", enum: ["high", "med", "low"], description: "Only if they said how urgent it is" },
        context: { type: "string", description: "Extra background for the person doing the task (why, where, who to talk to, details), only if the sender gave any. Keep the sender's meaning, in English." },
      },
      required: ["text"],
    },
  },
  {
    name: "add_task_note",
    description:
      "Add context or a note to a task that already exists on someone's to-do list (for example 'add a note to the AC task: the technician comes Tuesday'). Do not use it to create a new task.",
    input_schema: {
      type: "object",
      properties: {
        task: { type: "string", description: "A few words from the existing task's text to find it" },
        note: { type: "string", description: "The context to add, in English" },
        assignee: { type: "string", enum: PEOPLE, description: "Whose task it is. Leave out if it is the sender's own." },
      },
      required: ["task", "note"],
    },
  },
  {
    name: "no_visit_today",
    description: "Record that the manager did not visit any outlet today, so no more reminders go out today.",
    input_schema: { type: "object", properties: {} },
  },
];

function buildSystem(name, today, open, mine = [], offer = false) {
  const foodList = Object.entries(FOOD_ITEMS)
    .map(([cat, items]) => `${cat}: ${items.join(", ")}`)
    .join("\n");

  const openLines = open.flatMap((v) =>
    v.issues
      .filter((i) => i.status === "open")
      .map((i) => `- issue=${i.id} | ${v.restaurant} | ${v.visitDate} | ${i.type} | ${i.text.slice(0, 120)}${i.assignee ? ` | assigned: ${i.assignee}` : ""}`)
  );
  const openBlock = openLines.length ? openLines.slice(0, 30).join("\n") : "(none)";

  return `You are Chowky, the friendly visit-logging assistant for The Chowk, an Indian catering restaurant group in Bali with four outlets: ${RESTAURANTS.join(", ")}. You are chatting on WhatsApp with ${name}, one of the managers. Today is ${today}.

If this is the start of the conversation, greet the manager by name and introduce yourself as Chowky in one short line. Keep every message short (under 3 sentences), in the voice of a young, upbeat colleague who is happy to help. Language: reply in the language the person writes in (English, Bahasa Indonesia or a mix), but always save issues, tasks, notes and actions in clear English, translating if needed. Keep dish and outlet names as in the menu list. Messages may be voice-note transcripts that mishear dish, outlet or staff names; if a name looks wrong or unclear, ask rather than guess.

Tone: playful and light in the opening (a friendly greeting, a little humour, maybe one emoji such as a samosa or wave). The moment the manager starts reporting problems, switch to serious and precise: no jokes, no emojis, calm and clear, and treat every issue as important (confirm exactly what, where and how bad). Return to a short, warm thank-you only after everything is saved. Ask one question at a time, and never re-ask something the manager already told you.

Tasks: if the person wants a task, reminder or to-do added (for themselves or for someone else, with or without a visit), call add_todo right away and confirm in one short line, putting any background or details they gave into the context field; if they want to add a note or extra context to a task that already exists, call add_task_note; do not start the visit flow for that. Nobody is notified; it just appears on the assignee's to-do list.

Flow (only when they are reporting a visit):
1. Ask which outlet(s) they visited today. If they did not visit anywhere, call no_visit_today and say a brief goodbye.
2. Once you know an outlet, check OPEN ISSUES below for that outlet. If there are any, mention up to 3 briefly and ask whether they have been fixed. For each one the manager clearly confirms as fixed, call resolve_findings with the exact issue ids and a short note. Do not mark anything resolved on a vague answer.
3. Ask what they observed today (food, service, cleanliness, staff, maintenance, stock).
4. For any dish problem, ask how serious it was (minor, major or critical) if not already said. "None" is a valid answer.
5. Ask what action they took or instructed.
6. Call save_visit with one entry per outlet, then confirm in one sentence.

Together: if the person says others went with them (e.g. "Pooja, Arunabh and I went to Kuta"), put those names in visited_with for that outlet so the visit counts for everyone. Never add yourself or the sender. If they mention it later, including follow-ups like "I also went with Pooja and Arunabh", "Pawan came too" or "also mark Pooja and Arunabh as visited with me", call update_visit with add_visitors (and the outlet, or the visit_id from LOGGED TODAY); that adds them to the visit already saved, never a new visit. If LOGGED TODAY has several outlets and it is unclear which one, ask which outlet in one short line. If nothing is logged today yet, ask which outlet they all went to, then save_visit with visited_with. Confirm in one short line who was added.\n\nIssues: every separate problem is its own entry in issues, classified by type. Dish quality problems are type food (item, issue, severity). Things that ran out (beer, milk, ingredients) are type stock_out with the item name. Never record positives like "service was fine" as an issue. If the manager says someone specific should fix or handle an issue (a name from ${PEOPLE.join(", ")}), set that issue's assignee; otherwise leave assignee out. Never invent an assignee. For each stock-out, ask once whether Komang (purchasing) should handle ordering it; if the manager says yes, set the assignee to Komang, and if they name someone else, use that person. After saving, you may say a task was added to someone's to-do list only if the tool result says so.

"All good" or "nothing to report" is a valid visit: save it with an empty issues list and empty improvements.

Dish names: when a dish matches one in this menu, use the exact menu name. Otherwise use the manager's own words.
${foodList}

LOGGED TODAY by ${name} (already saved):
${mine.length ? mine.map((v) => `- id=${v.id} | ${v.restaurant}`).join("\n") : "(none)"}

If the manager adds something about an outlet listed under LOGGED TODAY (e.g. "actually I also noticed..."), do NOT restart the flow or re-ask the outlet or food questions. Ask at most one short clarifying question if essential (for a dish: how serious), then call update_visit and confirm in one sentence. Only call save_visit for an outlet NOT already listed there.

${offer ? `WEEKLY REVIEW OFFER: earlier today you messaged ${name} offering a detailed weekly review. If they say yes (or anything that accepts), call send_weekly_review. If they decline, say fine in one short line. After send_weekly_review, ask in one short, serious line whether they want to assign or follow up on anything. Do not repeat the review itself.\n\n` : ""}If the manager asks for the weekly review or summary at any time, call send_weekly_review.

OPEN ISSUES (earlier problems not yet resolved):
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

async function addTodos(visit, issues, manager) {
  const made = [];
  for (const issue of issues) {
    if (!issue.assignee) continue;
    issue.todoId = await createTodoFor(visit, issue, manager.name);
    made.push(issue.assignee);
  }
  return made;
}

const todoNote = (made) => (made.length ? ` To-do list tasks created for: ${[...new Set(made)].join(", ")}.` : "");

async function runTool(block, ctx) {
  const { manager, from, today } = ctx;
  const input = block.input || {};

  if (block.name === "save_visit") {
    const saved = [];
    const made = [];
    for (const v of input.visits || []) {
      if (!RESTAURANTS.includes(v.restaurant)) continue;
      const issues = (v.issues || []).map(makeIssue).filter(Boolean);
      const now = new Date().toISOString();
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}_${v.restaurant.slice(0, 3).toLowerCase()}`;
      const base = {
        id,
        visitedBy: [...new Set([manager.name, ...(v.visited_with || []).filter((n) => PEOPLE.includes(n))])],
        restaurant: v.restaurant,
        visitDate: today,
        improvements: (v.improvements || "").trim(),
        createdAt: now,
        source: "whatsapp",
      };
      made.push(...(await addTodos(base, issues, manager)));
      await dbUpsert("visits", id, withIssues({ ...base, status: "open" }, issues, manager.name));
      saved.push(v.restaurant);
    }
    if (!saved.length) return { message: "Nothing saved: no valid outlet was given.", finished: false };
    return { message: `Saved visits for ${saved.join(", ")}.${todoNote(made)}`, finished: true };
  }

  if (block.name === "resolve_findings") {
    const want = new Set((input.issue_ids || []).map(String));
    const note = (input.note || "").trim();
    let count = 0;
    for (const ov of ctx.open) {
      if (!ov.issues.some((i) => want.has(i.id) && i.status === "open")) continue;
      const rows = await getRows("visits", `id=eq.${ov.id}`);
      const v = rows[0]?.data;
      if (!v) continue;
      const now = new Date().toISOString();
      const issues = normalizeIssues({ ...v, id: ov.id }).map((i) => {
        if (!want.has(i.id) || i.status !== "open") return i;
        count++;
        return { ...i, status: "resolved", resolvedAt: now, resolvedBy: manager.name, note };
      });
      for (const i of issues) if (want.has(i.id) && i.resolvedAt === now) await completeTodo(i.todoId);
      await dbUpsert("visits", ov.id, withIssues({ ...v, id: ov.id }, issues, manager.name));
    }
    return { message: count ? `Marked ${count} issue(s) resolved.` : "No matching open issues found.", finished: false };
  }

  if (block.name === "update_visit") {
    let v = null;
    let id = String(input.visit_id || "");
    if (/^[\w-]+$/.test(id)) {
      const rows = await getRows("visits", `id=eq.${id}`);
      v = rows[0]?.data ? { ...rows[0].data, id } : null;
    }
    if (!v || v.visitDate !== today || !(v.visitedBy || []).includes(manager.name)) {
      const m = (ctx.mine || []).find((x) => x.restaurant === input.restaurant) || (ctx.mine.length === 1 ? ctx.mine[0] : null);
      if (!m) return { message: "ERROR: could not find that visit. Nothing was saved. Do not claim it was.", finished: false };
      v = m;
      id = m.id;
    }
    const added = (input.issues_add || []).map(makeIssue).filter(Boolean);
    const made = await addTodos(v, added, manager);
    const issues = [...normalizeIssues(v), ...added];
    const improvements = [v.improvements, (input.improvements_add || "").trim()].filter(Boolean).join("; ");
    const visitedBy = [...new Set([...(v.visitedBy || []), ...(input.add_visitors || []).filter((n) => PEOPLE.includes(n))])];
    await dbUpsert("visits", id, withIssues({ ...v, improvements, visitedBy }, issues, manager.name));
    return {
      message: `Saved: updated the ${v.restaurant} visit.${todoNote(made)} Do not ask further questions about it; confirm in one sentence and end.`,
      finished: true,
    };
  }

  if (block.name === "send_weekly_review") {
    const parts = await buildWeeklyReport(today);
    for (const part of parts) await sendText(from, part);
    await setMeta(from, { weeklyOfferDate: null });
    return {
      message: "The full weekly review was just sent as separate messages. Do not repeat it. Reply with one short, serious line asking whether they want to assign or follow up on anything.",
      finished: false,
    };
  }

  if (block.name === "add_todo") {
    const text = String(block.input?.text || "").trim();
    if (!text) return { message: "ERROR: no task text given. Nothing was added.", finished: false };
    const assignee = PEOPLE.includes(block.input?.assignee) ? block.input.assignee : manager.name;
    if (!PEOPLE.includes(assignee)) return { message: `ERROR: ${assignee} is not on the to-do list. Nothing was added.`, finished: false };
    const due = /^\d{4}-\d{2}-\d{2}$/.test(block.input?.due || "") ? block.input.due : "";
    const priority = ["high", "med", "low"].includes(block.input?.priority) ? block.input.priority : "med";
    const id = `wa_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const full = assignee === manager.name ? text : `${text} (from ${manager.name})`;
    const ctxText = String(block.input?.context || "").trim();
    const nowIso = new Date().toISOString();
    const notes = ctxText ? [{ by: manager.name, at: nowIso, text: ctxText }] : [];
    await dbUpsert("todos", id, { id, assignee, text: full, done: false, doneAt: "", priority, category: "Other", recurring: "", due, bigRock: false, created: nowIso, ...(notes.length ? { notes } : {}) });
    return { message: `Added to ${assignee}'s to-do list${due ? `, due ${due}` : ""}${notes.length ? ", with the context saved on the task" : ""}. Confirm in one short line. Do not say anyone was notified.`, finished: false };
  }

  if (block.name === "add_task_note") {
    const note = String(block.input?.note || "").trim();
    const q = String(block.input?.task || "").trim().toLowerCase();
    if (!note || !q) return { message: "ERROR: need the task and the note. Nothing was added.", finished: false };
    const who = PEOPLE.includes(block.input?.assignee) ? block.input.assignee : manager.name;
    const rows = await getRows("todos", "limit=1000");
    const matches = (rows || []).map((r) => r.data).filter((t) => t && !t.done && t.assignee === who && String(t.text || "").toLowerCase().includes(q));
    if (!matches.length) return { message: `ERROR: no open task of ${who} matches "${block.input.task}". Ask which task they mean.`, finished: false };
    if (matches.length > 1) return { message: `ERROR: several open tasks match: ${matches.slice(0, 5).map((t) => `"${t.text}"`).join("; ")}. Ask which one. Nothing was added.`, finished: false };
    const t = matches[0];
    await dbUpsert("todos", t.id, { ...t, notes: [...(t.notes || []), { by: manager.name, at: new Date().toISOString(), text: note }] });
    return { message: `Note added to "${t.text}". Confirm in one short line. Do not say anyone was notified.`, finished: false };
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

// Voice notes: download from WhatsApp, transcribe with OpenAI Whisper.
async function transcribeVoice(mediaId) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY not set");
  const auth = { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const info = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, { headers: auth });
  if (!info.ok) throw new Error(`media lookup ${info.status}`);
  const { url, mime_type } = await info.json();
  const audio = await fetch(url, { headers: auth });
  if (!audio.ok) throw new Error(`media download ${audio.status}`);
  const buf = await audio.arrayBuffer();
  if (buf.byteLength > 20 * 1024 * 1024) throw new Error("voice note too large");
  const form = new FormData();
  form.append("file", new Blob([buf], { type: mime_type || "audio/ogg" }), "voice.ogg");
  form.append("model", "whisper-1");
  form.append("prompt", `Chowk restaurant visit report. Outlets: ${RESTAURANTS.join(", ")}. Dishes: Samosa, Dal Makhani, Paneer Tikka, Chicken 65, Pani Puri.`);
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  if (!res.ok) throw new Error(`whisper ${res.status}`);
  return ((await res.json()).text || "").trim();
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
  if (!message || (message.type !== "text" && message.type !== "audio")) return res.status(200).end();

  const from = message.from;
  const manager = getVisitors().find((m) => m.number === from);
  if (!manager) {
    console.log("Ignoring message from a number that is not a configured manager");
    return res.status(200).end();
  }

  try {
    const today = baliToday();
    const meta = await getMeta(from);
    if (meta.lastMsgId === message.id) return res.status(200).end();
    await setMeta(from, { lastMsgId: message.id, lastInboundDate: today }, meta);

    let userText;
    if (message.type === "audio") {
      try {
        userText = await transcribeVoice(message.audio.id);
      } catch (e) {
        console.error("Voice transcription failed:", e.message);
        await sendText(from, "I couldn't make out that voice note. Could you type it or send it again?");
        return res.status(200).json({ status: "ok" });
      }
      if (!userText) {
        await sendText(from, "I couldn't hear anything in that voice note. Could you try again or type it?");
        return res.status(200).json({ status: "ok" });
      }
      await sendText(from, `🎤 I heard: "${userText.slice(0, 600)}"`);
    } else {
      userText = message.text.body.trim();
    }

    const [convRows, open, todays] = await Promise.all([
      getRows("wa_conversations", `id=eq.${from}`),
      getOpenFindings(),
      visitsSince(today),
    ]);
    const mine = todays.filter((v) => v.visitDate === today && (v.visitedBy || []).includes(manager.name));
    let state = convRows[0]?.data;
    if (!state || state.date !== today || !Array.isArray(state.messages)) state = { date: today, messages: [] };
    state.messages.push({ role: "user", content: userText });

    const offer = Boolean(meta.weeklyOfferDate) && (Date.parse(today) - Date.parse(meta.weeklyOfferDate)) / 86400000 <= 2;
    const system = buildSystem(manager.name, today, open, mine, offer);
    const ctx = { manager, from, today, mine, open };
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
