"use strict";
/** נתיבים כלליים: פרופיל, מצב מערכת, שיחה, אישור/ביטול פעולות, קול, וחיבור לגוגל. */
const express = require("express");
const config = require("../config");
const ai = require("../ai");
const manager = require("../conversation/manager");
const googleAuth = require("../googleAuth");
const tts = require("../speech/tts");
const stt = require("../speech/stt");
const gmail = require("../services/gmail");
const gchat = require("../services/chat");
const { authenticate, requireActive, takeQuota, publicUser } = require("../users");
const { tracked } = require("../activity");
const creds = require("../creds");

const router = express.Router();
const active = [authenticate, requireActive];

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

/** מכסה יומית - נבדקת לפני פעולות שעולות כסף (AI, גוגל) */
async function quota(req, res, next) {
  try {
    if (await takeQuota(req.user, req.settings)) return next();
    return res.status(429).json({ error: "quota_exceeded", detail: "הגעת למכסת הבקשות היומית. אפשר להמשיך מחר, או לפנות למנהל." });
  } catch (e) { return next(e); }
}

router.get("/health", (req, res) => res.json({ status: "ok" }));

/** מי אני, באיזה סטטוס, והאם מחובר לגוגל - גם למשתמש שממתין לאישור */
router.get("/me", authenticate, (req, res) => {
  const setup = creds.publicView(req.creds);
  res.json({ user: publicUser(req.user), banner: req.settings.banner || "", maintenance: !!req.settings.maintenance,
    googleConfigured: setup.google || setup.sharedGoogle, setup: { ...setup, redirectUri: config.REDIRECT_URI } });
});

// ---------- המפתחות האישיים (אשף ההגדרה) ----------
router.get("/setup", ...active, (req, res) => {
  res.json({ ...creds.publicView(req.creds), redirectUri: config.REDIRECT_URI, origin: config.PUBLIC_URL });
});

const CLIENT_ID_RE = /^[\w-]+\.apps\.googleusercontent\.com$/;
router.put("/setup", ...active, tracked("setup.save", async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.geminiKey !== undefined) {
    const k = str(b.geminiKey, 500).replace(/\s+/g, "");
    if (k && !/^[\x21-\x7e]{20,}$/.test(k)) return res.status(400).json({ detail: "המפתח של Gemini לא נראה תקין. העתק אותו שוב מ-Google AI Studio, בלי רווחים." });
    patch.geminiKey = k;
  }
  if (b.googleClientId !== undefined) {
    const id = str(b.googleClientId, 200).trim();
    if (id && !CLIENT_ID_RE.test(id)) return res.status(400).json({ detail: "ה-Client ID צריך להסתיים ב-.apps.googleusercontent.com" });
    patch.googleClientId = id;
  }
  if (b.googleClientSecret !== undefined) {
    const sec = str(b.googleClientSecret, 500).replace(/\s+/g, "");
    if (sec && !/^[\x21-\x7e]{10,}$/.test(sec)) return res.status(400).json({ detail: "ה-Client Secret לא נראה תקין." });
    patch.googleClientSecret = sec;
  }
  let gemini = null;
  if (patch.geminiKey) {
    // בודקים את המפתח החדש מול גוגל לפני שמירה
    gemini = await creds.run({ ...req.creds, geminiKey: patch.geminiKey }, () => { ai.setModel(req.settings.aiModel); return ai.ping(true); });
    if (!gemini.ok) return res.status(400).json({ detail: `המפתח לא עבד: ${gemini.detail || "גוגל דחתה אותו"}` });
  }
  const changedGoogle = patch.googleClientId !== undefined || patch.googleClientSecret !== undefined;
  const saved = await creds.save(req.user.uid, patch);
  if (changedGoogle) googleAuth.forget(req.user.uid);
  res.json({ ...creds.publicView(saved), redirectUri: config.REDIRECT_URI, origin: config.PUBLIC_URL, gemini });
}));

router.post("/setup/test", ...active, async (req, res) => {
  ai.setModel(req.settings.aiModel);
  res.json({ ai: await ai.ping(true) });
});

router.get("/status", ...active, async (req, res) => {
  ai.setModel(req.settings.aiModel);
  res.json({ ai: await ai.ping(), google: !!req.user.googleConnected, googleEmail: req.user.googleEmail || "",
    tts: { voices: tts.VOICES, default: req.settings.ttsVoice }, stt: stt.available() });
});

router.post("/chat", ...active, quota, tracked("chat", async (req, res) => {
  ai.setModel(req.settings.aiModel);
  const message = str(req.body && req.body.message, 4000);
  const sid = str(req.body && req.body.session_id, 64) || null;
  res.json(await manager.handle(req.user.uid, sid, message));
}));

router.post("/actions/:id/confirm", ...active, tracked("action.confirm", async (req, res) => {
  res.json(await manager.confirm(req.user.uid, str(req.body && req.body.session_id, 64), str(req.params.id, 20)));
}));

router.post("/actions/:id/cancel", ...active, tracked("action.cancel", async (req, res) => {
  res.json(await manager.cancel(req.user.uid, str(req.body && req.body.session_id, 64), str(req.params.id, 20)));
}));

router.get("/conversation/:sid", ...active, async (req, res) => {
  res.json(await manager.history(req.user.uid, str(req.params.sid, 64)));
});

router.delete("/conversation/:sid", ...active, async (req, res) => {
  res.json(await manager.reset(req.user.uid, str(req.params.sid, 64)));
});

// ---------- קול ----------
router.post("/stt", ...active, quota, tracked("stt", async (req, res) => {
  const audio = req.rawBody || (Buffer.isBuffer(req.body) ? req.body : null);
  if (!audio || !audio.length || audio.length > 15000000) return res.status(400).json({ detail: "הקלטה ריקה או ארוכה מדי" });
  let mime = String(req.get("content-type") || "audio/wav").split(";")[0];
  if (!["audio/wav", "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"].includes(mime)) mime = "audio/wav";
  ai.setModel(req.settings.aiModel);
  const names = [...gmail.cachedContactNames(req.user.uid), ...gchat.cachedLabelNames(req.user.uid)];
  try {
    res.json({ text: await stt.transcribe(audio, mime, names) });
  } catch (e) {
    if (e instanceof stt.STTUnavailable) return res.status(503).json({ detail: `stt_unavailable: ${e.message}` });
    throw e;
  }
}));

router.get("/tts/voices", ...active, (req, res) => {
  res.json({ voices: Object.entries(tts.VOICES).map(([id, name]) => ({ id, name })),
    speeds: [{ id: "slow", name: "איטי" }, { id: "normal", name: "רגיל" }, { id: "fast", name: "מהיר" }, { id: "faster", name: "מהיר מאוד" }],
    default: req.settings.ttsVoice || tts.DEFAULT_VOICE });
});

router.post("/tts", ...active, tracked("tts", async (req, res) => {
  try {
    const audio = await tts.synthesize(str(req.body && req.body.text, 3000), str(req.body && req.body.voice, 60),
      str(req.body && req.body.speed, 10), req.settings.ttsVoice);
    res.set("Cache-Control", "no-store").type("audio/mpeg").send(audio);
  } catch (e) {
    if (e instanceof tts.TTSUnavailable) return res.status(503).json({ detail: "tts_unavailable" });
    throw e;
  }
}, { log: false, count: false }));

// ---------- חיבור לחשבון גוגל (Gmail + Chat) ----------
router.get("/auth/google/url", ...active, async (req, res) => {
  res.json({ url: await googleAuth.startLogin(req.user.uid) });
});

const page = (title, body, ok) => `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,"Segoe UI",Arial,sans-serif;background:#f5f6f8;color:#1d2330;display:grid;place-items:center;min-height:100vh;margin:0}
.c{background:#fff;border:1px solid #e3e6eb;border-radius:16px;padding:32px 28px;max-width:420px;text-align:center;box-shadow:0 8px 30px #1d23300f}
.i{width:52px;height:52px;border-radius:50%;margin:0 auto 14px;display:grid;place-items:center;font-size:26px;background:${ok ? "#e7f6ef" : "#fdecec"};color:${ok ? "#13795b" : "#b42318"}}
a{display:inline-block;margin-top:18px;background:#2f5fd0;color:#fff;padding:10px 20px;border-radius:10px;text-decoration:none}</style></head>
<body><div class="c"><div class="i">${ok ? "✓" : "!"}</div><h2>${title}</h2><p>${body}</p><a href="/">חזרה ל-NEXUS</a></div></body></html>`;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

router.get("/auth/google/callback", async (req, res) => {
  if (req.query.error) return res.status(400).send(page("החיבור לא הושלם", `גוגל החזירה: ${esc(req.query.error)}`, false));
  try {
    const r = await googleAuth.finishLogin(str(req.query.state, 100), str(req.query.code, 2000));
    return res.send(page("החשבון חובר בהצלחה", `NEXUS מחובר עכשיו ל-${esc(r.email || "חשבון הגוגל שלך")}.`, true));
  } catch (e) {
    console.warn("google callback failed:", e.message);
    return res.status(400).send(page("החיבור לא הושלם", esc(e.message || "נסה שוב מהאתר."), false));
  }
});

router.post("/auth/google/disconnect", ...active, tracked("google.disconnect", async (req, res) => {
  await googleAuth.disconnect(req.user.uid);
  res.json({ ok: true });
}));

module.exports = { router, quota };
