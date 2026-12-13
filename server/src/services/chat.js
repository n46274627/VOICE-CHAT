"use strict";
/**
 * Google Chat: מרחבים, הודעות, חיפוש, מצב קריאה ושליחה (שליחה רק אחרי אישור).
 * הערה: Google Chat שומר מצב קריאה ברמת המרחב (lastReadTime) ולא ברמת הודעה בודדת.
 */
const { google } = require("googleapis");
const config = require("../config");
const { getClient } = require("../googleAuth");
const { MATCH_THRESHOLD, normalize, score, round3 } = require("../names");
const { parallel, isoShift } = require("../util");
const links = require("./links");

const READ_STATE_NOTE = "ב-Google Chat מצב הקריאה נשמר לכל השיחה, לא להודעה בודדת.";
const ACTIVE_SPACES = 25;
const WORKERS = 8;
const _spaces = new Map();   // uid -> {at, data}
const _labels = new Map();   // uid -> {at, data, me}

async function svc(uid) {
  const auth = await getClient(uid, config.CHAT_SCOPES);
  return google.chat({ version: "v1", auth, timeout: config.GOOGLE_TIMEOUT_MS });
}

async function listSpaces(uid, force = false) {
  const c = _spaces.get(uid);
  if (!force && c && c.data.length && Date.now() - c.at < 60000) return c.data;
  const ch = await svc(uid);
  const spaces = [];
  let pageToken;
  do {
    const r = await ch.spaces.list({ pageSize: 100, pageToken });
    spaces.push(...(r.data.spaces || []));
    pageToken = r.data.nextPageToken;
  } while (pageToken);
  const data = spaces.map((s) => ({ space: s.name, name: s.displayName || "", type: s.spaceType || s.type || "",
    last_active: s.lastActiveTime || "" }));
  _spaces.set(uid, { at: Date.now(), data });
  return data;
}

const isPrivate = (sp) => (sp && sp.type) === "DIRECT_MESSAGE";

function scopeOk(sp, scope) {
  if (scope === "private") return isPrivate(sp);
  if (scope === "groups") return !isPrivate(sp);
  return true;
}

/** השיחות הפעילות ביותר לאחרונה - כדי לא לעבור על מאות שיחות בכל בקשה. */
async function recentSpaces(uid, n = ACTIVE_SPACES, scope = null) {
  const spaces = (await listSpaces(uid)).filter((sp) => scopeOk(sp, scope));
  return spaces.sort((a, b) => (b.last_active > a.last_active ? 1 : b.last_active < a.last_active ? -1 : 0)).slice(0, n);
}

async function status(uid) {
  return { connected: true, api: "צ'אט גוגל", spaces_available: (await listSpaces(uid)).length };
}

function normMsg(m, space) {
  const sender = m.sender || {};
  const text = m.text || "";
  return { id: m.name, space, sender: sender.displayName || sender.name || "", text, time: m.createTime || "",
    thread: (m.thread && m.thread.name) || "", links: links.extract(text) };
}

async function recentMessages(uid, space, limit = 10, after = "") {
  const ch = await svc(uid);
  const params = { parent: space, pageSize: Math.max(1, Math.min(+limit || 10, 100)), orderBy: "createTime desc" };
  if (after) params.filter = `createTime > "${after}"`;
  const r = await ch.spaces.messages.list(params);
  return (r.data.messages || []).map((m) => normMsg(m, space));
}

const byTimeDesc = (a, b) => (b.time > a.time ? 1 : b.time < a.time ? -1 : 0);
const byTimeAsc = (a, b) => -byTimeDesc(a, b);

async function searchMessages(uid, text = "", sender = "", perSpace = 30, limit = 10, scope = null) {
  const spaces = await recentSpaces(uid, ACTIVE_SPACES, scope);
  const lists = await parallel(spaces, WORKERS, async (sp) => {
    try {
      const msgs = await recentMessages(uid, sp.space, perSpace);
      msgs.forEach((m) => { m.space_name = sp.name; });
      return msgs;
    } catch (e) {
      console.warn("space read failed:", e.name);
      return [];
    }
  });
  const found = [];
  for (const msgs of lists) {
    for (const m of msgs) {
      if (text && !normalize(m.text).includes(normalize(text))) continue;
      if (sender && score(sender, m.sender) < MATCH_THRESHOLD) continue;
      found.push(m);
    }
  }
  return found.sort(byTimeDesc).slice(0, limit);
}

/** [{space, name, aliases}]. בשיחה פרטית (בלי שם) משתמשים בשמות השולחים האחרונים. */
async function spaceLabels(uid, force = false) {
  const c = _labels.get(uid);
  if (!force && c && c.data.length && Date.now() - c.at < 600000) return c.data;
  const spaces = await listSpaces(uid);
  const out = await parallel(spaces, WORKERS, async (sp) => {
    let aliases = sp.name ? [sp.name] : [];
    if (!sp.name) {
      try {
        aliases = [...new Set((await recentMessages(uid, sp.space, 5)).map((m) => m.sender).filter(Boolean))].sort();
      } catch { aliases = []; }
    }
    return { space: sp.space, name: aliases.join(", ") || sp.space, aliases };
  });
  const me = guessMyNames(out);
  if (me.size) {
    for (const lab of out) {
      const others = lab.aliases.filter((a) => !me.has(a));
      if (others.length && others.length < lab.aliases.length) {
        lab.aliases = others;
        lab.name = others.join(", ");
      }
    }
  }
  _labels.set(uid, { at: Date.now(), data: out, me });
  return out;
}

/** המשתמש עצמו מופיע כשולח כמעט בכל שיחה פרטית - השם הנפוץ ביותר הוא שלו. */
function guessMyNames(labels) {
  const counts = new Map();
  const priv = labels.filter((l) => l.aliases.length >= 2 || !l.aliases.length);
  for (const l of priv) for (const a of l.aliases) counts.set(a, (counts.get(a) || 0) + 1);
  if (!counts.size) return new Set();
  let top = null, n = 0;
  for (const [k, v] of counts) if (v > n) { top = k; n = v; }
  return n >= 3 && n >= priv.length * 0.5 ? new Set([top]) : new Set();
}

async function myNames(uid) {
  const c = _labels.get(uid);
  if (!c) await spaceLabels(uid);
  return (_labels.get(uid) || {}).me || new Set();
}

function cachedLabelNames(uid) {
  const c = _labels.get(uid);
  return c ? c.data.map((l) => l.name) : [];
}

async function findSpaces(uid, query, threshold = MATCH_THRESHOLD) {
  const ranked = [];
  for (const lab of await spaceLabels(uid)) {
    const best = Math.max(0, ...lab.aliases.map((a) => score(query, a)));
    if (best >= threshold) ranked.push({ ...lab, email: "", score: round3(best) });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

async function getReadState(uid, space) {
  const ch = await svc(uid);
  const r = await ch.users.spaces.getSpaceReadState({ name: `users/me/${space}/spaceReadState` });
  return r.data;
}

async function setLastRead(uid, space, iso) {
  const ch = await svc(uid);
  const r = await ch.users.spaces.updateSpaceReadState({
    name: `users/me/${space}/spaceReadState`, updateMask: "lastReadTime", requestBody: { lastReadTime: iso },
  });
  return { ...r.data, note: READ_STATE_NOTE };
}

/** מסמן שקראתי עד ההודעה הזו (כולל) - כך בפעם הבאה ממשיכים בדיוק מאיפה שהפסקתי. */
async function markReadUntil(uid, space, isoTime) { await setLastRead(uid, space, isoShift(isoTime, 0)); }
async function markSpaceRead(uid, space) { return setLastRead(uid, space, new Date().toISOString()); }

/** מחזיר את חותמת הקריאה לרגע שלפני ההודעה האחרונה במרחב. */
async function markSpaceUnread(uid, space) {
  const msgs = await recentMessages(uid, space, 1);
  if (!msgs.length) throw new Error("אין הודעות במרחב");
  return setLastRead(uid, space, isoShift(msgs[0].time, -1000000));
}

async function unreadMessages(uid, limit = 10, scope = null) {
  const errors = [];
  const spaces = await recentSpaces(uid, ACTIVE_SPACES, scope);
  const lists = await parallel(spaces, WORKERS, async (sp) => {
    try {
      const last = (await getReadState(uid, sp.space)).lastReadTime || "";
      const msgs = last ? await recentMessages(uid, sp.space, 20, last) : [];
      msgs.forEach((m) => { m.space_name = sp.name; m.private = isPrivate(sp); });
      return msgs;
    } catch (e) {
      errors.push(e.name || "Error");
      return [];
    }
  });
  const found = lists.flat();
  if (errors.length) {
    console.warn(`unread check failed in ${errors.length} spaces (${errors[0]})`);
    if (!found.length && errors.length >= Math.min(spaces.length, 3)) {
      const e = new Error("לא ניתן לקרוא את מצב הקריאה ב-Google Chat");
      e.permission = true;
      throw e;
    }
  }
  return found.sort(byTimeDesc).slice(0, limit);
}

/** נקרא אך ורק אחרי אישור מפורש במנהל השיחה. */
async function sendMessage(uid, space, text) {
  const ch = await svc(uid);
  const r = await ch.spaces.messages.create({ parent: space, requestBody: { text } });
  return { id: r.data.name };
}

// ---------- מצב התכתבות / קריאה (תפריט מודרך) ----------
async function notMine(uid, msgs) {
  const me = await myNames(uid);
  return msgs.filter((m) => !me.has(m.sender));
}

/** שיחות שיש בהן הודעות שלא נקראו: [{space, count, last_time}] (רק הודעות של אחרים). */
async function unreadSpaces(uid, scope = null, n = 60) {
  const spaces = await recentSpaces(uid, n, scope);
  const rows = await parallel(spaces, WORKERS, async (sp) => {
    try {
      const last = (await getReadState(uid, sp.space)).lastReadTime || "";
      if (!last || (sp.last_active && sp.last_active <= last)) return null;
      const msgs = await notMine(uid, await recentMessages(uid, sp.space, 50, last));
      return msgs.length ? { space: sp.space, count: msgs.length, last_time: msgs[0].time } : null;
    } catch {
      return null;
    }
  });
  return rows.filter(Boolean);
}

/** הודעות מאיפה שהפסקתי לקרוא (מהישן לחדש). אם אין חדשות - ההודעות האחרונות. */
async function openSpace(uid, space, fallback = 5) {
  let last = "";
  try { last = (await getReadState(uid, space)).lastReadTime || ""; } catch { /* ממשיכים */ }
  let fresh = last ? (await recentMessages(uid, space, 100, last)).sort(byTimeAsc) : [];
  if (fresh.length && !(await notMine(uid, fresh)).length) fresh = [];
  if (fresh.length) {
    await markReadUntil(uid, space, fresh[fresh.length - 1].time);
    return { messages: fresh, had_unread: true, last_time: fresh[fresh.length - 1].time };
  }
  const recent = (await recentMessages(uid, space, fallback)).sort(byTimeAsc);
  return { messages: recent, had_unread: false, last_time: recent.length ? recent[recent.length - 1].time : "" };
}

/** הודעות חדשות בשיחה מאז זמן מסוים (למצב התכתבות חי). מסמן אותן כנקראו. */
async function messagesAfter(uid, space, after) {
  const msgs = after ? (await recentMessages(uid, space, 50, after)).sort(byTimeAsc) : [];
  if (msgs.length) await markReadUntil(uid, space, msgs[msgs.length - 1].time);
  return msgs;
}

async function lastMessages(uid, space, n) {
  return (await recentMessages(uid, space, Math.max(1, Math.min(n, 100)))).sort(byTimeAsc);
}

// ---------- חיפוש ישיר ב-Google Chat ----------
const PREFIXES = "הולבמשכ";

function matches(word, text) {
  const t = normalize(text), w = normalize(word);
  if (!w) return false;
  if (t.includes(w)) return true;
  return w.length >= 4 && PREFIXES.includes(w[0]) && t.includes(w.slice(1));
}

function timeFilter(after = "", before = "") {
  const parts = [];
  if (after) parts.push(`createTime > "${after.includes("T") ? after : after + "T00:00:00Z"}"`);
  if (before) parts.push(`createTime < "${before.includes("T") ? before : before + "T23:59:59Z"}"`);
  return parts.join(" AND ");
}

/** עובר על הודעות בשיחה ישירות מגוגל (מהחדש לישן), בדפים, עד גבול או עד שנגמר הזמן. */
async function scanSpace(uid, space, filter, maxMessages, deadline, onMsg) {
  const ch = await svc(uid);
  let pageToken, seen = 0;
  for (;;) {
    const params = { parent: space, pageSize: 1000, orderBy: "createTime desc" };
    if (filter) params.filter = filter;
    if (pageToken) params.pageToken = pageToken;
    const r = await ch.spaces.messages.list(params);
    const msgs = r.data.messages || [];
    msgs.forEach((m) => onMsg(normMsg(m, space)));
    seen += msgs.length;
    pageToken = r.data.nextPageToken;
    if (!pageToken || seen >= maxMessages || (deadline && Date.now() > deadline)) break;
  }
}

/**
 * מחפש מילים בהודעות עצמן ב-Google Chat (אין לגוגל חיפוש טקסט לצ'אט, אז עוברים על ההודעות).
 * spaces: אם נבחרה שיחה מסוימת - כל ההיסטוריה שלה. אחרת השיחות הפעילות לאחרונה, בגבולות הזמן.
 */
async function searchLive(uid, words, { scope = null, spaces = null, after = "", before = "",
  budgetMs = 25000, perSpaceMax = 3000, limit = 40 } = {}) {
  words = (words || []).filter((w) => w && w.trim().length >= 2);
  const deadline = Date.now() + budgetMs;
  const labels = new Map((await spaceLabels(uid)).map((l) => [l.space, l.name]));
  const targets = spaces || (await recentSpaces(uid, 60, scope)).map((sp) => sp.space);
  const filter = timeFilter(after, before);
  const stats = { messages: 0, spaces: 0, cut: false };
  const lists = await parallel(targets, WORKERS, async (space) => {
    const found = [];
    let n = 0;
    try {
      await scanSpace(uid, space, filter, spaces ? 100000 : perSpaceMax, deadline, (m) => {
        n++;
        if (!words.length || words.some((w) => matches(w, m.text))) {
          m.space_name = labels.get(space) || space;
          found.push(m);
        }
      });
      if (Date.now() > deadline) stats.cut = true;
    } catch (e) {
      console.warn("live search failed in a space:", e.name);
    }
    stats.messages += n;
    stats.spaces += 1;
    return found;
  });
  const results = lists.flat().sort(byTimeDesc);
  return { results: results.slice(0, limit), complete: !stats.cut, scanned_spaces: stats.spaces,
    scanned_messages: stats.messages };
}

/** ההודעות שלפני ואחרי הודעה מסוימת - ישירות מגוגל. */
async function contextLive(uid, space, at, before = 4, after = 4) {
  const ch = await svc(uid);
  const prev = (await ch.spaces.messages.list({ parent: space, pageSize: before + 1, orderBy: "createTime desc",
    filter: `createTime < "${at}"` })).data.messages || [];
  // גוגל מקבל רק > או < בסינון זמן - לכן "מיקרו-שנייה לפני" כדי לכלול את ההודעה עצמה
  const since = isoShift(at, -1);
  const nxt = (await ch.spaces.messages.list({ parent: space, pageSize: after + 1, orderBy: "createTime asc",
    filter: `createTime > "${since}"` })).data.messages || [];
  return [...prev.slice(0, before).reverse(), ...nxt.slice(0, after + 1)].map((m) => normMsg(m, space));
}

module.exports = {
  READ_STATE_NOTE, listSpaces, isPrivate, scopeOk, recentSpaces, status, recentMessages, searchMessages,
  spaceLabels, myNames, cachedLabelNames, findSpaces, markReadUntil, markSpaceRead, markSpaceUnread,
  unreadMessages, sendMessage, unreadSpaces, openSpace, messagesAfter, lastMessages, searchLive, contextLive,
    adminConversations, adminSpaceMessages,
};


/** קריאה בלבד למנהל: כל השיחות (מרחבים) עם הודעה אחרונה וסימון נקרא/לא-נקרא. אינו משנה דבר. */
async function adminConversations(uid, n = 80) {
  const spaces = await recentSpaces(uid, n);
  const rows = await parallel(spaces, WORKERS, async (sp) => {
    try {
      const last = (await recentMessages(uid, sp.space, 1))[0] || null;
      let unread = false;
      try {
        const lastRead = (await getReadState(uid, sp.space)).lastReadTime || "";
        if (last && (!lastRead || last.time > lastRead)) unread = true;
      } catch { /* ייתכן שאין הרשאת מצב קריאה */ }
      let name = sp.name;
      if (!name) {
        try {
          name = [...new Set((await recentMessages(uid, sp.space, 5)).map((m) => m.sender).filter(Boolean))]
          .slice(0, 3).join(", ");
        } catch { name = ""; }
      }
      return { id: sp.space, kind: "chat", name: name || "שיחה", private: isPrivate(sp),
              last_time: last ? last.time : (sp.last_active || ""), last_text: last ? last.text : "",
              last_sender: last ? last.sender : "", unread };
    } catch { return null; }
  });
  return rows.filter(Boolean)
  .sort((a, b) => (b.last_time > a.last_time ? 1 : b.last_time < a.last_time ? -1 : 0));
}

/** קריאה בלבד למנהל: הודעות במרחב עם עימוד אחורה. list אינו מסמן כנקרא. */
async function adminSpaceMessages(uid, space, { pageToken = "", limit = 30 } = {}) {
  const ch = await svc(uid);
  const r = await ch.spaces.messages.list({ parent: space,
                                           pageSize: Math.max(1, Math.min(+limit || 30, 100)), orderBy: "createTime desc",
                                           pageToken: pageToken || undefined });
  const messages = (r.data.messages || []).map((m) => normMsg(m, space)).sort(byTimeAsc);
  return { messages, nextPageToken: r.data.nextPageToken || "" };
}
