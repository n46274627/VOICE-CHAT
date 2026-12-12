"use strict";
/**
 * דיבור טבעי בעברית (Text-to-Speech) עם Google Cloud Text-to-Speech, דרך מפתח API.
 * המפתח: TTS_API_KEY של השרת, ואם אין - מפתח ה-Gemini של המשתמש (עובד רק אם הפעיל בפרויקט שלו את
 * "Cloud Text-to-Speech API"). אם לא זמין - האתר עובר לקול של הדפדפן, בלי שגיאה למשתמש.
 */
const crypto = require("node:crypto");
const ctx = require("../context");
const config = require("../config");
const creds = require("../creds");

/** הקולות העבריים שאפשר לבחור (רשימה סגורה - לא מקבלים שם קול שרירותי מהדפדפן) */
const VOICES = {
  "he-IL-Wavenet-B": "קול גברי - עמוק",
  "he-IL-Wavenet-D": "קול גברי - בהיר",
  "he-IL-Wavenet-A": "קול נשי",
};
const RATES = { slow: 0.85, normal: 1.0, fast: 1.15, faster: 1.3 };
const DEFAULT_VOICE = "he-IL-Wavenet-B";

const _cache = new Map();
const CACHE_MAX = 80;
let _lastError = "";
const _denied = new Map();   // מפתחות שגוגל דחתה (השירות לא הופעל) -> מתי. לא מנסים שוב במשך 20 דקות

class TTSUnavailable extends Error {}

const apiKey = () => config.TTS_API_KEY || creds.geminiKey();

/** מחזיר MP3 (Buffer). זורק TTSUnavailable אם השירות לא זמין. */
async function synthesize(text, voice = "", speed = "", defaultVoice = DEFAULT_VOICE) {
  voice = VOICES[voice] ? voice : (VOICES[defaultVoice] ? defaultVoice : DEFAULT_VOICE);
  const rate = RATES[speed] || 1.0;
  text = String(text || "").trim().slice(0, 3000);
  if (!text) throw new TTSUnavailable("empty");
  const key = crypto.createHash("sha256").update(`${voice}|${rate}|${text}`).digest("hex");
  if (_cache.has(key)) {
    const v = _cache.get(key);
    _cache.delete(key); _cache.set(key, v);
    return v;
  }
  const k = apiKey();
  if (!k) throw new TTSUnavailable("no_key");
  const kid = crypto.createHash("sha256").update(k).digest("hex").slice(0, 16);
  if (Date.now() - (_denied.get(kid) || 0) < 20 * 60 * 1000) throw new TTSUnavailable("tts_not_enabled");
  let audio;
  try {
    const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": k },
      body: JSON.stringify({ input: { text }, voice: { languageCode: "he-IL", name: voice },
        audioConfig: { audioEncoding: "MP3", speakingRate: rate } }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await r.json().catch(() => ({}));
    if (r.status !== 200) {
      if (r.status === 403 || r.status === 400) _denied.set(kid, Date.now());
      throw new Error(`HTTP ${r.status} ${String((data.error && data.error.message) || "").slice(0, 140)}`);
    }
    audio = Buffer.from(data.audioContent || "", "base64");
    _lastError = "";
  } catch (e) {
    _lastError = String(e.message || e.name).slice(0, 180);
    throw new TTSUnavailable(_lastError);
  }
  if (!audio.length) throw new TTSUnavailable("no audio");
  ctx.bump("ttsChars", text.length);
  _cache.set(key, audio);
  while (_cache.size > CACHE_MAX) _cache.delete(_cache.keys().next().value);
  return audio;
}

function lastError() { return _lastError; }

module.exports = { VOICES, RATES, DEFAULT_VOICE, synthesize, TTSUnavailable, lastError };
