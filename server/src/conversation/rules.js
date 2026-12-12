"use strict";
/**
 * כללים דטרמיניסטיים: אישור/ביטול/עריכה, בחירה מרשימה, וזיהוי מהיר של בקשות קצרות.
 * אישור שליחה לעולם לא נקבע על ידי ה-AI - רק על ידי הכללים כאן.
 */
const { normalize, score } = require("../names");
const { WB_START } = require("../util");

const CONFIRM_WORDS = new Set(["כן", "שלח", "תשלח", "לשלוח", "אשר", "מאשר", "מאשרת", "אישור", "בסדר", "יאללה",
  "סבבה", "אוקיי", "אוקי", "בבקשה", "נכון", "בדיוק", "ok", "yes"]);
const CANCEL_WORDS = new Set(["לא", "בטל", "תבטל", "תבטלי", "ביטול", "עזוב", "עזבי", "די", "עצור", "stop", "cancel"]);
const EDIT_RE = /(שנה|תשנה|תשני|תתקן|תקן|תוסיף|תוסיפי|תחליף|במקום|תכתוב|תכתבי|תוריד|תמחק)/;
const ORDINALS = {
  "ראשון": 1, "הראשון": 1, "הראשונה": 1, "ראשונה": 1, "אחד": 1, "אחת": 1,
  "שני": 2, "השני": 2, "השנייה": 2, "שנייה": 2, "שתיים": 2, "שניים": 2,
  "שלישי": 3, "השלישי": 3, "השלישית": 3, "שלוש": 3, "שלושה": 3,
  "רביעי": 4, "הרביעי": 4, "הרביעית": 4, "ארבע": 4, "ארבעה": 4,
  "חמישי": 5, "החמישי": 5, "החמישית": 5, "חמש": 5, "חמישה": 5,
};
const DONT_SEND = new RegExp(WB_START + "אל (ת|לשלוח)", "u");

/** 'confirm' | 'cancel' | 'edit' | 'other' - לתשובה על טיוטה שממתינה לאישור. */
function classifyReply(text) {
  const norm = normalize(text);
  const words = norm.split(/\s+/).filter(Boolean);
  if (!words.length) return "other";
  if (norm.includes("לא משנה") || words.some((w) => ["בטל", "תבטל", "תבטלי", "ביטול", "cancel"].includes(w))) return "cancel";
  if (DONT_SEND.test(norm)) return "cancel";
  if (words.every((w) => CANCEL_WORDS.has(w))) return "cancel";
  if (EDIT_RE.test(text)) return "edit";
  if (words.length <= 4 && words.every((w) => CONFIRM_WORDS.has(w))) return "confirm";
  if (CANCEL_WORDS.has(words[0]) && words.length <= 3) return "cancel";
  return "other";
}

function parseChoice(text, options) {
  for (const w of normalize(text).split(/\s+/).filter(Boolean)) {
    if (/^\d+$/.test(w) && +w >= 1 && +w <= options.length) return +w - 1;
    if (w in ORDINALS && ORDINALS[w] <= options.length) return ORDINALS[w] - 1;
  }
  const scored = options.map((o, i) => [score(text, o.name || "", o.email || ""), i])
    .sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  if (scored.length && scored[0][0] >= 0.8 && (scored.length === 1 || scored[0][0] > scored[1][0] + 0.05)) {
    return scored[0][1];
  }
  return null;
}

const REPEAT = /(תחזור|תחזרי|חזור על|מה אמרת|עוד פעם|שוב פעם|לא שמעתי)/;
const PREV = /^(ו?עכשיו |טוב |אוקיי? )?(תביא |תביאי |תקרא |תקריא )?(את )?(ה?קודם|ה?קודמת|זה שלפני)\??$/;
const NEXT = /^(ו?עכשיו |טוב |אוקיי? )?(תביא |תביאי |תקרא |תקריא )?(את )?(הבא|הבאה|עוד אחד|עוד אחת|יש עוד|עוד|תמשיך|המשך|הלאה|קדימה)\??$/;
const READ = /(תקרא|תקראי|תקריא|תקריאי|מה כתוב)( לי)? ?(אותו|אותה|בו|בה|אותה|את זה|את ההודעה|את המייל)?\??$/;
const CANCEL_IDLE = /^(לא משנה|עזוב|עזבי|תבטל|בטל|ביטול|די|עצור)[.!]?$/;

/** בקשות קצרות וברורות - בלי לפנות ל-AI (מהיר יותר בשיחה קולית). */
function quickIntent(text) {
  const t = normalize(text);
  if (!t) return null;
  const n = t.split(/\s+/).length;
  if (CANCEL_IDLE.test(t)) return { intent: "cancel" };
  if (REPEAT.test(t) && n <= 5) return { intent: "repeat" };
  if (PREV.test(t)) return { intent: "previous" };
  if (NEXT.test(t)) return { intent: "next" };
  if (READ.test(t) && n <= 5) return { intent: "read_current" };
  return null;
}

module.exports = { CONFIRM_WORDS, CANCEL_WORDS, ORDINALS, classifyReply, parseChoice, quickIntent };
