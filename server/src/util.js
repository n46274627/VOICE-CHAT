"use strict";
/** כלי עזר משותפים: גבולות מילה בעברית, זמן ישראל, הרצה מקבילית מוגבלת. */

// ב-JavaScript \b לא מכיר אותיות עבריות, לכן משתמשים בגבולות מילה מפורשים
const W = "[\\p{L}\\p{N}_]";
const WB_START = `(?<!${W})`;
const WB_END = `(?!${W})`;

function escapeRe(s) {
  return String(s).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

const IL_TZ = "Asia/Jerusalem";
const _fmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: IL_TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
});
const WEEKDAY = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** חלקי תאריך בשעון ישראל. weekday כמו בפייתון: שני=0 ... ראשון=6 */
function ilParts(date) {
  const p = {};
  for (const { type, value } of _fmt.formatToParts(date)) p[type] = value;
  const hour = p.hour === "24" ? "00" : p.hour;
  return {
    year: +p.year, month: +p.month, day: +p.day, hour, minute: p.minute,
    weekday: WEEKDAY[p.weekday], key: `${p.year}-${p.month}-${p.day}`,
  };
}

function ilDayKey(date = new Date()) { return ilParts(date).key; }

/** מפתח היום בישראל לפני n ימים */
function ilDayKeyOffset(days, from = new Date()) {
  return ilDayKey(new Date(from.getTime() - days * 86400000));
}

function parseIso(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** הרצה מקבילית עם הגבלה (כמו ThreadPoolExecutor.map) - שומר על הסדר */
async function parallel(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** מסיר כפילויות ושומר על הסדר */
function uniq(arr) { return [...new Set(arr)]; }

// ---------- זמנים ברזולוציית מיקרו-שנייה (כמו ב-Google Chat) ----------
function isoToMicros(iso) {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/.exec(iso || "");
  if (!m) {
    const d = parseIso(iso);
    if (!d) return null;
    return BigInt(d.getTime()) * 1000n;
  }
  const base = Date.parse(m[1] + (m[3] || "Z"));
  const frac = ((m[2] || "") + "000000").slice(0, 6);
  return BigInt(base) * 1000n + BigInt(frac);
}

function microsToIso(us) {
  const ms = us / 1000n;
  const micro = (us % 1000000n + 1000000n) % 1000000n;
  const d = new Date(Number(ms));
  return d.toISOString().slice(0, 19) + "." + String(micro).padStart(6, "0") + "Z";
}

function isoShift(iso, deltaMicros) {
  const us = isoToMicros(iso);
  return us === null ? iso : microsToIso(us + BigInt(deltaMicros));
}

module.exports = {
  W, WB_START, WB_END, escapeRe, IL_TZ, ilParts, ilDayKey, ilDayKeyOffset, parseIso,
  parallel, sleep, uniq, isoToMicros, microsToIso, isoShift,
};
