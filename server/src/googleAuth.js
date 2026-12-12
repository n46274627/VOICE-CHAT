"use strict";
/**
 * חיבור כל משתמש לחשבון הגוגל שלו (Gmail + Google Chat) ב-OAuth.
 * כל משתמש מתחבר דרך אפליקציית Google משלו (Client ID / Secret שהדביק באשף ההגדרה - ראה creds.js).
 * הטוקנים נשמרים במסד הנתונים באוסף private/{uid}, שהדפדפן לא יכול לקרוא.
 */
const crypto = require("node:crypto");
const { google } = require("googleapis");
const config = require("./config");
const { AuthError } = require("./errors");
const { db, FieldValue } = require("./db");
const creds = require("./creds");

const STATE_TTL_MS = 15 * 60 * 1000;
const _clients = new Map();   // uid -> {client, scopes, at}
const CLIENT_TTL_MS = 5 * 60 * 1000;

async function oauth(uid) {
  const app = await creds.googleApp(uid);
  if (!app) throw new AuthError("עוד לא הוגדרו פרטי אפליקציית Google (Client ID ו-Client Secret). אפשר להוסיף אותם ב\"המפתחות שלי\".");
  return new google.auth.OAuth2(app.id, app.secret, config.REDIRECT_URI);
}

/** כתובת ההתחברות לגוגל עבור המשתמש. state קשור למשתמש ופג אחרי 15 דקות. */
async function startLogin(uid) {
  const client = await oauth(uid);
  const state = crypto.randomBytes(24).toString("hex");
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  await db().doc(`oauth_states/${state}`).set({ uid, verifier: codeVerifier, createdAt: Date.now() });
  return client.generateAuthUrl({
    access_type: "offline", prompt: "consent", include_granted_scopes: true,
    scope: config.ALL_SCOPES, state, code_challenge: codeChallenge, code_challenge_method: "S256",
  });
}

async function finishLogin(state, code) {
  if (!/^[a-f0-9]{48}$/.test(state || "")) throw new AuthError("בקשת התחברות לא תקינה");
  const ref = db().doc(`oauth_states/${state}`);
  const snap = await ref.get();
  if (!snap.exists) throw new AuthError("פג תוקף בקשת ההתחברות. התחל שוב מהאתר.");
  const { uid, verifier, createdAt } = snap.data();
  await ref.delete();
  if (Date.now() - createdAt > STATE_TTL_MS) throw new AuthError("פג תוקף בקשת ההתחברות. התחל שוב מהאתר.");
  const client = await oauth(uid);
  let tokens;
  try {
    ({ tokens } = await client.getToken({ code, codeVerifier: verifier }));
  } catch (e) {
    const why = String((e.response && e.response.data && (e.response.data.error_description || e.response.data.error)) || e.message || "");
    throw new AuthError(/invalid_client|unauthorized_client/i.test(why)
      ? "גוגל דחתה את פרטי האפליקציה (Client ID או Client Secret לא נכונים). בדוק אותם ב\"המפתחות שלי\"."
      : `גוגל לא אישרה את החיבור: ${why.slice(0, 120)}`);
  }
  client.setCredentials(tokens);
  let email = "";
  try {
    const info = await google.oauth2({ version: "v2", auth: client }).userinfo.get();
    email = (info.data.email || "").toLowerCase();
  } catch { /* לא קריטי */ }
  const prev = (await db().doc(`private/${uid}`).get()).data() || {};
  await db().doc(`private/${uid}`).set({
    refresh_token: tokens.refresh_token || prev.refresh_token || null,
    access_token: tokens.access_token || null,
    expiry_date: tokens.expiry_date || null,
    scope: tokens.scope || "",
    email,
    updatedAt: Date.now(),
  });
  await db().doc(`users/${uid}`).set({ googleConnected: true, googleEmail: email, googleConnectedAt: FieldValue().serverTimestamp() }, { merge: true });
  _clients.delete(uid);
  return { uid, email };
}

async function tokenPresent(uid) {
  const snap = await db().doc(`private/${uid}`).get();
  return snap.exists && !!snap.data().refresh_token;
}

/** לקוח OAuth מוכן לשימוש עבור משתמש. זורק AuthError אם צריך להתחבר מחדש. */
async function getClient(uid, requiredScopes = []) {
  const cached = _clients.get(uid);
  let entry = cached && Date.now() - cached.at < CLIENT_TTL_MS ? cached : null;
  if (!entry) {
    const snap = await db().doc(`private/${uid}`).get();
    const t = snap.exists ? snap.data() : null;
    if (!t || !t.refresh_token) throw new AuthError("החשבון עדיין לא מחובר לגוגל.");
    const client = await oauth(uid);
    client.setCredentials({ refresh_token: t.refresh_token, access_token: t.access_token, expiry_date: t.expiry_date });
    client.on("tokens", (nt) => {
      const patch = { access_token: nt.access_token || null, expiry_date: nt.expiry_date || null, updatedAt: Date.now() };
      if (nt.refresh_token) patch.refresh_token = nt.refresh_token;
      db().doc(`private/${uid}`).set(patch, { merge: true }).catch(() => {});
    });
    entry = { client, scopes: String(t.scope || "").split(/\s+/).filter(Boolean), at: Date.now() };
    _clients.set(uid, entry);
  }
  if (requiredScopes.length && entry.scopes.length) {
    const missing = requiredScopes.filter((s) => !entry.scopes.includes(s));
    if (missing.length) {
      throw new AuthError("חסרות הרשאות: " + missing.map((s) => s.split("/").pop()).sort().join(", ") + ". יש להתחבר מחדש לגוגל.");
    }
  }
  return entry.client;
}

/** ניתוק החשבון: ביטול הטוקן אצל גוגל ומחיקתו מהשרת. */
async function disconnect(uid) {
  const snap = await db().doc(`private/${uid}`).get();
  const t = snap.exists ? snap.data() : null;
  if (t && t.refresh_token) {
    try { await (await oauth(uid)).revokeToken(t.refresh_token); } catch { /* ייתכן שכבר בוטל */ }
  }
  await db().doc(`private/${uid}`).delete();
  await db().doc(`users/${uid}`).set({ googleConnected: false, googleEmail: "" }, { merge: true });
  _clients.delete(uid);
}

/** טוקן שבוטל או פג - מסמנים שהמשתמש צריך להתחבר מחדש */
function isInvalidGrant(err) {
  const msg = String((err && err.message) || "") + JSON.stringify((err && err.response && err.response.data) || "");
  return /invalid_grant|Token has been expired or revoked/i.test(msg);
}

function forget(uid) { _clients.delete(uid); }

module.exports = { startLogin, finishLogin, tokenPresent, getClient, disconnect, isInvalidGrant, forget };
