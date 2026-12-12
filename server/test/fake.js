"use strict";
/** הגדרות בדיקה: מנוע AI מזויף ושירותי Google מזויפים - הבדיקות לא נוגעות בחשבון אמיתי ולא ב-Firestore. */
const ai = require("../src/ai");
const gmail = require("../src/services/gmail");
const gchat = require("../src/services/chat");
const people = require("../src/services/people");
const manager = require("../src/conversation/manager");
const { MemoryStore } = require("../src/conversation/state");
const { AIError } = require("../src/errors");

const UID = "testuser123";

const MAILS = [
  { id: "m1", thread_id: "t1", from: "Hadar Cohen", from_email: "hadar@example.com", to: "me", subject: "פגישה מחר",
    date: "2026-12-09T10:00:00+00:00", timestamp: 2000, snippet: "נתראה", unread: true },
  { id: "m2", thread_id: "t2", from: "Hadar Cohen", from_email: "hadar@example.com", to: "me", subject: "חשבונית",
    date: "2026-12-08T10:00:00+00:00", timestamp: 1000, snippet: "מצורף", unread: false },
];
const CONTACTS = [{ name: "Hadar Cohen", email: "hadar@example.com" }, { name: "Yossi Levi", email: "yossi@example.com" },
  { name: "Yossi Mizrahi", email: "ym@example.com" }];
const CHAT_MSGS = [{ id: "c1", space: "spaces/A", sender: "דני", text: "מה קורה", time: "2026-12-09T10:00:00Z" },
  { id: "c2", space: "spaces/A", sender: "אני", text: "הכל טוב", time: "2026-12-09T09:00:00Z" }];

const originals = new Map();
function patch(obj, key, fn) {
  if (!originals.has(obj)) originals.set(obj, {});
  const o = originals.get(obj);
  if (!(key in o)) o[key] = obj[key];
  obj[key] = fn;
}
function restore() {
  for (const [obj, o] of originals) for (const k of Object.keys(o)) obj[k] = o[k];
  originals.clear();
}

function setup() {
  restore();
  people.clearCache();
  const fake = { plans: {}, calls: [], sent: [], queries: [], patch };
  patch(ai, "chat", async (messages, { json = false } = {}) => {
    if (fake.aiDown) throw new AIError("down");
    fake.calls.push(messages);
    let text = messages[messages.length - 1].content;
    if (json) {
      text = text.includes("הבקשה: ") ? text.split("הבקשה: ").slice(1).join("הבקשה: ") : text;
      return JSON.stringify(fake.plans[text] || { action: "chat" });
    }
    if (messages[0].content.startsWith("כתוב מחדש")) return "אני מגיע בעוד עשרים דקות";
    return "תשובה: " + text.slice(0, 300);
  });
  manager.setStore(new MemoryStore());
  patch(gmail, "listMessages", async (uid, query = "") => {
    fake.queries.push(query);
    return MAILS.filter(() => query.includes("hadar") || query.includes("inbox") || !query).map((m) => ({ ...m }));
  });
  patch(gmail, "getMessage", async (uid, id) => ({ ...MAILS.find((m) => m.id === id), body: "גוף ההודעה המלא" }));
  patch(gmail, "setRead", async (uid, id) => ({ id }));
  patch(gmail, "searchPeople", async () => CONTACTS);
  patch(gmail, "sendEmail", async (uid, to, subject, body) => { fake.sent.push([to, subject, body]); return { id: "x" }; });
  patch(gchat, "sendMessage", async (uid, space, text) => { fake.sent.push([space, text]); return { id: "y" }; });
  patch(gchat, "findSpaces", async (uid, q) => (["דני", "יוסי"].includes(q)
    ? [{ space: "spaces/A", name: q, aliases: [q], email: "", score: 1.0 }] : []));
  patch(gchat, "myNames", async () => new Set(["אני"]));
  patch(gchat, "recentMessages", async () => CHAT_MSGS.map((m) => ({ ...m })));
  return fake;
}

const ask = (sid, text) => manager.handle(UID, sid, text);

module.exports = { setup, restore, ask, UID, MAILS, CONTACTS, CHAT_MSGS, patch };
