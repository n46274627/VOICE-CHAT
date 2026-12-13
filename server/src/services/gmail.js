"use strict";
/** Gmail: קריאה, חיפוש, סימון ושליחה (שליחה רק אחרי אישור במנהל השיחה). */
const { google } = require("googleapis");
const config = require("../config");
const { getClient } = require("../googleAuth");
const { parallel, sleep } = require("../util");
const links = require("./links");
const contacts = require("./contacts");

const CONTACTS_TTL = 600000;
const _contactsCache = new Map();   // uid -> {at, data}
const _meCache = new Map();         // uid -> email
const AUTOMATED = /(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|receipts?|bounce|newsletter|marketing|alerts?|updates?|info@|support@|news@)/i;

/** כתובות אוטומטיות (noreply וכו') אינן אנשי קשר לשליחה ולזיהוי שמות. */
function isAutomated(addr) { return AUTOMATED.test(addr || ""); }

async function svc(uid) {
  const auth = await getClient(uid, config.GMAIL_SCOPES);
  return google.gmail({ version: "v1", auth, timeout: config.GOOGLE_TIMEOUT_MS });
}

// ---------- כתובות (כמו email.utils.parseaddr / getaddresses) ----------
function parseAddr(raw) {
  raw = String(raw || "").trim();
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(raw);
  if (m) return [m[1] ? m[1].trim() : "", m[2].trim()];
  if (raw.includes("@")) return ["", raw.replace(/^["']|["']$/g, "")];
  return [raw, ""];
}

function getAddresses(raw) {
  const out = [];
  let cur = "", q = false, angle = false;
  for (const ch of String(raw || "")) {
    if (ch === '"') q = !q;
    else if (ch === "<") angle = true;
    else if (ch === ">") angle = false;
    if (ch === "," && !q && !angle) { if (cur.trim()) out.push(parseAddr(cur)); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(parseAddr(cur));
  return out;
}

function headers(msg) {
  const h = {};
  for (const x of (msg.payload && msg.payload.headers) || []) h[x.name.toLowerCase()] = x.value;
  return h;
}

function decodeEntities(s) {
  return String(s || "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

function summarizeMessage(msg) {
  const h = headers(msg);
  const [name, addr] = parseAddr(h.from || "");
  const ts = parseInt(msg.internalDate || "0", 10) || 0;
  return {
    id: msg.id, thread_id: msg.threadId,
    from: name || addr, from_email: addr.toLowerCase(),
    to: h.to || "", subject: h.subject || "(ללא נושא)",
    date: ts ? new Date(ts).toISOString() : "",
    timestamp: ts, snippet: decodeEntities(msg.snippet || ""),
    unread: (msg.labelIds || []).includes("UNREAD"),
  };
}

/** מביא כותרות במקביל מוגבל. Gmail מגביל קצב - מה שנכשל מנוסה שוב, לאט יותר. */
async function fetchMetadata(gm, ids, hdrs = ["From", "To", "Cc", "Subject", "Date"]) {
  const found = new Map();
  let pending = [...ids];
  for (const [attempt, limit] of [[0, 10], [1, 4], [2, 1]]) {
    if (!pending.length) break;
    if (attempt) await sleep(2000 * attempt);
    const failed = [];
    await parallel(pending, limit, async (id) => {
      try {
        const r = await gm.users.messages.get({ userId: "me", id, format: "metadata", metadataHeaders: hdrs });
        found.set(id, r.data);
      } catch {
        failed.push(id);
      }
    });
    pending = failed;
  }
  if (pending.length) console.warn(`gmail metadata failed for ${pending.length} of ${ids.length}`);
  return ids.filter((id) => found.has(id)).map((id) => found.get(id));
}

async function myEmail(uid, gm) {
  if (_meCache.has(uid)) return _meCache.get(uid);
  const r = await (gm || await svc(uid)).users.getProfile({ userId: "me" });
  const e = (r.data.emailAddress || "").toLowerCase();
  _meCache.set(uid, e);
  return e;
}

/** ממוין לפי תאריך אמיתי (internalDate), מהחדש לישן. */
async function listMessages(uid, query = "", maxResults = 10) {
  const gm = await svc(uid);
  const params = { userId: "me", maxResults: Math.max(1, Math.min(+maxResults || 10, 50)) };
  if (query) params.q = query;
  const res = await gm.users.messages.list(params);
  const ids = (res.data.messages || []).map((m) => m.id);
  const items = (await fetchMetadata(gm, ids)).map(summarizeMessage);
  items.sort((a, b) => b.timestamp - a.timestamp);
  return items;
}

function decode(data) { return Buffer.from(data, "base64url").toString("utf8"); }

function* walk(part) {
  const mt = part.mimeType || "", data = part.body && part.body.data;
  if (data && (mt === "text/plain" || mt === "text/html")) yield [mt, decode(data)];
  for (const p of part.parts || []) yield* walk(p);
}

function bodyText(payload) {
  const plain = [], html = [];
  for (const [mt, text] of walk(payload)) (mt === "text/plain" ? plain : html).push(text);
  if (plain.length) return plain.join("\n").trim();
  let raw = html.join("\n");
  raw = raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
  raw = raw.replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n");
  raw = decodeEntities(raw.replace(/<[^>]+>/g, " "));
  return raw.replace(/\n\s*\n+/g, "\n\n").replace(/[ \t]+/g, " ").trim();
}

async function getMessage(uid, id) {
  const gm = await svc(uid);
  const r = await gm.users.messages.get({ userId: "me", id, format: "full" });
  const out = summarizeMessage(r.data);
  const payload = r.data.payload || {};
  out.body = bodyText(payload);
  out.links = links.extract(...[...walk(payload)].map(([, t]) => t));
  return out;
}

async function setRead(uid, id, read) {
  const gm = await svc(uid);
  const requestBody = read ? { removeLabelIds: ["UNREAD"] } : { addLabelIds: ["UNREAD"] };
  await gm.users.messages.modify({ userId: "me", id, requestBody });
  return { id, unread: !read };
}

function encodeHeader(s) {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

/** נקרא אך ורק אחרי אישור מפורש במנהל השיחה. */
async function sendEmail(uid, to, subject, body) {
  if (!to.includes("@") || /[\r\n]/.test(to + subject)) throw new Error("כתובת או נושא לא תקינים");
  if (isAutomated(to)) throw new Error("לא שולחים מייל לכתובת אוטומטית");
  const mime = [
    `To: ${to}`, `Subject: ${encodeHeader(subject)}`, "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "",
    Buffer.from(body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n"),
  ].join("\r\n");
  const gm = await svc(uid);
  const res = await gm.users.messages.send({ userId: "me", requestBody: { raw: Buffer.from(mime).toString("base64url") } });
  return { id: res.data.id, thread_id: res.data.threadId };
}

/** אנשי קשר לזיהוי בשיחה: מהמיילים האחרונים + אנשי קשר שנוספו ידנית. */
async function getContacts(uid, force = false) {
  const out = new Map();
  for (const c of await contacts.allContacts(uid)) out.set(c.email, { name: c.name, email: c.email });
  for (const c of await quickContacts(uid, force)) if (!out.has(c.email)) out.set(c.email, c);
  return [...out.values()];
}

async function quickContacts(uid, force = false) {
  const c = _contactsCache.get(uid);
  if (!force && c && c.data.length && Date.now() - c.at < CONTACTS_TTL) return c.data;
  const gm = await svc(uid);
  const me = await myEmail(uid, gm);
  const people = new Map();
  const add = (raw) => {
    for (const [name, a] of getAddresses(raw)) {
      const addr = a.toLowerCase().trim();
      if (!addr || addr === me) continue;
      if (!people.has(addr)) people.set(addr, { name: "", email: addr });
      const cur = people.get(addr);
      if (name.length > cur.name.length) cur.name = name.trim();
    }
  };
  for (const [label, hdr, n] of [["INBOX", "from", 150], ["SENT", "to", 80]]) {
    const res = await gm.users.messages.list({ userId: "me", labelIds: [label], maxResults: n });
    const ids = (res.data.messages || []).map((m) => m.id);
    for (const m of await fetchMetadata(gm, ids, ["From", "To", "Cc"])) {
      const h = headers(m);
      add(h[hdr] || "");
      if (label === "SENT") add(h.cc || "");
    }
  }
  const data = [...people.values()];
  _contactsCache.set(uid, { at: Date.now(), data });
  return data;
}

function cachedContactNames(uid) {
  const c = _contactsCache.get(uid);
  return c ? c.data.map((x) => x.name).filter(Boolean) : [];
}

const CATEGORIES = { general: "", primary: "category:primary", updates: "category:updates",
  promotions: "category:promotions", social: "category:social", forums: "category:forums" };
const CATEGORY_NAMES = { general: "כללי", primary: "ראשי", updates: "עדכונים", promotions: "קידומי מכירות",
  social: "רשתות חברתיות", forums: "קהילות" };

/** מיילים שלא נקראו בכרטיסייה, מהישן לחדש. */
async function unreadInCategory(uid, category = "general", limit = 30) {
  const q = `in:inbox is:unread ${CATEGORIES[category] || ""}`.trim();
  return (await listMessages(uid, q, limit)).sort((a, b) => a.timestamp - b.timestamp);
}

/** מחפש במייל עצמו מי שלח/קיבל מיילים עם השם הזה. מחזיר [{name, email}] בלי כפילויות. */
async function searchPeople(uid, names, perName = 25) {
  const gm = await svc(uid);
  const me = await myEmail(uid, gm);
  const people = new Map();
  for (const c of await contacts.allContacts(uid)) people.set(c.email, { name: c.name, email: c.email });
  for (let n of names) {
    n = String(n || "").trim().replace(/"/g, "");
    if (n.length < 2) continue;
    const res = await gm.users.messages.list({ userId: "me", q: `from:"${n}" OR to:"${n}" OR cc:"${n}"`, maxResults: perName });
    const ids = (res.data.messages || []).map((m) => m.id);
    for (const m of await fetchMetadata(gm, ids, ["From", "To", "Cc"])) {
      const h = headers(m);
      for (const raw of [h.from || "", h.to || "", h.cc || ""]) {
        for (const [name, a] of getAddresses(raw)) {
          const addr = a.toLowerCase().trim();
          if (!addr.includes("@") || addr === me || isAutomated(addr)) continue;
          if (!people.has(addr)) people.set(addr, { name: "", email: addr });
          const cur = people.get(addr);
          if (name.trim().length > cur.name.length) cur.name = name.trim();
        }
      }
    }
  }
  return [...people.values()];
}

async function profileEmail(uid) { return myEmail(uid); }

module.exports = {
  isAutomated, parseAddr, getAddresses, summarizeMessage, bodyText, listMessages, getMessage, setRead, sendEmail,
  getContacts, unreadInCategory, searchPeople, profileEmail, cachedContactNames, CATEGORIES, CATEGORY_NAMES,
    adminListThreads, adminGetThread,
};


/** קריאה בלבד למנהל: רשימת שיחות (threads) עם סימון נקרא/לא-נקרא. אינו משנה דבר. */
async function adminListThreads(uid, { pageToken = "", query = "", max = 25 } = {}) {
  const gm = await svc(uid);
  const r = await gm.users.threads.list({
    userId: "me", maxResults: Math.max(1, Math.min(+max || 25, 50)),
    pageToken: pageToken || undefined, q: query || undefined,
  });
  const threads = r.data.threads || [];
  const full = await parallel(threads, 8, async (t) => {
    try {
      const d = await gm.users.threads.get({ userId: "me", id: t.id, format: "metadata",
                                            metadataHeaders: ["From", "To", "Subject", "Date"] });
      const msgs = d.data.messages || [];
      if (!msgs.length) return null;
      const last = msgs[msgs.length - 1];
      const [name, addr] = parseAddr(headers(last).from || "");
      let subject = "(ללא נושא)";
      for (const m of msgs) { const s = headers(m).subject; if (s) { subject = s; break; } }
      const ts = parseInt(last.internalDate || "0", 10) || 0;
      return {
        id: t.id, kind: "gmail", subject, from: name || addr, from_email: addr.toLowerCase(),
        last_date: ts ? new Date(ts).toISOString() : "", timestamp: ts, count: msgs.length,
        unread: msgs.some((m) => (m.labelIds || []).includes("UNREAD")),
        snippet: decodeEntities(t.snippet || d.data.snippet || ""),
      };
    } catch { return null; }
  });
  return { items: full.filter(Boolean).sort((a, b) => b.timestamp - a.timestamp),
          nextPageToken: r.data.nextPageToken || "" };
}

/** קריאה בלבד למנהל: כל ההודעות בשיחה, מהישן לחדש. format=full אינו מסמן כנקרא. */
async function adminGetThread(uid, threadId) {
  const gm = await svc(uid);
  const r = await gm.users.threads.get({ userId: "me", id: threadId, format: "full" });
  const msgs = (r.data.messages || []).map((m) => {
    const out = summarizeMessage(m);
    out.body = bodyText(m.payload || {});
    out.labels = (m.labelIds || []);
    return out;
  });
  msgs.sort((a, b) => a.timestamp - b.timestamp);
  return { id: threadId, messages: msgs };
}
