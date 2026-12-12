"use strict";
/**
 * מבין בקשות בשפה חופשית: ה-AI מחזיר תוכנית פעולה מובנית, והקוד בודק ומתקן אותה.
 * ה-AI רק מבין. הוא לא מבצע, לא מאשר שליחה ולא ממציא תוצאות.
 */
const fs = require("node:fs");
const path = require("node:path");
const ai = require("../ai");
const { AIError } = require("../errors");
const commands = require("./commands");
const { ilDayKey } = require("../util");

const PROMPT = fs.readFileSync(path.join(__dirname, "planner_prompt.txt"), "utf8");
const ACTIONS = new Set(["list", "read", "ask_about_current", "send", "reply", "summarize", "repeat", "cancel", "chat", "ask_history"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRIVATE = /(פרטי|פרטיים|פרטיות|אישי|אישיים)/;
const GROUPS = /(קבוצות|בקבוצות|מהקבוצות|הקבוצות)/;
const REPLY_RE = /(?:תענה|תעני|ענה|תגיב|תחזיר|תחזירי)\s+(?:לו|לה|להם)(?:\s+תשובה)?\s*(.*)$/;
const MAIL_WORDS = /(מייל|אימייל|דואר|תיבה|ג'?ימייל|gmail)/i;
const CHAT_WORDS = /(צ'?אט|צ׳אט|chat|קבוצה|קבוצת)/i;

function contextText(results, index) {
  if (!results.length) return "אין הודעות מוצגות כרגע.";
  const lines = [`מוצגת רשימה של ${results.length} הודעות:`];
  results.slice(0, 6).forEach((m, i) => {
    const src = m._d === "chat" ? "צ'אט" : "מייל";
    const who = m.from || m.sender || "?";
    const what = m.subject || String(m.text || "").slice(0, 40);
    lines.push(`${i + 1}. ${src} מאת ${who}: ${what}`);
  });
  const cur = results[Math.min(index, results.length - 1)];
  lines.push(`ההודעה הנוכחית: מספר ${index + 1}, מאת ${cur.from || cur.sender}`);
  return lines.join("\n");
}

/** מונע המצאת שמות: לפחות מילה אחת מהשם חייבת להופיע במשפט. */
function nameInText(name, text) {
  const words = String(name).split(/\s+/).filter((w) => w.length >= 2);
  return words.some((w) => text.includes(w) || (w.length >= 4 && text.includes(w.slice(1))));
}

const PERSON_Q = /(?:^|\s)(?:מה|מתי|למה|האם|מה עוד)\s+(\S+(?:\s\S+)?)\s+(?:רוצה|כתב|כתבה|שלח|שלחה|אמר|אמרה|ענה|ענתה|שאל|שאלה|מבקש|מבקשת|צריך|צריכה)(?:\s|$|\?)/;
const PRONOUNS = new Set(["הוא", "היא", "הם", "הן", "זה", "זו", "זאת", "אתה", "את", "אני", "הוא לי", "היא לי"]);

/** 'מה אשר רוצה ממני?' -> 'אשר'. כינויים (הוא/היא) לא נחשבים שם. */
function personFromQuestion(text) {
  const m = PERSON_Q.exec(commands.clean(text));
  if (!m) return null;
  const name = m[1].trim();
  return PRONOUNS.has(name) || PRONOUNS.has(name.split(/\s+/)[0]) ? null : name;
}

function toInt(v) {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? null : n;
}

/** בודק את התוכנית שה-AI החזיר ומתקן טעויות נפוצות של מודל קטן. */
function normalizePlan(plan, text) {
  const t = commands.clean(text);
  let action = ACTIONS.has(plan.action) ? plan.action : "chat";
  let person = String(plan.person || "").trim() || null;
  if (person && (commands.NOT_NAMES.has(person) || !nameInText(person, t))) person = null;
  const aiBody = String(plan.body || "").trim();
  // התוכן נלקח מהמילים המקוריות של המשתמש - ה-AI רק מצביע על ההתחלה
  let body = commands.anchorBody(aiBody, t) || commands.body(aiBody) || null;
  const email = commands.findEmail(text);
  // השירות נקבע רק לפי המילים שנאמרו. בלי מייל/צ'אט במשפט - בודקים בשניהם (auto)
  let service = "auto";
  if (MAIL_WORDS.test(t) && !CHAT_WORDS.test(t)) service = "gmail";
  else if (CHAT_WORDS.test(t) && !MAIL_WORDS.test(t)) service = "chat";
  else if (["gmail", "chat"].includes(plan.service) && !["list", "read", "send", "summarize"].includes(plan.action)) service = plan.service;
  const when = ["today", "yesterday", "week"].includes(plan.when) ? plan.when : null;
  const count = toInt(plan.count);
  const index = toInt(plan.index);
  const topic = String(plan.topic || "").trim() || null;

  const m = REPLY_RE.exec(t);
  if (m) {  // "תחזיר לו תשובה ש..." - תמיד תשובה להודעה הנוכחית
    action = "reply"; person = null;
    body = commands.body(m[1]) || body;
  }
  if (action === "send") {
    const fb = commands.isSendCommand(t) ? commands.parseSend(t) : {};
    person = person || fb.person || null;
    body = body || fb.body || null;
  }
  if (email && ["send", "list", "read"].includes(action)) {
    person = email;
    if (body && body.includes(email)) body = null;
  }
  let scope = ["private", "groups"].includes(plan.scope) ? plan.scope : null;
  if ((PRIVATE.test(t) && CHAT_WORDS.test(t)) || /צ'?אטים פרטיים|שיחות פרטיות/.test(t)) scope = "private";
  else if (GROUPS.test(t) && !PRIVATE.test(t)) scope = "groups";
  if (scope && service === "auto") service = "chat";
  const dateFrom = DATE.test(String(plan.date_from || "")) ? plan.date_from : null;
  const dateTo = DATE.test(String(plan.date_to || "")) ? plan.date_to : null;
  return {
    action, service, person, topic, scope, date_from: dateFrom, date_to: dateTo,
    unread: !!plan.unread, when, count: count ? Math.max(1, Math.min(count, 10)) : null,
    index, body, question: plan.question || text,
  };
}

async function plan(text, results, index) {
  const msgs = [
    { role: "system", content: PROMPT },
    { role: "user", content: `היום: ${ilDayKey()}\nההקשר הנוכחי: ${contextText(results, index)}\n\nהבקשה: ${text}` },
  ];
  let raw;
  try {
    raw = ai.parseJson(await ai.chat(msgs, { json: true, temperature: 0 }));
  } catch (e) {
    if (!(e instanceof AIError)) throw e;
    return fallback(text);   // ה-AI לא זמין - ניתוח בכללים
  }
  const out = normalizePlan(raw, text);
  // נאמר שם של אדם שאינו השולח של ההודעה המוצגת - מחפשים אותו, לא עונים על ההודעה המוצגת
  const named = personFromQuestion(text);
  if (named) {
    const cur = results.length ? results[Math.min(index, results.length - 1)] : {};
    const curSender = `${cur.from || ""} ${cur.sender || ""} ${cur.space_name || ""}`;
    if (!nameInText(named, curSender)) {
      out.person = out.person || named;
      if (["ask_about_current", "chat"].includes(out.action)) {
        out.action = "list";
        out.count = out.count || 1;
      }
    }
  }
  return out;
}

/** כשה-AI לא זמין: ניתוח בסיסי בכללים. */
function fallback(text) {
  const old = commands.parse(text) || { intent: "chat" };
  const mapping = { list_recent: "list", from_person: "list", search_body: "list", search_topic: "list",
    unread: "list", send_message: "send", reply: "reply", summarize: "summarize" };
  return normalizePlan({
    action: mapping[old.intent] || "chat", service: old.service, person: old.person,
    topic: old.topic || old.query, unread: old.intent === "unread", count: old.count, body: old.body,
  }, text);
}

module.exports = { plan, fallback, normalizePlan, contextText, personFromQuestion, nameInText };
