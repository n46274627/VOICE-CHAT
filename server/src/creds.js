"use strict";
/**
 * המפתחות האישיים של כל משתמש: מפתח Gemini, ו-Client ID / Secret של אפליקציית Google שלו.
 * נשמרים מוצפנים (AES-256-GCM) במסמך user_creds/{uid}. המפתח להצפנה נמצא רק בשרת (ENCRYPTION_KEY).
 * הדפדפן לעולם לא מקבל את הערכים עצמם - רק "מוגדר / לא מוגדר" וארבעת התווים האחרונים.
 *
 * בזמן בקשה, המפתחות של המשתמש זמינים דרך current() (AsyncLocalStorage), כך ש-ai / stt / tts
 * משתמשים אוטומטית במפתח של מי ששלח את הבקשה.
 */
const crypto = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const config = require("./config");
const { db } = require("./db");

const als = new AsyncLocalStorage();
const _cache = new Map();   // uid -> {at, data}
const CACHE_MS = 60 * 1000;
const FIELDS = ["geminiKey", "googleClientId", "googleClientSecret"];

function key() {
  const raw = config.ENCRYPTION_KEY;
  if (!raw) {
    if (process.env.NODE_ENV === "production") throw new Error("ENCRYPTION_KEY חסר בהגדרות השרת");
    return crypto.createHash("sha256").update("nexus-dev-only-key").digest();
  }
  return crypto.createHash("sha256").update(raw).digest();
}

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

function decrypt(blob) {
  try {
    const [iv, tag, enc] = String(blob).split(".").map((s) => Buffer.from(s, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
  } catch { return ""; }
}

/** המפתחות של משתמש (מפוענחים). ריק אם לא הוגדרו. */
async function load(uid) {
  const c = _cache.get(uid);
  if (c && Date.now() - c.at < CACHE_MS) return c.data;
  const snap = await db().doc(`user_creds/${uid}`).get();
  const raw = snap.exists ? snap.data() : {};
  const data = { uid };
  for (const f of FIELDS) data[f] = raw[f] ? decrypt(raw[f]) : "";
  data.updatedAt = raw.updatedAt || null;
  _cache.set(uid, { at: Date.now(), data });
  return data;
}

/** שמירה. ערך ריק ("") מוחק שדה; שדה שלא נשלח (undefined) לא משתנה. */
async function save(uid, patch) {
  const out = { updatedAt: Date.now() };
  const { FieldValue } = require("./db");
  for (const f of FIELDS) {
    if (patch[f] === undefined) continue;
    const v = String(patch[f] || "").trim();
    out[f] = v ? encrypt(v) : FieldValue().delete();
  }
  await db().doc(`user_creds/${uid}`).set(out, { merge: true });
  _cache.delete(uid);
  return load(uid);
}

async function remove(uid) {
  await db().doc(`user_creds/${uid}`).delete();
  _cache.delete(uid);
}

const last4 = (s) => (s ? "••••" + s.slice(-4) : "");

/** מה מותר להראות לדפדפן */
function publicView(c) {
  return {
    gemini: !!c.geminiKey, geminiHint: last4(c.geminiKey),
    googleClientId: c.googleClientId || "", googleSecret: !!c.googleClientSecret, googleSecretHint: last4(c.googleClientSecret),
    google: !!(c.googleClientId && c.googleClientSecret),
    sharedGemini: !!config.GEMINI_API_KEY, sharedGoogle: !!(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET),
  };
}

// ---------- הקשר הבקשה ----------
function run(data, fn) { return als.run(data, fn); }
function current() { return als.getStore() || null; }

/** מפתח Gemini לבקשה הנוכחית: של המשתמש, ואם אין - המפתח המשותף של השרת (אם הוגדר) */
function geminiKey() {
  const c = current();
  return (c && c.geminiKey) || config.GEMINI_API_KEY || "";
}

/** פרטי אפליקציית Google של משתמש (לחיבור Gmail / Chat) */
async function googleApp(uid) {
  const c = await load(uid);
  if (c.googleClientId && c.googleClientSecret) return { id: c.googleClientId, secret: c.googleClientSecret, own: true };
  if (config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET) return { id: config.GOOGLE_CLIENT_ID, secret: config.GOOGLE_CLIENT_SECRET, own: false };
  return null;
}

module.exports = { load, save, remove, publicView, run, current, geminiKey, googleApp, encrypt, decrypt };
