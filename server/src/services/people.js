"use strict";
/**
 * זיהוי שמות חכם - משמש בכל מקום שיש בו שם: שליחה, קריאה, חיפוש, מייל וצ'אט.
 * 1. ה-AI מתרגם את השם לאיותים אפשריים בעברית ובאנגלית (הדר -> Hadar...).
 * 2. כל איות מושווה לכל אנשי הקשר/השיחות (כולל דמיון צליל ושגיאות כתיב).
 * 3. מוחזרת רשימה של ההתאמות הקרובות ביותר - והמשתמש בוחר.
 */
const ai = require("../ai");
const { AIError } = require("../errors");
const { normalize, score, translitWord, round3 } = require("../names");
const { uniq } = require("../util");
const gmail = require("./gmail");
const chat = require("./chat");
const commands = require("../conversation/commands");

const TRANSLIT_PROMPT = "קבל שם של אדם, קבוצה או שיחה, והחזר JSON בלבד: {\"variants\": [...]} עם עד 5 איותים אפשריים "
  + "של אותו שם - בעברית ובאנגלית (תעתיק), כולל כינויים נפוצים. "
  + "דוגמה: \"הדר\" -> {\"variants\":[\"הדר\",\"Hadar\",\"Hadar\"]}. "
  + "דוגמה: \"yossi\" -> {\"variants\":[\"yossi\",\"יוסי\",\"יוסף\",\"Yosef\"]}.";
const _cache = new Map();
const MIN_SCORE = 0.55;   // נמוך בכוונה: מציגים גם שמות דומים, והמשתמש בוחר
const MAX_OPTIONS = 8;

const EN2HE = [["sh", "ש"], ["ch", "ח"], ["kh", "ח"], ["tz", "צ"], ["ts", "צ"], ["th", "ת"], ["ph", "פ"],
  ["a", "א"], ["b", "ב"], ["c", "ק"], ["d", "ד"], ["e", ""], ["f", "פ"], ["g", "ג"], ["h", "ה"],
  ["i", "י"], ["j", "ג'"], ["k", "ק"], ["l", "ל"], ["m", "מ"], ["n", "נ"], ["o", "ו"], ["p", "פ"],
  ["q", "ק"], ["r", "ר"], ["s", "ס"], ["t", "ט"], ["u", "ו"], ["v", "ב"], ["w", "ו"], ["x", "קס"],
  ["y", "י"], ["z", "ז"]];
const FINALS = { "כ": "ך", "מ": "ם", "נ": "ן", "פ": "ף", "צ": "ץ" };
const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);

function heToEn(word) {
  const base = translitWord(word);
  const forms = new Set([base, word.includes("ש") ? base.replace(/s/g, "sh") : base,
    word.includes("ח") ? base.replace(/h/g, "ch") : base]);
  if (base.endsWith("i")) forms.add(base.slice(0, -1) + "y");
  return [...forms].filter((f) => f && isAscii(f));
}

function enToHe(word) {
  const w = word.toLowerCase();
  let out = "", i = 0;
  while (i < w.length) {
    const hit = EN2HE.find(([a]) => w.startsWith(a, i));
    if (hit) {
      if (!(hit[0] === "a" && i > 0)) out += hit[1];   // א רק בתחילת מילה
      i += hit[0].length;
    } else i++;
  }
  const last = out.slice(-1);
  if (out && FINALS[last]) out = out.slice(0, -1) + FINALS[last];
  return out;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const title = (s) => s.split(" ").map(cap).join(" ");

/** איות אוטומטי בלי AI: עברית -> אנגלית ואנגלית -> עברית (גס, אבל מספיק לחיפוש). */
function ruleVariants(name) {
  const words = name.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  if (/[֐-׿]/.test(name)) {
    const per = words.map((w) => { const f = heToEn(w); return f.length ? f : [w]; });
    const outs = per.length === 1 ? per[0] : [per.map((p) => p[0]).join(" ")];
    return outs.map((o) => (o.includes(" ") ? title(o) : cap(o)));
  }
  if (isAscii(name)) {
    const he = words.map(enToHe).join(" ").trim();
    return he ? [he] : [];
  }
  return [];
}

/** האיותים של השם בעברית ובאנגלית. ה-AI מוסיף איותים; בלי AI - רק הכללים. */
async function variants(name) {
  name = String(name || "").trim();
  if (!name) return [];
  const key = normalize(name);
  if (_cache.has(key)) return _cache.get(key);
  let out = [name, ...ruleVariants(name)];
  try {
    const data = ai.parseJson(await ai.chat([{ role: "system", content: TRANSLIT_PROMPT }, { role: "user", content: name }],
      { json: true, temperature: 0 }));
    for (let v of data.variants || []) {
      v = String(v).trim();
      if (v && v.length <= 40) out.push(v);
    }
  } catch (e) {
    if (!(e instanceof AIError)) throw e;
  }
  out = uniq(out).slice(0, 6);
  _cache.set(key, out);
  return out;
}

function clearCache() { _cache.clear(); }

const bestScore = (names, label, extra = "") => Math.max(0, ...names.map((n) => score(n, label, extra)));

/** [{label, email, name, score}] - אנשי קשר מהמייל, הקרובים ביותר לשם. */
async function gmailPeople(uid, name) {
  if (name.includes("@")) {
    const email = name.trim().toLowerCase();
    return [{ label: email, email, name: email, score: 1.0 }];
  }
  const names = await variants(name);
  const contacts = (await gmail.searchPeople(uid, names)).filter((c) => !gmail.isAutomated(c.email));
  const ranked = [];
  for (const c of contacts) {
    const s = bestScore(names, c.name || "", c.email);
    if (s >= MIN_SCORE) {
      ranked.push({ label: c.name ? `${c.name} (${c.email})` : c.email, email: c.email, name: c.name || c.email, score: round3(s) });
    }
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, MAX_OPTIONS);
}

/** [{label, space, score, private}] - שיחות/קבוצות בצ'אט, הקרובות ביותר לשם. */
async function chatSpaces(uid, name, scope = null) {
  const names = await variants(name);
  const labels = await chat.spaceLabels(uid);
  const types = new Map((await chat.listSpaces(uid)).map((sp) => [sp.space, sp]));
  const ranked = [];
  for (const lab of labels) {
    const sp = types.get(lab.space) || {};
    if (!chat.scopeOk(sp, scope)) continue;
    const aliases = lab.aliases && lab.aliases.length ? lab.aliases : [lab.name];
    let s = aliases.length ? Math.max(...aliases.map((a) => bestScore(names, a))) : 0;
    // התאמה חלקית בשם קבוצה ארוך ("סרטים" בתוך "א.סרטים וסדרות")
    if (names.some((n) => n.length >= 3 && normalize(lab.name).includes(normalize(n)))) s = Math.max(s, 0.9);
    if (s >= MIN_SCORE) ranked.push({ label: lab.name, space: lab.space, score: round3(s), private: chat.isPrivate(sp) });
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, MAX_OPTIONS);
}

/** כל השיחות/הקבוצות מהסוג המבוקש, מהפעילה לאחרונה. */
async function allSpaces(uid, scope = null) {
  const labels = new Map((await chat.spaceLabels(uid)).map((l) => [l.space, l.name]));
  return (await chat.recentSpaces(uid, 1000, scope)).map((sp) => ({
    label: labels.get(sp.space) || sp.name || sp.space, space: sp.space, private: chat.isPrivate(sp),
  }));
}

const SEARCH_PROMPT = "המשתמש מבקש לחפש בהודעות. החזר JSON בלבד: {\"word\": מילה או ביטוי לחיפוש, "
  + "\"person\": שם האדם או הקבוצה אם נאמר (בלי מ/מה/של לפניו) או null}. "
  + "דוגמה: \"תחפש את המילה בננה במיילים מהדר\" -> {\"word\":\"בננה\",\"person\":\"הדר\"}. "
  + "דוגמה: \"בננה\" -> {\"word\":\"בננה\",\"person\":null}.";

/** 'תחפש את המילה בננה במיילים מהדר' -> {word: בננה, person: הדר}. */
async function parseSearch(text) {
  try {
    const data = ai.parseJson(await ai.chat([{ role: "system", content: SEARCH_PROMPT }, { role: "user", content: text }],
      { json: true, temperature: 0 }));
    const word = String(data.word || "").trim();
    let person = String(data.person || "").trim() || null;
    if (word) {
      if (person && !text.includes(person) && !text.includes(person.slice(1))) person = null;  // לא ממציאים שמות
      return { word, person };
    }
  } catch (e) {
    if (!(e instanceof AIError)) throw e;
  }
  const m = /(?:המילה|את)\s+(\S+(?:\s\S+)?)(?:\s+ב\S+)?(?:\s+מ(\S+))?\s*$/.exec(text.trim());
  if (m) return { word: m[1], person: m[2] || null };
  const words = text.trim().split(/\s+/).filter((w) => !["תחפש", "חפש", "את", "המילה", "לי"].includes(w));
  return { word: words.join(" ") || text.trim(), person: null };
}

const EMAIL_PROMPT = "המשתמש הכתיב כתובת מייל בדיבור (בעברית או באנגלית). המר לכתובת מייל תקנית באותיות לטיניות. "
  + "\"שטרודל\"=@, \"נקודה\"=., \"קו תחתון\"=_, \"מקף\"=-, \"ג'ימייל\"=gmail, \"קום\"=com. "
  + "מילים עבריות בחלק שלפני ה-@ - תעתק לאנגלית כמו שהן נשמעות. "
  + "החזר JSON בלבד: {\"email\": \"...\"} או {\"email\": null} אם אין כתובת. "
  + "דוגמה: \"איתמר נקודה קום שטרודל ג'ימייל נקודה קום\" -> {\"email\":\"itamar.com@gmail.com\"}";

/** 'איתמר נקודה קום שטרודל ג'ימייל נקודה קום' -> 'itamar.com@gmail.com'. */
async function parseSpokenEmail(text) {
  const direct = commands.findEmail(text);
  const beforeAt = text.split(/שטרודל|@|(?<![\p{L}\p{N}_])at(?![\p{L}\p{N}_])/u)[0];
  const hasHebrewName = /[֐-׿]/.test(beforeAt.replace(/נקודה|קו תחתון|מקף/g, ""));
  if (direct && !hasHebrewName && !direct.startsWith(".")) return direct;
  try {
    const data = ai.parseJson(await ai.chat([{ role: "system", content: EMAIL_PROMPT }, { role: "user", content: text }],
      { json: true, temperature: 0 }));
    const email = String(data.email || "").trim().toLowerCase();
    if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return email;
  } catch (e) {
    if (!(e instanceof AIError)) throw e;
  }
  return direct && !direct.startsWith(".") ? direct : null;
}

/** מיילים מוכרים של אדם לפי השם שלו (לאישור לפני שליחה בצ'אט). */
async function emailsForName(uid, name) {
  const out = [];
  for (const c of await gmail.searchPeople(uid, [name])) {
    if (c.name && score(name, c.name, c.email) >= 0.85) out.push(c.email);
  }
  return out.slice(0, 3);
}

module.exports = { variants, clearCache, ruleVariants, gmailPeople, chatSpaces, allSpaces, parseSearch,
  parseSpokenEmail, emailsForName };
