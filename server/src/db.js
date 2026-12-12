"use strict";
/**
 * גישה למסד הנתונים (Postgres דרך store.js) ולחשבונות המשתמשים.
 * הממשק זהה למה שהקוד השתמש בו קודם (db().doc / collection / batch...), כך ששאר המערכת לא השתנתה.
 */
const { createStore, Store, memoryBackend, FieldValue: FV, Timestamp } = require("./store");

let _store = null;

/** נקרא פעם אחת בהפעלת השרת */
async function init(url = process.env.DATABASE_URL) {
  _store = await createStore({ url: url || "" });
  if (_store.kind === "memory") console.warn("DATABASE_URL לא הוגדר: הנתונים נשמרים בזיכרון בלבד ויימחקו בהפעלה מחדש.");
  return _store;
}
/** לבדיקות: מאגר מוכן מראש */
function useStore(store) { _store = store; }

function db() {
  if (!_store) _store = new Store(memoryBackend());
  return _store;
}
const auth = () => require("./accounts").adminApi();
const FieldValue = () => FV;
const now = () => Timestamp.now();

/** המרת זמן למחרוזת ISO (לשליחה לדפדפן) */
function iso(v) {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

// ---------- הגדרות מערכת (עם זיכרון קצר) ----------
const { DEFAULT_SETTINGS } = require("./config");
let _settings = { at: 0, data: null };

async function getSettings(force = false) {
  if (!force && _settings.data && Date.now() - _settings.at < 30000) return _settings.data;
  const snap = await db().doc("settings/app").get();
  const data = { ...DEFAULT_SETTINGS, ...(snap.exists ? snap.data() : {}) };
  _settings = { at: Date.now(), data };
  return data;
}

async function saveSettings(patch) {
  await db().doc("settings/app").set(patch, { merge: true });
  _settings = { at: 0, data: null };
  return getSettings(true);
}

module.exports = { init, useStore, db, auth, FieldValue, now, iso, getSettings, saveSettings };
