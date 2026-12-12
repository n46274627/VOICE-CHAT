"use strict";
/** זיהוי שמות בעברית ובאנגלית: התאמה מלאה, חלקית, שגיאות כתיב קלות ודמיון פונטי. */

const HE = {
  "א": "a", "ב": "b", "ג": "g", "ד": "d", "ה": "h", "ז": "z", "ח": "h", "ט": "t",
  "כ": "k", "ך": "k", "ל": "l", "מ": "m", "ם": "m", "נ": "n", "ן": "n", "ס": "s",
  "ע": "a", "פ": "p", "ף": "p", "צ": "ts", "ץ": "ts", "ק": "k", "ר": "r", "ש": "s", "ת": "t",
};
const LATIN_SUBS = [["sh", "s"], ["ch", "h"], ["kh", "h"], ["ph", "p"], ["ck", "k"], ["tz", "ts"],
  ["w", "v"], ["c", "k"], ["q", "k"], ["x", "ks"], ["j", "y"]];

const MATCH_THRESHOLD = 0.78;
const AMBIGUITY_MARGIN = 0.08;

function normalize(text) {
  let t = String(text || "").normalize("NFKD").replace(/\p{M}/gu, "");
  t = t.toLowerCase().replace(/["'׳״]/g, "");
  return t.replace(/[^\p{L}\p{N}_\s]/gu, " ").trim();
}

function translitWord(w) {
  const chars = Array.from(w);
  return chars.map((ch, i) => {
    if (ch === "ו") return i === 0 ? "v" : "o";
    if (ch === "י") return i === 0 ? "y" : "i";
    if (ch === "ה" && i === chars.length - 1 && chars.length > 1) return "a";
    return HE[ch] ?? ch;
  }).join("");
}

/** שלד עיצורי: 'הדר' ו-'Hadar' => 'hdr'. */
function skeleton(word) {
  let w = translitWord(normalize(word).replace(/ /g, ""));
  for (const [a, b] of LATIN_SUBS) w = w.split(a).join(b);
  w = w.replace(/[aeiouy]/g, "");
  return w.replace(/(.)\1+/gu, "$1");
}

function tokens(text) {
  return normalize(text).split(/[\s._\-@]+/).filter(Boolean);
}

/** כמו difflib.SequenceMatcher(None, a, b).ratio() של פייתון */
function seqRatio(a, b) {
  a = Array.from(a); b = Array.from(b);
  const total = a.length + b.length;
  if (!total) return 1.0;
  let matches = 0;
  const queue = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    let besti = alo, bestj = blo, best = 0;
    let prev = new Map();
    for (let i = alo; i < ahi; i++) {
      const cur = new Map();
      for (let j = blo; j < bhi; j++) {
        if (a[i] === b[j]) {
          const k = (prev.get(j - 1) || 0) + 1;
          cur.set(j, k);
          if (k > best) { besti = i - k + 1; bestj = j - k + 1; best = k; }
        }
      }
      prev = cur;
    }
    if (best) {
      matches += best;
      if (alo < besti && blo < bestj) queue.push([alo, besti, blo, bestj]);
      if (besti + best < ahi && bestj + best < bhi) queue.push([besti + best, ahi, bestj + best, bhi]);
    }
  }
  return (2.0 * matches) / total;
}

function tokenScore(q, c) {
  if (q === c) return 1.0;
  if (q.length >= 3 && c.length >= 3 && (c.includes(q) || q.includes(c))) return 0.9;
  const sq = skeleton(q), sc = skeleton(c);
  let best = seqRatio(q, c) * 0.9;
  if (sq.length >= 2 && sq === sc) best = Math.max(best, 0.92);
  else if (sq && sc) best = Math.max(best, seqRatio(sq, sc) * 0.85);
  return best;
}

function score(query, name, email = "") {
  const q = tokens(query);
  const c = tokens(name).concat(tokens(email ? email.split("@")[0] : ""));
  if (!q.length || !c.length) return 0.0;
  const per = q.map((qt) => Math.max(...c.map((ct) => tokenScore(qt, ct))));
  return per.reduce((s, x) => s + x, 0) / per.length;
}

const round3 = (x) => Math.round(x * 1000) / 1000;

/** contacts: [{name, email}]. מחזיר רשימה ממוינת עם score. */
function rankCandidates(query, contacts, threshold = MATCH_THRESHOLD) {
  const ranked = [];
  for (const c of contacts) {
    const s = score(query, c.name || "", c.email || "");
    if (s >= threshold) ranked.push({ ...c, score: round3(s) });
  }
  ranked.sort((x, y) => y.score - x.score);
  return ranked;
}

function isAmbiguous(ranked, margin = AMBIGUITY_MARGIN) {
  if (ranked.length < 2) return false;
  // התאמה מדויקת לשם אחד גוברת על דמיון צליל לשמות אחרים
  if (ranked[0].score >= 0.99 && ranked[1].score < 0.99) return false;
  return ranked[1].score >= ranked[0].score - margin;
}

module.exports = {
  MATCH_THRESHOLD, AMBIGUITY_MARGIN, normalize, translitWord, skeleton, seqRatio, score,
  rankCandidates, isAmbiguous, round3,
};
