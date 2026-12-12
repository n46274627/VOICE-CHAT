"use strict";
/** זיהוי פקודות נפוצות בעברית בלי AI - מהיר ומדויק. ה-AI משמש רק כשאין התאמה. */
const { WB_START, WB_END, escapeRe } = require("../util");

const COUNT_WORDS = {
  "אחד": 1, "אחת": 1, "שניים": 2, "שתיים": 2, "שני": 2, "שתי": 2, "שלושה": 3, "שלוש": 3, "שלושת": 3,
  "ארבעה": 4, "ארבע": 4, "ארבעת": 4, "חמישה": 5, "חמש": 5, "חמשת": 5, "שישה": 6, "שש": 6, "ששת": 6,
  "שבעה": 7, "שבע": 7, "שמונה": 8, "תשעה": 9, "עשרה": 10, "עשר": 10, "עשרת": 10,
};

const CHAT = /צ'?אט|צ׳אט|chat/i;
const SEND_VERB = "(?:תשלח|שלח|תשלחי|תכתוב|תכתבי|כתוב)";

function clean(text) {
  return String(text || "").replace(/[?!]/g, " ").replace(/\s+/g, " ").replace(/^[\s.,]+|[\s.,]+$/g, "");
}

function service(text) { return CHAT.test(text) ? "chat" : "gmail"; }

function count(text, dflt) {
  const m = new RegExp(WB_START + "(\\d{1,2})" + WB_END, "u").exec(text);
  if (m) return Math.max(1, Math.min(+m[1], 10));
  for (let w of text.split(/\s+/)) {
    if (w.startsWith("ה") && (w.slice(1) in COUNT_WORDS)) w = w.slice(1);
    if (w in COUNT_WORDS) return COUNT_WORDS[w];
  }
  if (new RegExp("(האחרון|האחרונה|האחרונ" + WB_END + ")", "u").test(text) && !/(האחרונים|האחרונות)/.test(text)) return 1;
  return dflt;
}

const SHE_WORDS = new Set(["שלום", "שבת", "שמח", "שמחה", "שנה", "שנים", "שעה", "שעות", "שבוע", "שבועות", "שם", "שמונה",
  "שלוש", "שש", "שבע", "שתיים", "שניים", "שני", "שנייה", "שלי", "שלך", "שלו", "שלה", "שלנו", "שלכם", "שלהם", "שאלה",
  "שאלות", "שיחה", "שמע", "שמש", "שוב", "שקט", "שמור", "שמרי", "שימו", "שים", "שימי", "שולחן", "שוק", "שיר",
  "שירה", "שמואל", "שרה", "שלמה", "שמעון", "שירן", "שחר", "שגיא", "שלישי"]);

/** מסיר את ה-ש המחברת ("שאני מגיע" -> "אני מגיע"), בלי לפגוע במילים שמתחילות ב-ש ("שלום"). */
function body(raw) {
  raw = String(raw || "").replace(/^[\s:,-]+|[\s:,-]+$/g, "");
  raw = raw.replace(/^(?:ש-|ש:)/, "").trim();
  const first = raw ? raw.split(" ", 1)[0].replace(/^[,.]+|[,.]+$/g, "") : "";
  if (first.startsWith("ש") && first.length >= 3 && !SHE_WORDS.has(first)) return raw.slice(1).trim();
  return raw;
}

function person(word) {
  word = word.replace(/^[\s,.?]+|[\s,.?]+$/g, "");
  if (word.startsWith("אל ")) word = word.slice(3);
  return word;
}

function searchQuery(q) {
  q = clean(q);
  const words = q.split(/\s+/);
  if (words.length === 1 && q.startsWith("ה") && q.length >= 4) return `${q} OR ${q.slice(1)}`;
  return q;
}

const SEND_RE = /^(?:תשלח|שלח|תשלחי|תכתוב|תכתבי|כתוב|לשלוח)(?:\s|$)/;
const OBJ_WORDS = new Set(["מייל", "אימייל", "הודעה", "הודעת", "הודעות", "בצאט", "בצ'אט", "צאט", "צ'אט", "בגוגל", "גוגל", "בווטסאפ"]);
const NOT_NAMES = new Set([...OBJ_WORDS, "לי", "לו", "לה", "את", "תשובה", "ש", "-", ":"]);

function isSendCommand(text) { return SEND_RE.test(clean(text)); }

function sendService(text) {
  if (/(מייל|אימייל|דואר)/.test(text)) return "gmail";
  if (CHAT.test(text) || text.includes("הודעה")) return "chat";
  return "auto";
}

const stripComma = (w) => w.replace(/^,+|,+$/g, "");

/** 'תשלח הודעה ל א המחסלת- חחח' / 'שלח לאשר מייל שזו בדיקה' / 'תשלח לדנה: הפגישה נדחתה'. */
function parseSend(t) {
  const svc = sendService(t);
  let rest = t.replace(SEND_RE, "").trim();
  rest = rest.replace(/\s*[-–:]\s*/, " | ");  // מפריד מפורש בין נמען לתוכן
  const words = rest.split(/\s+/).filter(Boolean);
  const personWords = [];
  let i = 0;
  while (i < words.length && OBJ_WORDS.has(stripComma(words[i]))) i++;
  if (i < words.length && (words[i] === "ל" || words[i] === "אל")) i++;
  else if (i < words.length && words[i].startsWith("ל") && words[i].length > 2) words[i] = words[i].slice(1);
  while (i < words.length && personWords.length < 3) {
    const w = words[i];
    if (w === "|" || OBJ_WORDS.has(stripComma(w)) || (w.startsWith("ש") && personWords.length && w.length > 2)) break;
    personWords.push(stripComma(w));
    i++;
  }
  const bodyWords = words.slice(i).filter((w) => w !== "|");
  while (bodyWords.length && OBJ_WORDS.has(stripComma(bodyWords[0]))) bodyWords.shift();
  const b = body(bodyWords.join(" "));
  const p = personWords.join(" ").trim();
  return { intent: "send_message", service: svc, person: p || null, body: b || null, subject: null };
}

const REPLY_PARSE = new RegExp("^(?:תענה|תעני|ענה|תגיב|" + SEND_VERB + ")\\s+(?:לו|לה|להם|תשובה)(?=\\s|$)(?:\\s+תשובה)?\\s*(.*)$");
const SEARCH_BODY = /(?:תחפש|חפש|תמצא|תמצאי|חפשי)\s+(?:לי\s+)?(?:את\s+)?(?:ה?מיילים|ה?מייל|ה?הודעות|ה?הודעה|הודעות|הודעה)?\s*(?:ש)?(?:מדבר\S*|מזכיר\S*|כתוב בה\S*)?\s*(?:על|לגבי|עם המילה|עם המילים)?\s*(.+)$/;
const FROM_PERSON = new RegExp("(?:קיבלתי|מייל|מיילים|הודעה|הודעות|האחרון|האחרונה|האחרונים|האחרונות|שלח לי|כתב לי|כתבה לי)"
  + "(?:\\s+\\S+)?\\s+מ(?!יילים?" + WB_END + ")(\\S{2,})(?:\\s+(?:ב)?צ'?אט)?$", "u");
const UNREAD = new RegExp("(חדשים|חדשות|חדש" + WB_END + "|לא נקרא|שלא קראתי)", "u");

function parse(text) {
  const t = clean(text);
  if (!t) return null;
  const svc = service(t);

  let m = REPLY_PARSE.exec(t);
  if (m) return { intent: "reply", body: body(m[1]) || null };

  if (SEND_RE.test(t)) return parseSend(t);

  if (/(^|\s)(תסכם|סכם|תסכמי|סיכום)(\s|$)/.test(t)) return { intent: "summarize", service: svc };

  m = /בנושא\s+(.+)$/.exec(t);
  if (m) return { intent: "search_topic", service: "gmail", topic: clean(m[1]), count: count(t, 5) };

  m = SEARCH_BODY.exec(t);
  if (m && m[1]) {
    const q = m[1].replace(/^(?:ב)?צ'?אט\s*/, "").trim();
    if (q) return { intent: "search_body", service: svc, query: searchQuery(q), count: count(t, 5) };
  }

  m = FROM_PERSON.exec(t);
  if (m && !/(חדשים|חדשות|לא נקרא)/.test(t)) {
    return { intent: "from_person", service: svc, person: person(m[1]), count: count(t, 1) };
  }

  if (UNREAD.test(t)) return { intent: "unread", service: svc, count: count(t, 5) };

  if (/(מיילים|מייל|הודעות|הודעה|דואר)/.test(t) && /(אחרו|תביא|מה יש|תקרא|תראה|הצג)/.test(t)) {
    return { intent: "list_recent", service: svc, count: count(t, 3) };
  }
  return null;
}

// ---------- כתובות מייל, גם כשהן נאמרות בקול ----------
const SPOKEN = [
  [new RegExp("\\s*(?:שטרודל|את\\s*סיין)\\s*|\\s+at\\s+", "gi"), "@"],
  [/\s*(?:נקודה|דוט|dot)\s*/gi, "."],
  [/ג'?ימייל|ג׳ימייל|גימייל|גמייל/gi, "gmail"],
  [new RegExp("(?<=\\.)\\s*(?:קום|כום|com)" + WB_END, "giu"), "com"],
  [/(?<=\.)\s*(?:קו\s*איל|co\.?il)/gi, "co.il"],
  [new RegExp("(?<=\\.)\\s*(?:נט|net)" + WB_END, "giu"), "net"],
  [new RegExp("(?<=\\.)\\s*(?:אורג|org)" + WB_END, "giu"), "org"],
  [/וואלה/gi, "walla"], [/יאהו/gi, "yahoo"],
  [/אאוטלוק|הוטמייל/gi, (m0) => (m0.includes("או") ? "outlook" : "hotmail")],
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const AT_WORD = new RegExp("שטרודל|@|" + WB_START + "at" + WB_END, "u");

/** מוצא כתובת מייל בטקסט, כולל כתובת שנאמרה בקול: 'itamar שטרודל ג'ימייל נקודה קום'. */
function findEmail(text) {
  let m = EMAIL.exec(text || "");
  if (m) return m[0].toLowerCase();
  let t = text || "";
  if (!AT_WORD.test(t)) return null;
  for (const [pat, rep] of SPOKEN) t = t.replace(pat, rep);
  m = /([A-Za-z0-9._%+-]+)\s*@\s*([A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(t);
  return m ? `${m[1]}@${m[2]}`.toLowerCase() : null;
}

const TAIL_TAGS = /\s+(?:במייל|באימייל|בצ'?אט|בגוגל צ'?אט|בהודעה)\s*[.!]?$/;

/**
 * התוכן לשליחה הוא תמיד המילים של המשתמש עצמו: מהמקום שבו התוכן מתחיל ועד סוף המשפט.
 * ה-AI רק מצביע איפה התוכן מתחיל - הוא לא מנסח ולא מקצר אותו.
 */
function anchorBody(aiBody, text) {
  const words = String(aiBody || "").split(/\s+/).filter(Boolean);
  const t = String(text || "").trim();
  if (!words.length || !t) return null;
  const w0 = words[0];
  const firsts = [w0].concat(w0.startsWith("ש") && w0.length > 2 && !SHE_WORDS.has(w0) ? [w0.slice(1)] : []);
  let m = null;
  for (const f of firsts) {
    const first = escapeRe(f);
    const two = first + (words.length > 1 ? "\\s+" + escapeRe(words[1]) : "");
    m = new RegExp("(?:^|[\\s:\\-–,])ש?(" + two + ")", "du").exec(t)
      || new RegExp("(?:^|[\\s:\\-–,])ש?(" + first + ")(?=\\s|$|[,.!?])", "du").exec(t);
    if (m) break;
  }
  if (!m) return null;
  let b = t.slice(m.indices[1][0]).trim();
  b = b.replace(TAIL_TAGS, "").trim();
  return b || null;
}

module.exports = {
  COUNT_WORDS, NOT_NAMES, SHE_WORDS, clean, body, count, parse, parseSend, isSendCommand, sendService,
  findEmail, anchorBody,
};
