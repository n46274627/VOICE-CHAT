"use strict";
/**
 * תמלול מדויק של הקלטות (Speech-to-Text) בעזרת Gemini - במקום זיהוי הדיבור של הדפדפן.
 * ההקלטה נשלחת לגוגל רק לצורך התמלול. לא נשמרת בשרת.
 */
const config = require("../config");
const ai = require("../ai");
const ctx = require("../context");
const creds = require("../creds");
const { sleep } = require("../util");

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";
const PROMPT = "תמלל במדויק את מה שנאמר בהקלטה. הדובר מדבר בעברית (לפעמים משלב שמות או מילים באנגלית). "
  + "החזר רק את הטקסט שנאמר, מילה במילה, בלי הסברים, בלי מרכאות ובלי תוספות. "
  + "מספרים - בספרות. כתובות מייל - כפי שנאמרו במילים (למשל: דוד נקודה כהן שטרודל ג'ימייל נקודה קום). "
  + "אם אין בהקלטה דיבור ברור - החזר מחרוזת ריקה.";

class STTUnavailable extends Error {}

function available() { return !!creds.geminiKey(); }

/** names: שמות של אנשי קשר ושיחות שכבר בזיכרון - כדי שהתמלול יכתוב שמות נכון. */
async function transcribe(audio, mime = "audio/wav", names = []) {
  if (!available()) throw new STTUnavailable("no_gemini_key");
  let prompt = PROMPT;
  const seen = new Set(), hints = [];
  for (let n of names) {
    n = String(n || "").split(/\s+/).join(" ").slice(0, 40);
    if (n && !n.includes("@") && !seen.has(n.toLowerCase())) { seen.add(n.toLowerCase()); hints.push(n); }
  }
  if (hints.length) prompt += " שמות של אנשים ושיחות שהדובר עשוי להזכיר (כתוב אותם בדיוק כך אם הם נאמרים): " + hints.slice(0, 120).join(", ");
  const body = {
    contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: Buffer.from(audio).toString("base64") } }] }],
    generationConfig: { temperature: 0 },
  };
  const model = config.STT_MODEL || ai.model();
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await fetch(GEMINI_URL.replace("{model}", model), {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": creds.geminiKey() },
        body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
      });
    } catch (e) {
      last = e.name;
      continue;
    }
    if (r.status === 200) {
      ctx.bump("sttCalls");
      try {
        const data = await r.json();
        const parts = (data.candidates[0].content || {}).parts || [];
        return parts.map((p) => p.text || "").join(" ").trim().replace(/^"+|"+$/g, "").trim();
      } catch {
        return "";
      }
    }
    last = `HTTP ${r.status}`;
    if ([429, 500, 503].includes(r.status) && attempt === 0) { await sleep(1500); continue; }
    break;
  }
  console.warn("STT failed:", last);
  throw new STTUnavailable(last);
}

module.exports = { transcribe, available, STTUnavailable };
