"use strict";
/**
 * תפריט מודרך (בועות): מייל / צ'אט, וכל שלב מחזיר אפשרויות לבחירה.
 * כל תשובה כוללת "say" - משפט קצר שהממשק מקריא בקול.
 * שליחה תמיד עוברת דרך טיוטה ואישור (אותו מנגנון כמו בשיחה החופשית).
 */
const express = require("express");
const ai = require("../ai");
const manager = require("../conversation/manager");
const speak = require("../conversation/speak");
const { PendingAction } = require("../conversation/state");
const gmail = require("../services/gmail");
const gchat = require("../services/chat");
const people = require("../services/people");
const contacts = require("../services/contacts");
const { authenticate, requireActive } = require("../users");
const { tracked } = require("../activity");
const { quota } = require("./general");

const router = express.Router();
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const scopeOf = (v) => (["private", "groups"].includes(v) ? v : null);

/** כל נתיב כאן: משתמש פעיל + מכסה + רישום ביומן + מודל AI מההגדרות */
function route(method, path, action, fn, opts = {}) {
  // opts.free: בלי מכסה ובלי רישום ביומן (למשל בדיקת הודעות חדשות כל כמה שניות בזמן התכתבות)
  const mw = opts.free ? [authenticate, requireActive] : [authenticate, requireActive, quota];
  router[method](path, ...mw, tracked(`guided.${action}`, async (req, res) => {
    ai.setModel(req.settings.aiModel);
    try {
      res.json(await fn(req, req.user.uid, req.body || {}, req.query || {}));
    } catch (e) {
      const out = manager.errorReply(e, req.user.uid);
      res.status(out.auth_required ? 401 : 502).json({ error: out.auth_required ? "google_auth_required" : out.error,
        detail: out.reply, auth_required: !!out.auth_required });
    }
  }, opts.free ? { log: false, count: false } : {}));
}

const when = (iso) => speak.when(iso) || "";
const mailItem = (m) => ({ id: m.id, from: m.from || m.from_email, email: m.from_email, subject: m.subject,
  when: when(m.date || ""), snippet: speak.cleanBody(m.snippet || "", 160), unread: !!m.unread });
const chatItem = (m) => ({ id: m.id, sender: m.sender, text: m.text || "", time: m.time || "", when: when(m.time || ""),
  space: m.space, space_name: m.space_name || "", links: m.links || [] });

function linksOf(msgs) {
  const seen = new Set(), out = [];
  for (const m of msgs) for (const l of m.links || []) if (!seen.has(l.url)) { seen.add(l.url); out.push(l); }
  return out.slice(0, 15);
}
const first = (label) => label.split(" (")[0];

// ---------- שמות ----------
route("post", "/people", "people", async (req, uid, b) => {
  const q = str(b.q, 100);
  let options;
  if (b.service === "chat") {
    options = (await people.chatSpaces(uid, q, scopeOf(b.scope))).map((o) => ({ label: o.label, value: o.space, private: o.private }));
  } else {
    options = (await people.gmailPeople(uid, q)).map((o) => ({ label: o.label, value: o.email, name: o.name }));
  }
  const variants = await people.variants(q);
  if (!options.length) {
    return { options: [], variants, say: `לא מצאתי אף אחד שדומה ל${q}. נסה שם אחר` + (b.service !== "chat" ? " או כתובת מייל." : ".") };
  }
  return { options, variants, say: "מצאתי: " + options.slice(0, 5).map((o) => first(o.label)).join(", ") + ". למי התכוונת?" };
});

// ---------- מייל ----------
route("post", "/mail/draft", "mail.draft", async (req, uid, b) => {
  const email = str(b.email, 200), body = str(b.body, 5000).trim();
  if (!email.includes("@") || !body) return { reply: "חסרה כתובת או תוכן.", say: "חסרה כתובת או תוכן." };
  if (gmail.isAutomated(email)) return { reply: "זו כתובת אוטומטית שלא מקבלת מיילים.", say: "זו כתובת אוטומטית שלא מקבלת מיילים." };
  const subject = manager.makeSubject(body);
  const name = str(b.name, 120) || email;
  const action = PendingAction.create("email", { to: email, name }, subject, body);
  const out = await manager.setDraft(uid, str(b.session_id, 64) || null, action, `מייל אל ${name}. הנושא: ${subject}`);
  return { ...out, say: out.reply };
});

route("post", "/mail/search", "mail.search", async (req, uid, b) => {
  const text = str(b.text, 300), email = str(b.email, 200);
  const parsed = await people.parseSearch(text);
  if (parsed.person && !email) {
    const opts = await people.gmailPeople(uid, parsed.person);
    if (!opts.length) return { stage: "results", results: [], word: parsed.word, say: `לא מצאתי שולח בשם ${parsed.person}.` };
    return { stage: "pick_person", word: parsed.word, person: parsed.person,
      options: opts.map((o) => ({ label: o.label, value: o.email })),
      say: `מי זה ${parsed.person}? ` + opts.slice(0, 5).map((o) => first(o.label)).join(", ") };
  }
  const q = parsed.word + (email ? ` from:${email}` : "");
  const results = (await gmail.listMessages(uid, q, 15)).map(mailItem);
  if (!results.length) return { stage: "results", results: [], word: parsed.word, say: `לא מצאתי מיילים עם ${parsed.word}.` };
  const say = `מצאתי ${results.length} מיילים עם ${parsed.word}. `
    + results.slice(0, 5).map((r, i) => `${i + 1}: מאת ${r.from}, ${r.when}, בנושא ${r.subject}.`).join(" ") + " איזה לקרוא?";
  return { stage: "results", results, word: parsed.word, say };
});

route("get", "/mail/unread", "mail.unread", async (req, uid, b, q) => {
  const category = gmail.CATEGORIES[q.category] !== undefined ? q.category : "general";
  const items = await gmail.unreadInCategory(uid, category, 30);
  const cat = gmail.CATEGORY_NAMES[category] || "";
  if (!items.length) return { results: [], say: category !== "general" ? `אין מיילים חדשים ב${cat}.` : "אין מיילים חדשים." };
  const results = items.map(mailItem);
  const senders = [...new Set(results.map((r) => r.from))];
  const where = category !== "general" ? ` ב${cat}` : "";
  const many = results.length >= 30 ? `לפחות ${results.length}` : String(results.length);
  return { results, say: `יש לך ${many} מיילים חדשים${where}, מ: ` + senders.slice(0, 8).join(", ") + ". ממי לקרוא?" };
});

route("post", "/mail/read", "mail.read", async (req, uid, b) => {
  const id = str(b.id, 100);
  const m = await gmail.getMessage(uid, id);
  if (m.unread) { try { await gmail.setRead(uid, id, true); } catch { /* לא קריטי */ } }
  m._d = "gmail";
  return { message: { ...mailItem(m), body: speak.cleanBody(m.body || "", 4000) }, say: speak.fullReply(m, "gmail"), links: m.links || [] };
});

// ---------- צ'אט ----------
route("get", "/chat/spaces", "chat.spaces", async (req, uid, b, q) => {
  const scope = scopeOf(q.scope), query = str(q.q, 100).trim();
  if (query) {
    const options = (await people.chatSpaces(uid, query, scope)).map((o) => ({ label: o.label, value: o.space }));
    return { options, say: options.length ? "מצאתי: " + options.slice(0, 5).map((o) => o.label).join(", ") + ". איזה?"
      : `לא מצאתי שיחה שדומה ל${query}.` };
  }
  const opts = await people.allSpaces(uid, scope);
  const what = scope === "groups" ? "קבוצות" : scope === "private" ? "שיחות פרטיות" : "שיחות";
  return { options: opts.map((o) => ({ label: o.label, value: o.space })),
    say: `יש לך ${opts.length} ${what}. אמור או הקלד שם, או בחר מהרשימה.` };
});

route("get", "/chat/unread-spaces", "chat.unread", async (req, uid, b, q) => {
  const rows = await gchat.unreadSpaces(uid, scopeOf(q.scope));
  const labels = new Map((await gchat.spaceLabels(uid)).map((l) => [l.space, l.name]));
  rows.sort((a, c) => (c.last_time > a.last_time ? 1 : c.last_time < a.last_time ? -1 : 0));
  const options = rows.map((r) => ({ label: `${labels.get(r.space) || r.space} (${r.count})`, value: r.space, name: labels.get(r.space) || r.space }));
  if (!options.length) return { options: [], say: "אין שיחות עם הודעות חדשות." };
  return { options, say: "יש הודעות חדשות ב: " + options.slice(0, 8).map((o) => o.name).join(", ") + ". איזו לפתוח?" };
});

route("post", "/chat/open", "chat.open", async (req, uid, b) => {
  const name = str(b.name, 200);
  const data = await gchat.openSpace(uid, str(b.space, 200));
  const msgs = data.messages.map(chatItem);
  const head = data.had_unread ? `הודעות חדשות ב${name}:` : `אין הודעות חדשות ב${name}. ההודעות האחרונות:`;
  const say = head + " " + msgs.map((m) => `${m.sender}: ${m.text.slice(0, 300)}.`).join(" ")
    + " אפשר לכתוב תשובה, ואני אעדכן כשמגיעה הודעה חדשה.";
  return { messages: msgs, last_time: data.last_time, say, links: linksOf(msgs) };
});

route("get", "/chat/poll", "chat.poll", async (req, uid, b, q) => {
  const after = str(q.after, 60);
  const msgs = (await gchat.messagesAfter(uid, str(q.space, 200), after)).map(chatItem);
  const me = await gchat.myNames(uid);
  const theirs = msgs.filter((m) => !me.has(m.sender));
  return { messages: msgs, say: theirs.map((m) => `הודעה חדשה מ${m.sender}: ${m.text.slice(0, 300)}.`).join(" "),
    last_time: msgs.length ? msgs[msgs.length - 1].time : after, links: linksOf(msgs) };
}, { free: true });

route("post", "/chat/history", "chat.history", async (req, uid, b) => {
  const n = Math.max(1, Math.min(parseInt(b.n, 10) || 10, 100));
  const msgs = (await gchat.lastMessages(uid, str(b.space, 200), n)).map(chatItem);
  const say = `${msgs.length} ההודעות האחרונות ב${str(b.name, 200)}, מהישנה לחדשה: `
    + msgs.map((m) => `${m.sender}, ${m.when}: ${m.text.slice(0, 300)}.`).join(" ");
  return { messages: msgs, say, links: linksOf(msgs) };
});

route("post", "/chat/draft", "chat.draft", async (req, uid, b) => {
  const space = str(b.space, 200), name = str(b.name, 200) || space, body = str(b.body, 4000).trim();
  if (!space || !body) return { reply: "חסר תוכן להודעה.", say: "חסר תוכן להודעה." };
  const action = PendingAction.create("chat", { space, name }, "", body);
  const out = await manager.setDraft(uid, str(b.session_id, 64) || null, action, `הודעה בצ'אט אל ${name}`);
  return { ...out, say: out.reply };
});

/** חיפוש מילה ישירות בהודעות של Google Chat. בשיחה מסוימת - בכל ההיסטוריה שלה. */
route("post", "/chat/search", "chat.search", async (req, uid, b) => {
  const text = str(b.text, 300), scope = scopeOf(b.scope), space = str(b.space, 200);
  const parsed = await people.parseSearch(text);
  if (parsed.person && !space) {
    const opts = await people.chatSpaces(uid, parsed.person, scope);
    if (opts.length) {
      return { stage: "pick_space", word: parsed.word, person: parsed.person,
        options: opts.map((o) => ({ label: o.label, value: o.space })), say: "באיזו שיחה? " + opts.slice(0, 5).map((o) => o.label).join(", ") };
    }
  }
  const r = await gchat.searchLive(uid, [parsed.word], { scope, spaces: space ? [space] : null });
  const results = r.results.slice(0, 20).map(chatItem);
  const note = r.complete ? "" : ` חיפשתי ב-${r.scanned_messages} ההודעות האחרונות. לחיפוש בכל ההיסטוריה - ציין שם של אדם או קבוצה.`;
  if (!results.length) return { stage: "results", results: [], word: parsed.word, say: `לא מצאתי הודעות עם ${parsed.word}.` + note };
  const say = `מצאתי ${results.length} הודעות עם ${parsed.word}. `
    + results.slice(0, 5).map((x, i) => `${i + 1}: ${x.sender} ב${x.space_name}, ${x.when}.`).join(" ") + " איזו לפתוח?" + note;
  return { stage: "results", results, word: parsed.word, say };
});

route("post", "/chat/context", "chat.context", async (req, uid, b) => {
  const time = str(b.time, 60);
  const rows = await gchat.contextLive(uid, str(b.space, 200), time, 4, 4);
  const msgs = rows.map((r) => ({ sender: r.sender, text: r.text, time: r.time, when: when(r.time), links: r.links || [] }));
  const say = `בשיחה ${str(b.space_name, 200)}, ${when(time)}: ` + msgs.map((m) => `${m.sender}: ${m.text.slice(0, 300)}.`).join(" ");
  return { messages: msgs, say, links: linksOf(msgs) };
});

/** לפני כניסה לשיחה או שליחה: מי זה בדיוק - מייל מוכר (אם יש) והודעה אחרונה, לאישור. */
route("get", "/chat/space-info", "chat.info", async (req, uid, b, q) => {
  const space = str(q.space, 200), name = str(q.name, 200);
  let emails = [];
  if (name) { try { emails = await people.emailsForName(uid, name); } catch { emails = []; } }
  let last = [];
  try { last = await gchat.lastMessages(uid, space, 1); } catch { last = []; }
  const sp = (await gchat.listSpaces(uid)).find((x) => x.space === space) || {};
  const priv = gchat.isPrivate(sp);
  const parts = [`${priv ? "שיחה פרטית" : "קבוצה"}: ${name}`];
  if (emails.length) parts.push("המייל: " + emails.join(", "));
  else if (priv) parts.push("אין לי את המייל שלו במאגר");
  if (last.length) {
    const l = last[last.length - 1];
    parts.push(`הודעה אחרונה מ${l.sender}, ${when(l.time)}: ${l.text.slice(0, 80)}`);
  }
  return { emails, say: parts.join(". ") + ". זה מי שהתכוונת?" };
});

// ---------- אנשי קשר ----------
route("post", "/contacts/parse-email", "contacts.parse", async (req, uid, b) => {
  const email = await people.parseSpokenEmail(str(b.text, 300));
  if (!email) return { email: null, say: "לא הצלחתי להבין את הכתובת. נסה שוב, למשל: איתמר שטרודל ג'ימייל נקודה קום." };
  const spelled = email.replace("@", " שטרודל ").replace(/\./g, " נקודה ");
  return { email, say: `הבנתי: ${email}. כלומר ${spelled}. נכון?` };
});

route("post", "/contacts/add", "contacts.add", async (req, uid, b) => {
  const email = str(b.email, 200), name = str(b.name, 80);
  if (!email.includes("@") || !name.trim()) return { ok: false, say: "הכתובת או השם לא תקינים." };
  const c = await contacts.addManual(uid, email, name);
  people.clearCache();
  return { ok: true, contact: c, say: `שמרתי את ${c.name} עם המייל ${c.email}.` };
});

route("get", "/contacts", "contacts.list", async (req, uid) => ({ contacts: await contacts.allContacts(uid) }));

route("post", "/contacts/remove", "contacts.remove", async (req, uid, b) => {
  await contacts.remove(uid, str(b.email, 200));
  return { ok: true };
});

module.exports = { router };
