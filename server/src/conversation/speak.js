"use strict";
/** ניסוח תשובות קוליות ישירות מהנתונים האמיתיים - בלי AI, כך שאין המצאות. */
const { ilParts, ilDayKey, parseIso } = require("../util");

const ORD = ["הראשון", "השני", "השלישי", "הרביעי", "החמישי", "השישי", "השביעי", "השמיני", "התשיעי", "העשירי"];
const ORD_F = ["הראשונה", "השנייה", "השלישית", "הרביעית", "החמישית", "השישית", "השביעית", "השמינית", "התשיעית", "העשירית"];
const DAYS = ["שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת", "ראשון"];

function when(iso, now = new Date()) {
  const dt = parseIso(iso);
  if (!dt) return "";
  const p = ilParts(dt);
  const hm = `${p.hour}:${p.minute}`;
  if (p.key === ilDayKey(now)) return `היום בשעה ${hm}`;
  if (p.key === ilDayKey(new Date(now.getTime() - 86400000))) return `אתמול בשעה ${hm}`;
  if (Math.floor((now - dt) / 86400000) < 6) return `ביום ${DAYS[p.weekday]} בשעה ${hm}`;
  return `ב-${p.day}/${p.month}`;
}

/** מנקה גוף מייל להקראה: בלי קישורים, ציטוטים של מיילים קודמים וחתימות ארוכות. */
function cleanBody(text, limit = 1500) {
  text = String(text || "");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  text = text.replace(/<!--\[if[^>]*>|<!\[endif\]-->|<!--|-->/g, " ");
  text = text.replace(/<\/?[a-zA-Z][^>]{0,200}>/g, " ");
  text = text.split(/\n\s*(?:On .{5,120} wrote:|ב-.{5,120} כתב(?:ה)?:|-----Original Message-----|________________)/)[0];
  text = text.split("\n").filter((ln) => !ln.trim().startsWith(">")).join("\n");
  text = text.replace(/https?:\/\/\S+/g, "(קישור)");
  text = text.replace(/\n\s*\n+/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (Array.from(text).length > limit) {
    const cut = Array.from(text).slice(0, limit).join("");
    const sp = cut.lastIndexOf(" ");
    text = (sp > 0 ? cut.slice(0, sp) : cut) + "... ההודעה ארוכה, הקראתי את ההתחלה.";
  }
  return text;
}

const who = (m) => m.from || m.sender || "שולח לא ידוע";

function oneLine(m, domain) {
  domain = m._d || domain;
  const w = when(m.date || m.time || "");
  if (domain === "chat") {
    const where = m.space_name && m.space_name !== who(m) ? ` בשיחה ${m.space_name}` : "";
    const txt = String(m.text || "").trim();
    return `מאת ${who(m)}${where}, ${w}: ${Array.from(txt).slice(0, 300).join("")}`;
  }
  return `מאת ${who(m)}, ${w}, בנושא: ${m.subject || "ללא נושא"}`;
}

/** items כבר מסודרים מהישן לחדש. total = כמה יש בסך הכל (לכותרת של 'לא נקראו'). */
function listReply(items, count, domain, kind = "list", total = null) {
  const shown = items.slice(0, count);
  total = total ?? items.length;
  const [nounOne, nounMany] = domain === "chat" ? ["הודעה", "הודעות"] : ["מייל", "מיילים"];
  let head = "";
  if (kind === "unread") {
    if (total !== 1) head = total >= 30 ? `יש לך לפחות ${total} ${nounMany} שלא נקראו.` : `יש לך ${total} ${nounMany} שלא נקראו.`;
    else head = domain === "gmail" ? `יש לך ${nounOne} אחד שלא נקרא.` : "יש לך הודעה אחת שלא נקראה.";
  }
  if (shown.length === 1) {
    const m = shown[0];
    const line = oneLine(m, domain);
    const extra = domain === "gmail" && m.snippet ? `. מתחיל כך: ${cleanBody(m.snippet, 200)}` : "";
    const tail = domain === "gmail" ? " רוצה שאקרא את כולו?" : "";
    return `${head} ${line}${extra}.${tail}`.trim();
  }
  const ords = domain === "chat" ? ORD_F : ORD;
  const parts = shown.map((m, i) => `${i < ords.length ? ords[i] : i + 1}: ${oneLine(m, domain)}.`);
  if (kind === "unread") head += " מהישן לחדש:";
  else head = domain === "gmail" ? `הנה ${shown.length} ה${nounMany} האחרונים, מהישן לחדש:`
    : `הנה ${shown.length} ההודעות האחרונות, מהישן לחדש:`;
  const tail = domain === "gmail" ? " להתחיל להקריא מהראשון?" : "";
  return `${head} ` + parts.join(" ") + tail;
}

function fullReply(m, domain) {
  domain = m._d || domain;
  if (domain === "chat") return oneLine(m, domain);
  const b = cleanBody(m.body || m.snippet || "");
  return `${oneLine(m, domain)}. התוכן: ${b || "המייל ריק"}`;
}

module.exports = { when, cleanBody, oneLine, listReply, fullReply };
