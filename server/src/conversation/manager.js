"use strict";
/**
 * מנהל השיחה: הבנה (AI) -> בדיקה -> ביצוע מול ה-API האמיתי -> תשובה מבוססת נתונים.
 *
 * עקרונות:
 * - ה-AI מבין את הבקשה ומחזיר תוכנית. הוא לא ממציא תוצאות ולא מאשר שליחה.
 * - תשובות על הודעות נבנות מהנתונים האמיתיים (speak.js), לא מניסוח חופשי של המודל.
 * - שליחה תמיד עוברת דרך טיוטה ואישור מפורש; כל שינוי בטיוטה דורש אישור חדש.
 */
const ai = require("../ai");
const { AIError, AuthError, isGoogleApiError, isNetworkError, googleStatus } = require("../errors");
const commands = require("./commands");
const planner = require("./planner");
const rules = require("./rules");
const speak = require("./speak");
const { PendingAction, FirestoreStore } = require("./state");
const { isAmbiguous, rankCandidates, score: nameScore } = require("../names");
const { ilParts, ilDayKey, ilDayKeyOffset, parseIso, uniq } = require("../util");
const gmail = require("../services/gmail");
const gchat = require("../services/chat");
const people = require("../services/people");
const ctx = require("../context");
const { isInvalidGrant, forget } = require("../googleAuth");

const SMALLTALK_PROMPT = "אתה NEXUS, עוזר קולי אישי בעברית, בשפה מכובדת ונקייה. "
  + "ענה במשפט אחד או שניים קצרים, בעברית פשוטה ותקינה, בלי markdown ובלי אימוג'י. "
  + "אל תמציא עובדות. אם לא ידוע לך - אמור שאינך יודע. "
  + "לעולם אל תענה מהזיכרון על מיילים או הודעות - הם נבדקים רק דרך המערכת. "
  + "היכולות שלך: לבדוק מיילים והודעות צ'אט, לקרוא אותם, לחפש לפי אדם, נושא או תאריך, "
  + "לסכם, ולהכין מייל או הודעה לשליחה - תמיד באישור. "
  + "אינך יכול למחוק הודעות. השעה והתאריך עכשיו: __NOW__.";
const ANSWER_PROMPT = "ענה בעברית, במשפט אחד או שניים, על שאלת המשתמש לגבי ההודעה שבנתונים. "
  + "השתמש רק במה שכתוב בנתונים. אם התשובה לא שם - אמור שזה לא כתוב. בלי markdown.";
const HISTORY_PROMPT = "אתה עוזר אישי. ענה בעברית פשוטה על שאלת המשתמש לפי ההודעות מההיסטוריה שבנתונים. "
  + "ציין מי כתב ומתי (תאריך). השתמש רק במה שכתוב בנתונים - אל תמציא. "
  + "אם התשובה לא נמצאת בנתונים, אמור בפשטות שלא מצאת. עד 4 משפטים, בלי markdown.";
const SUMMARY_PROMPT = "סכם בעברית פשוטה ובקצרה את ההודעות שבנתונים: מי כתב ומה העיקר בכל אחת, במשפט לכל הודעה. "
  + "השתמש רק במה שכתוב בנתונים. בלי markdown.";

let _store = null;
const _locks = new Map();

function store() { if (!_store) _store = new FirestoreStore(); return _store; }
function setStore(s) { _store = s; }

const reply = (text, extra = {}) => ({ reply: text, ...extra });

function nowText() {
  const p = ilParts(new Date());
  return `${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}/${p.year} ${p.hour}:${p.minute}`;
}

function clip(items, nBody = 1500) {
  const keys = ["from", "sender", "subject", "date", "time", "snippet", "text", "body", "space_name"];
  return items.map((it) => {
    const d = {};
    for (const k of keys) if (k in it) d[k] = it[k];
    if ("body" in d) d.body = speak.cleanBody(d.body, nBody);
    return d;
  });
}

async function aiAnswer(system, question, data) {
  const msgs = [{ role: "system", content: system },
    { role: "user", content: `שאלה: ${question}\nנתונים: ${JSON.stringify(data)}` }];
  try {
    return (await ai.chat(msgs, { temperature: 0.2 })).trim() || null;
  } catch (e) {
    if (e instanceof AIError) return null;
    throw e;
  }
}

// ---------- זיהוי אנשים ----------
function variantsOf(person) {
  const out = [];
  const p = String(person || "").trim();
  if (p) {
    out.push(p);
    if (/^[להמ]/.test(p) && p.length > 3) out.push(p.slice(1));
  }
  return uniq(out);
}

function best(rankedLists) {
  const merged = new Map();
  for (const ranked of rankedLists) {
    for (const r of ranked) {
      const key = r.email || r.space;
      if (!merged.has(key) || r.score > merged.get(key).score) merged.set(key, r);
    }
  }
  return [...merged.values()].sort((a, b) => b.score - a.score);
}

/** השם כפי שנאמר + בלי אות שימוש (ל/ה/מ) + איותים בעברית ובאנגלית. */
async function allVariants(person) {
  const out = [];
  for (const v of variantsOf(person)) {
    out.push(v);
    out.push(...await people.variants(v));
  }
  return uniq(out).slice(0, 8);
}

async function gmailPeople(uid, person) {
  const names = await allVariants(person);
  const contacts = (await gmail.searchPeople(uid, names)).filter((c) => !gmail.isAutomated(c.email));
  return best(names.map((n) => rankCandidates(n, contacts)));
}

async function chatPeople(uid, person) {
  const lists = [];
  for (const n of await allVariants(person)) lists.push(await gchat.findSpaces(uid, n));
  return best(lists);
}

function askChoice(s, kind, options, plan) {
  options = options.slice(0, 4);
  s.choice = { kind, options, plan };
  const labels = options.map((o) => {
    const name = o.name || "", email = o.email || "";
    return name && email ? `${name} (${email})` : (name || email);
  });
  const listing = labels.map((l, i) => `${i + 1}: ${l}`).join(". ");
  return reply(`מצאתי כמה אפשרויות. ${listing}. למי התכוונת?`, { choices: labels });
}

/** מחזיר {service, target} או {ask}. service יכול להיות auto. */
async function resolve(s, plan, service) {
  const person = plan.person;
  if (person.includes("@")) {
    if (gmail.isAutomated(person)) return { ask: reply("זו כתובת אוטומטית שלא מקבלת מיילים. למי לשלוח?") };
    return { service: "gmail", target: { email: person, name: person } };
  }
  const chat = ["chat", "auto"].includes(service) ? await chatPeople(s.uid, person) : [];
  const mail = ["gmail", "auto"].includes(service) ? await gmailPeople(s.uid, person) : [];
  let ranked;
  if (service === "auto") {
    // לא נאמר מייל או צ'אט: מעדיפים את ההתאמה הטובה יותר; בשוויון - צ'אט (שם מתכתבים בשוטף)
    if (chat.length && (!mail.length || chat[0].score >= mail[0].score)) { service = "chat"; ranked = chat; }
    else { service = "gmail"; ranked = mail; }
  } else {
    ranked = service === "chat" ? chat : mail;
  }
  if (!ranked.length) {
    const where = { chat: "בצ'אט", gmail: "באנשי הקשר במייל" }[service] || "";
    return { ask: reply(`לא מצאתי ${where} אף אחד בשם ${person}.`.replace(/ {2}/g, " ")) };
  }
  if (isAmbiguous(ranked)) return { ask: askChoice(s, service, ranked, plan) };
  return { service, target: ranked[0] };
}

// ---------- הבאת הודעות ----------
const slash = (key) => key.replace(/-/g, "/");

function gmailQuery(plan, email = "") {
  const q = [];
  if (email) q.push(`from:${email}`);
  if (plan.topic) q.push(plan.topic);
  if (plan.unread) q.push("is:unread");
  if (!email && !plan.topic) q.push("in:inbox");
  const today = ilDayKey();
  if (plan.when === "today") q.push(`after:${slash(today)}`);
  else if (plan.when === "yesterday") q.push(`after:${slash(ilDayKeyOffset(1))} before:${slash(today)}`);
  else if (plan.when === "week") q.push("newer_than:7d");
  return q.join(" ");
}

function inWhen(m, when) {
  if (!when) return true;
  const dt = parseIso(m.time || "");
  if (!dt) return false;
  const key = ilParts(dt).key;
  if (when === "today") return key === ilDayKey();
  if (when === "yesterday") return key === ilDayKeyOffset(1);
  return key >= ilDayKeyOffset(7);
}

function ts(m) {
  if (m.timestamp) return +m.timestamp / 1000;
  const d = parseIso(m.time || m.date || "");
  return d ? d.getTime() / 1000 : 0;
}

/** מסדר מהישן לחדש. חדשות - מתחילים מהישנה ביותר; רשימה רגילה - N האחרונות. */
function arrange(items, plan) {
  const ordered = [...items].sort((a, b) => ts(a) - ts(b));
  const count = plan.count || (plan.person ? 1 : 3);
  if (plan.unread) return { ordered, start: 0, shown: ordered.slice(0, count) };
  const start = Math.max(0, ordered.length - count);
  return { ordered, start, shown: ordered.slice(start) };
}

/** הודעות צ'אט שלא נקראו והוקראו - מסמנים כנקראו עד האחרונה שהוקראה בכל שיחה. */
async function markChatHeard(uid, items) {
  const last = new Map();
  for (const m of items) {
    if (m._d === "chat" && m._unread && m.space && m.time) {
      if (!last.has(m.space) || m.time > last.get(m.space)) last.set(m.space, m.time);
    }
  }
  for (const [space, t] of last) {
    try { await gchat.markReadUntil(uid, space, t); } catch (e) { console.warn("chat mark read failed:", e.name); }
  }
}

function tag(items, domain) { items.forEach((m) => { m._d = domain; }); return items; }

/** מחזיר {items} או {ask}. */
async function fetchItems(s, plan) {
  const uid = s.uid;
  let service = plan.service;
  const n = Math.max(plan.count || 0, 10);
  if (plan.person) {
    const r = await resolve(s, plan, service);
    if (r.ask) return { ask: r.ask };
    service = r.service;
    const target = r.target;
    if (service === "chat") {
      let items = await gchat.recentMessages(uid, target.space, n);
      items.forEach((m) => { m.space_name = target.name; });
      // בשיחה עם אדם - רק מה שהוא כתב (לא מה שאני כתבתי)
      const me = await gchat.myNames(uid);
      const aliases = (target.aliases && target.aliases.length ? target.aliases : [target.name]).filter((a) => !me.has(a));
      const theirs = items.filter((m) => !me.has(m.sender) && aliases.some((a) => a && nameScore(a, m.sender) >= 0.85));
      items = (theirs.length ? theirs : items).filter((m) => inWhen(m, plan.when));
      return { items: tag(items, "chat") };
    }
    const items = await gmail.listMessages(uid, gmailQuery(plan, target.email), n);
    return { items: tag(items, "gmail") };
  }
  if (service === "chat") {
    let items;
    if (plan.unread) {
      items = await gchat.unreadMessages(uid, Math.max(n, 30), plan.scope);
      items.forEach((m) => { m._unread = true; });
    } else if (plan.topic) {
      const spaces = (await chatPeople(uid, plan.topic)).filter((sp) => sp.score >= 0.85);
      if (spaces.length) {   // "מה אמרו בקבוצה של הסרטים" - נושא שהוא שם של קבוצה
        items = await gchat.recentMessages(uid, spaces[0].space, n);
        items.forEach((m) => { m.space_name = spaces[0].name; });
      } else {
        items = await gchat.searchMessages(uid, plan.topic, "", 30, n);
      }
    } else {
      items = await gchat.searchMessages(uid, "", "", 10, Math.max(n, 30), plan.scope);
    }
    const me = await gchat.myNames(uid);
    items = items.filter((m) => inWhen(m, plan.when) && !me.has(m.sender));   // בלי ההודעות שלי
    return { items: tag(items, "chat") };
  }
  let q = gmailQuery(plan);
  if (plan.unread && !plan.when) q += " newer_than:14d";   // מתחילים מהישן שלא נקרא - בשבועיים האחרונים
  const items = await gmail.listMessages(uid, q, plan.unread ? 30 : n);
  return { items: tag(items, "gmail") };
}

function show(s, items, plan) {
  s.domain = items.length ? items[0]._d : plan.service;
  if (!items.length) {
    s.results = []; s.index = 0; s.start = 0;
    const mail = plan.service !== "chat";
    if (plan.unread) return reply(mail ? "אין מיילים חדשים שלא נקראו." : "אין הודעות חדשות שלא נקראו.");
    return reply(mail ? "לא מצאתי מיילים מתאימים." : "לא מצאתי הודעות מתאימות.");
  }
  const { ordered, start, shown } = arrange(items, plan);
  s.results = ordered; s.index = start; s.start = start;
  const kind = plan.unread ? "unread" : "list";
  return reply(speak.listReply(shown, shown.length, s.domain, kind, ordered.length));
}

async function full(uid, m) {
  if ((m._d || "gmail") === "gmail" && !("body" in m)) {
    const f = await gmail.getMessage(uid, m.id);
    f._d = "gmail";
    if (f.unread) {
      try { await gmail.setRead(uid, m.id, true); } catch { console.warn("mark read failed"); }
    }
    return f;
  }
  return m;
}

// ---------- פעולות ----------
async function doList(s, plan) {
  const r = await fetchItems(s, plan);
  if (r.ask) return r.ask;
  const out = show(s, r.items, plan);
  if (s.domain === "chat" && r.items.length) {   // בצ'אט ההודעות מוקראות במלואן ברשימה - נחשבות כנקראו
    await markChatHeard(s.uid, arrange(r.items, plan).shown);
  }
  return out;
}

async function doRead(s, plan) {
  let intro = "";
  if (plan.person || plan.topic || plan.unread || plan.when) {
    const r = await fetchItems(s, plan);
    if (r.ask) return r.ask;
    if (!r.items.length) return show(s, r.items, plan);
    const { ordered, start } = arrange(r.items, { ...plan, count: plan.count || 1 });
    s.results = ordered; s.index = start; s.start = start; s.domain = ordered[0]._d;
    if (plan.unread && ordered.length > 1) {
      const noun = s.domain === "chat" ? "הודעות" : "מיילים";
      const many = ordered.length >= 30 ? `לפחות ${ordered.length}` : String(ordered.length);
      intro = `יש לך ${many} ${noun} שלא נקראו. מתחיל מהישן ביותר. `;
    }
  }
  if (plan.index && s.results.length) {
    const shown = s.results.slice(s.start);
    let i = plan.index;
    i = i < 0 ? shown.length - 1 : i - 1;
    if (!(i >= 0 && i < shown.length)) return reply(`ברשימה יש רק ${shown.length} הודעות.`);
    s.index = s.start + i;
  }
  return readCurrent(s, intro);
}

/** מקריא את ההודעה הנוכחית במלואה, מסמן כנקראה, ומציע להמשיך להודעה הבאה (החדשה יותר). */
async function readCurrent(s, intro = "") {
  const cur = s.current();
  if (!cur) return reply("עוד לא הבאתי הודעה. ממי או על מה לחפש?");
  const f = await full(s.uid, cur);
  s.results[s.index] = f;
  await markChatHeard(s.uid, [f]);
  let text = intro + speak.fullReply(f, f._d || s.domain);
  const remaining = s.results.length - s.index - 1;
  const nLinks = (f.links || []).length;
  if (nLinks) {   // קודם שואלים על הקישורים; ההמשך להודעה הבאה יוצע אחרי
    text += `. יש בהודעה ${nLinks === 1 ? "קישור אחד" : `${nLinks} קישורים`}. להציג אותם?`;
    return reply(text);
  }
  if (remaining > 0) text += remaining > 1 ? `. נשארו עוד ${remaining}. לעבור להבא?` : ". נשארה עוד אחת. לעבור להבא?";
  return reply(text);
}

async function doAsk(s, plan, text) {
  const cur = s.current();
  if (!cur) return reply("לא מוצגת כרגע הודעה. איזו הודעה לבדוק?");
  const f = await full(s.uid, cur);
  s.results[s.index] = f;
  const answer = await aiAnswer(ANSWER_PROMPT, text, clip([f])[0]);
  return reply(answer || speak.fullReply(f, f._d || s.domain));
}

async function doSummarize(s, plan, text) {
  if (plan.person || plan.topic || plan.unread || plan.when || !s.results.length) {
    const r = await fetchItems(s, plan);
    if (r.ask) return r.ask;
    s.results = r.items; s.index = 0;
  }
  const items = s.results.slice(0, 5);
  if (!items.length) return reply("אין הודעות לסכם.");
  const fulls = [];
  for (const m of items) fulls.push(await full(s.uid, m));
  const answer = await aiAnswer(SUMMARY_PROMPT, text, clip(fulls, 800));
  return reply(answer || speak.listReply(fulls, fulls.length, fulls[0]._d || "gmail"));
}

function setPending(s, action, desc) {
  s.pending = action;
  return reply(`הכנתי ${desc}. התוכן: ${action.body}. לשלוח?`, { pending_action: action.public() });
}

/** נושא קצר ושלם: המשפט הראשון, עד 6 מילים, בלי לחתוך באמצע מילה. */
function makeSubject(body, maxWords = 6) {
  const first = body.trim().split(/[.!?\n,]/)[0].trim();
  const words = first.split(/\s+/).filter(Boolean);
  if (words.length > maxWords) return words.slice(0, maxWords).join(" ") + "...";
  return first || body.trim().slice(0, 40);
}

function draft(service, target, body, subject = null) {
  if (service === "chat") {
    return [PendingAction.create("chat", { space: target.space, name: target.name }, "", body), `הודעה בצ'אט אל ${target.name}`];
  }
  const aiSubject = String(subject || "").trim();
  const n = aiSubject.split(/\s+/).filter(Boolean).length;
  const subj = n > 0 && n <= 7 ? aiSubject : makeSubject(body);
  const name = target.name || target.email;
  const where = name === target.email ? "" : ` (${target.email})`;
  return [PendingAction.create("email", { to: target.email, name }, subj, body), `מייל אל ${name}${where}. הנושא: ${subj}`];
}

async function doSend(s, plan) {
  if (!plan.person) { s.partial = { ...plan, need: "person" }; return reply("למי לשלוח?"); }
  if (!plan.body) { s.partial = { ...plan, need: "body" }; return reply("מה לכתוב?"); }
  const r = await resolve(s, plan, plan.service);
  if (r.ask) {
    if (!s.choice) {   // לא נמצא נמען - שומרים את התוכן ומבקשים שם אחר או כתובת
      s.partial = { ...plan, need: "person", person: null, tried: plan.person };
      r.ask.reply += " אפשר להגיד שם אחר או כתובת מייל.";
    }
    return r.ask;
  }
  return setPending(s, ...draft(r.service, r.target, plan.body, plan.subject));
}

async function doReply(s, plan, text) {
  const cur = s.current();
  if (!cur) return doSend(s, plan, text);
  if (!plan.body) { s.partial = { ...plan, need: "body" }; return reply("מה לענות?"); }
  const body = plan.body;
  if (cur._d === "chat") {
    const name = cur.space_name || cur.sender;
    return setPending(s, PendingAction.create("chat", { space: cur.space, name }, "", body), `תשובה בצ'אט אל ${name}`);
  }
  const to = cur.from_email;
  if (!to || gmail.isAutomated(to)) return reply("להודעה הזו אי אפשר לענות - היא נשלחה מכתובת אוטומטית.");
  let subject = cur.subject || "";
  subject = subject.toLowerCase().startsWith("re:") ? subject : `Re: ${subject}`;
  return setPending(s, PendingAction.create("email", { to, name: cur.from || to }, subject, body),
    `תשובה במייל אל ${cur.from || to}, בנושא ${subject}`);
}

async function doChat(s) {
  const msgs = [{ role: "system", content: SMALLTALK_PROMPT.replace("__NOW__", nowText()) }];
  for (const [r, t] of s.history.slice(-8)) msgs.push({ role: r, content: t });
  return reply((await ai.chat(msgs, { temperature: 0.3 })).trim());
}

/** שאלה על העבר: חיפוש ישיר ב-Google Chat וב-Gmail, ואז ה-AI עונה רק לפי מה שנמצא. */
async function doHistory(s, plan, text) {
  const uid = s.uid;
  const words = (plan.topic || "").split(/\s+/).filter(Boolean).length
    ? plan.topic.split(/\s+/).filter(Boolean) : text.split(/\s+/).filter((w) => w.length >= 3);
  const person = plan.person || "";
  const found = [];
  let note = "";
  if (["chat", "auto"].includes(plan.service)) {
    let spaces = null;
    if (person) {
      const opts = await people.chatSpaces(uid, person, plan.scope);
      spaces = opts.slice(0, 2).filter((o) => o.score >= 0.8).map((o) => o.space);
      if (!spaces.length) spaces = null;
    }
    let r = await gchat.searchLive(uid, words, { scope: plan.scope, spaces, after: plan.date_from || "", before: plan.date_to || "" });
    if (!r.results.length && spaces && (plan.date_from || plan.date_to)) {
      r = await gchat.searchLive(uid, words, { scope: plan.scope, spaces });
    }
    if (!r.complete) note = ` (חיפשתי ב-${r.scanned_messages} הודעות אחרונות; לחיפוש בכל ההיסטוריה ציין שם של אדם או שיחה)`;
    for (const h of r.results.slice(0, 8)) {
      let around;
      try { around = await gchat.contextLive(uid, h.space, h.time, 2, 2); } catch { around = [h]; }
      for (const m of around) found.push({ ...m, space_name: h.space_name || "", source: "צ'אט" });
    }
  }
  if (["gmail", "auto"].includes(plan.service) && words.length) {
    let q = words.slice(0, 4).join(" OR ");
    if (plan.date_from) q += ` after:${slash(plan.date_from)}`;
    if (plan.date_to) q += ` before:${slash(plan.date_to)}`;
    try {
      for (const m of (await gmail.listMessages(uid, q, 5)).slice(0, 5)) {
        found.push({ source: "מייל", sender: m.from, time: m.date, text: `${m.subject}: ${m.snippet}` });
      }
    } catch (e) {
      console.warn("history gmail search failed:", e.name);
    }
  }
  if (!found.length) return reply("לא מצאתי הודעות על זה." + note);
  const seen = new Set(), data = [];
  for (const m of found.sort((a, b) => ((a.time || "") > (b.time || "") ? 1 : (a.time || "") < (b.time || "") ? -1 : 0))) {
    const key = JSON.stringify([m.time, m.sender, String(m.text || "").slice(0, 40)]);
    if (seen.has(key)) continue;
    seen.add(key);
    data.push({ "מקור": m.source, "שיחה": m.space_name || "", "מאת": m.sender, "תאריך": String(m.time || "").slice(0, 10),
      "טקסט": String(m.text || "").slice(0, 400) });
  }
  const answer = await aiAnswer(HISTORY_PROMPT, plan.question || text, data.slice(-80));
  return reply((answer || "מצאתי הודעות קשורות, אבל לא הצלחתי לנסח תשובה. נסה לשאול שוב.") + note);
}

const ACTIONS = { ask_history: doHistory, list: doList, read: doRead, ask_about_current: doAsk, summarize: doSummarize,
  send: doSend, reply: doReply, chat: doChat };

async function runPlan(s, plan, text) {
  if (plan.action === "cancel") { s.partial = null; return reply("בסדר."); }
  if (plan.action === "repeat") return reply(s.last_reply || "עוד לא אמרתי כלום.");
  return (ACTIONS[plan.action] || doChat)(s, plan, text);
}

// ---------- אישור / ביטול ----------
async function executePending(s, actionId) {
  const p = s.pending;
  if (!p || p.id !== actionId) return reply("אין פעולה מתאימה שממתינה לאישור.");
  if (p.compute() !== p.digest) {   // הגנה: התוכן או הנמען השתנו מאז ההצגה
    s.pending = null;
    return reply("התוכן השתנה מאז שהוצג, ולכן לא שלחתי. נסח שוב.");
  }
  s.pending = null;
  try {
    if (p.kind === "email") await gmail.sendEmail(s.uid, p.target.to, p.subject, p.body);
    else await gchat.sendMessage(s.uid, p.target.space, p.body);
  } catch (e) {
    s.pending = p;   // השליחה נכשלה - הטיוטה נשארת לאישור חוזר
    throw e;
  }
  ctx.bump("sent");
  return reply("נשלח.", { sent: true });
}

function cancelPending(s, actionId) {
  if (s.pending && s.pending.id === actionId) s.pending = null;
  return reply("בוטל. לא נשלח כלום.");
}

const isShort = (text, n = 3) => commands.clean(text).split(/\s+/).filter(Boolean).length <= n;

async function handlePending(s, text) {
  const p = s.pending;
  const verdict = rules.classifyReply(text);
  if (verdict === "cancel") { s.pending = null; return reply("בוטל. לא נשלח כלום."); }
  if (verdict === "confirm") return executePending(s, p.id);
  if (verdict === "edit") {
    const msgs = [{ role: "system", content: "כתוב מחדש את תוכן ההודעה לפי ההנחיה. החזר רק את התוכן החדש, בלי הקדמה ובלי מרכאות." },
      { role: "user", content: `תוכן נוכחי: ${p.body}\nהנחיה: ${text}` }];
    const newBody = (await ai.chat(msgs, { temperature: 0.2 })).trim().replace(/^"+|"+$/g, "");
    if (newBody) {
      const n = PendingAction.create(p.kind, p.target, p.subject, newBody);   // מזהה חדש => נדרש אישור חדש
      s.pending = n;
      return reply(`עדכנתי. התוכן החדש: ${newBody}. לשלוח?`, { pending_action: n.public() });
    }
  }
  if (!isShort(text, 2)) {
    // בקשה חדשה במקום לאשר את הטיוטה - הטיוטה הקודמת מבוטלת ולא נשלחת
    s.pending = null;
    return runPlan(s, await planner.plan(text, s.results, s.index), text);
  }
  return reply("יש הודעה שמחכה לאישור. אמור כן כדי לשלוח, בטל כדי לבטל, או אמור מה לשנות.", { pending_action: p.public() });
}

async function handleChoice(s, text) {
  const ch = s.choice;
  if (rules.classifyReply(text) === "cancel") { s.choice = null; return reply("בסדר, ביטלתי."); }
  const idx = rules.parseChoice(text, ch.options);
  if (idx === null) {
    if (!isShort(text, 3)) {
      s.choice = null;
      return runPlan(s, await planner.plan(text, s.results, s.index), text);
    }
    return reply("לא הבנתי מי מהם. אמור מספר או שם.", { choices: ch.options.map((o) => o.name || o.email) });
  }
  s.choice = null;
  const opt = ch.options[idx];
  const plan = { ...ch.plan, service: ch.kind, person: ch.kind === "gmail" ? opt.email : null };
  if (ch.kind === "chat") {
    if (plan.action === "send") return setPending(s, ...draft("chat", opt, plan.body));
    const items = await gchat.recentMessages(s.uid, opt.space, 10);
    items.forEach((m) => { m.space_name = opt.name; });
    tag(items, "chat");
    if (plan.action === "read") {
      s.results = items; s.index = 0; s.domain = "chat";
      return doRead(s, { ...plan, person: null }, text);
    }
    return show(s, items, plan);
  }
  return runPlan(s, plan, text);
}

async function dispatch(s, text) {
  if (s.pending) return handlePending(s, text);
  if (s.choice) return handleChoice(s, text);
  if (s.partial) {
    const partial = s.partial;
    s.partial = null;
    if (rules.classifyReply(text) === "cancel") return reply("בסדר, ביטלתי.");
    const need = partial.need || "body";
    let email = commands.findEmail(text);
    const tried = partial.tried || "";
    delete partial.tried;
    if (!email && /^[A-Za-z0-9._-]+$/.test(tried)) {
      const dp = /(?:שטרודל|@|(?<![\p{L}\p{N}_])at(?![\p{L}\p{N}_])).*/u.exec(text);   // "ITAMAR" ואז "שטרודל ג'ימייל נקודה קום"
      if (dp) email = commands.findEmail(`${tried} ${dp[0]}`);
    }
    if (need === "person" && email) {
      delete partial.need;
      return runPlan(s, { ...partial, person: email }, text);
    }
    const looksLikeAnswer = need === "person" ? isShort(text, 3) && !text.trim().endsWith("?") : true;
    if (looksLikeAnswer) {
      const field = partial.need || "body";
      delete partial.need;
      if (field === "body") partial.body = commands.body(text.trim());
      else partial.person = text.trim().replace(/[.?!]+$/, "").replace(/^(?:ל|אל\s+)(?=\S{2})/, "");
      return runPlan(s, partial, text);
    }
  }
  // המשך טבעי לשאלה ששאלנו בתשובה הקודמת ("כן", "השני")
  if (s.results.length && isShort(text, 3)) {
    const confirm = rules.classifyReply(text) === "confirm";
    const lr = s.last_reply;
    if (confirm && (lr.endsWith("רוצה שאקרא את כולו?") || lr.endsWith("להתחיל להקריא מהראשון?"))) {
      if (lr.endsWith("להתחיל להקריא מהראשון?")) s.index = s.start;
      return readCurrent(s);
    }
    if (lr.endsWith("להציג אותם?") && ["confirm", "cancel"].includes(rules.classifyReply(text))) {
      const links = (s.current() || {}).links || [];
      const remaining = s.results.length - s.index - 1;
      const nxt = remaining > 0 ? " לעבור להבא?" : "";
      if (confirm) return reply("הנה הקישורים." + nxt, { links });
      return reply("בסדר, בלי קישורים." + nxt);
    }
    if (confirm && lr.endsWith("לעבור להבא?") && s.index + 1 < s.results.length) {
      s.index += 1;
      return readCurrent(s);
    }
    if (lr.endsWith("להתחיל להקריא מהראשון?") || lr.endsWith("איזה מהם לקרוא?")) {
      const shown = s.results.slice(s.start);
      const idx = rules.parseChoice(text, shown.slice(0, 10).map((r) => ({ name: r.from || r.sender || "", email: r.from_email || "" })));
      if (idx !== null) { s.index = s.start + idx; return readCurrent(s); }
    }
  }
  const quick = rules.quickIntent(text);
  if (quick && ["repeat", "cancel"].includes(quick.intent)) return runPlan(s, { action: quick.intent }, text);
  if (quick && ["next", "previous"].includes(quick.intent) && s.results.length) {
    const step = quick.intent === "next" ? 1 : -1;
    if (!(s.index + step >= 0 && s.index + step < s.results.length)) {
      return reply(step > 0 ? "אין הודעות חדשות יותר ברשימה." : "אין הודעות ישנות יותר ברשימה.");
    }
    s.index += step;
    if (s.last_reply.includes("התוכן:")) return readCurrent(s);   // באמצע הקראה - ממשיכים להקריא במלואה
    return reply(speak.listReply([s.results[s.index]], 1, s.domain));
  }
  return runPlan(s, await planner.plan(text, s.results, s.index), text);
}

/** מנעול לכל שיחה (בתוך אותו שרת) - כדי ששתי בקשות לא ידרסו זו את זו. */
async function withLock(id, fn) {
  const prev = _locks.get(id) || Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const chain = prev.then(() => mine);
  _locks.set(id, chain);
  await prev;
  try { return await fn(); } finally {
    release();
    if (_locks.get(id) === chain) _locks.delete(id);
  }
}

function errorReply(e, uid) {
  if (e instanceof AuthError || isInvalidGrant(e)) {
    if (isInvalidGrant(e)) forget(uid);
    return reply(`צריך להתחבר מחדש לחשבון הגוגל. ${e instanceof AuthError ? e.message : ""}`.trim(), { auth_required: true });
  }
  if (e instanceof AIError) return reply("מנוע ה-AI לא זמין כרגע. נסה שוב בעוד רגע.", { error: "ai_unavailable" });
  if (e && e.permission) return reply(`${e.message}. אפשר לבקש ממני את ההודעות האחרונות בצ'אט במקום.`, { error: "permission" });
  if (isNetworkError(e)) return reply("אין כרגע תקשורת עם השירות. נסה שוב בעוד רגע.", { error: "network" });
  if (isGoogleApiError(e)) {
    const st = googleStatus(e);
    if (st === 429) return reply("גוגל ביקשה להאט לרגע (יותר מדי בקשות). נסה שוב בעוד דקה.", { error: "google_rate" });
    if (st === 401) { forget(uid); return reply("צריך להתחבר מחדש לחשבון הגוגל.", { auth_required: true }); }
    return reply("הייתה בעיה בגישה לשירות של גוגל. נסה שוב.", { error: "google_api" });
  }
  console.error("Unhandled conversation error", e);
  return reply("משהו השתבש. נסה שוב.", { error: "internal" });
}

/** נקודת הכניסה היחידה לשיחה - משמשת גם את האתר וגם את הטלפון. */
async function handle(uid, sessionId, text) {
  text = String(text || "").trim();
  const first = await store().get(uid, sessionId);
  return withLock(first.id, async () => {
    const s = await store().get(uid, first.id);
    if (!text) return { session_id: s.id, reply: "לא שמעתי. אפשר לחזור?" };
    s.history.push(["user", text]);
    let out;
    try {
      out = await dispatch(s, text);
    } catch (e) {
      out = errorReply(e, uid);
    }
    s.history.push(["assistant", out.reply]);
    if (!out.error) s.last_reply = out.reply;
    if (s.pending && !("pending_action" in out)) out.pending_action = s.pending.public();
    await store().save(s);
    if (out.error) { const c = ctx.current(); if (c) c.error = out.error; }
    return { session_id: s.id, ...out };
  });
}

async function confirm(uid, sessionId, actionId) {
  const first = await store().get(uid, sessionId);
  return withLock(first.id, async () => {
    const s = await store().get(uid, first.id);
    let out;
    try { out = await executePending(s, actionId); } catch (e) { out = errorReply(e, uid); }
    s.history.push(["assistant", out.reply]);
    await store().save(s);
    return { session_id: s.id, ...out };
  });
}

async function cancel(uid, sessionId, actionId) {
  const first = await store().get(uid, sessionId);
  return withLock(first.id, async () => {
    const s = await store().get(uid, first.id);
    const out = cancelPending(s, actionId);
    s.history.push(["assistant", out.reply]);
    await store().save(s);
    return { session_id: s.id, ...out };
  });
}

async function history(uid, sessionId) {
  const s = await store().get(uid, sessionId);
  return { session_id: s.id, history: s.history.map(([role, text]) => ({ role, text })),
    pending_action: s.pending ? s.pending.public() : null };
}

async function reset(uid, sessionId) {
  await store().delete(uid, sessionId);
  return { ok: true };
}

/** טיוטה מהתפריט המודרך - אותו מנגנון אישור כמו בשיחה (שום דבר לא נשלח בלי אישור). */
async function setDraft(uid, sessionId, action, desc) {
  const first = await store().get(uid, sessionId);
  return withLock(first.id, async () => {
    const s = await store().get(uid, first.id);
    const out = setPending(s, action, desc);
    s.history.push(["assistant", out.reply]);
    s.last_reply = out.reply;
    await store().save(s);
    return { session_id: s.id, ...out };
  });
}

module.exports = { handle, confirm, cancel, history, reset, setDraft, makeSubject, setStore, store, errorReply,
  PendingAction, _internal: { dispatch, arrange, gmailQuery, inWhen } };
