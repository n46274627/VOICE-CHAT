"use strict";
/**
 * משתמשים, הרשאות ומכסות.
 * כל בקשה מהאתר נושאת טוקן כניסה (Authorization: Bearer ...) שהשרת הנפיק (accounts.js). השרת מאמת אותו,
 * ויוצר/טוען את רשומת המשתמש במסד הנתונים (users/{uid}) עם סטטוס (active/pending/blocked) ותפקיד (user/admin).
 */
const config = require("./config");
const { db, auth, FieldValue, getSettings } = require("./db");
const { ilDayKey } = require("./util");
const creds = require("./creds");

const LAST_ACTIVE_EVERY_MS = 5 * 60 * 1000;

async function inviteFor(email) {
  if (!email) return null;
  const snap = await db().doc(`invites/${email.toLowerCase()}`).get();
  return snap.exists ? snap.data() : null;
}

/** טוען או יוצר את רשומת המשתמש. משתמש חדש מקבל סטטוס לפי מצב ההרשמה שבהגדרות. */
async function ensureUser(decoded) {
  const ref = db().doc(`users/${decoded.uid}`);
  const snap = await ref.get();
  const email = String(decoded.email || "").toLowerCase();
  const isBootAdmin = email && config.ADMIN_EMAILS.includes(email) && decoded.email_verified !== false;
  if (snap.exists) {
    const u = snap.data();
    const patch = {};
    if (isBootAdmin && (u.role !== "admin" || u.status !== "active")) Object.assign(patch, { role: "admin", status: "active" });
    const last = u.lastActiveAt && u.lastActiveAt.toMillis ? u.lastActiveAt.toMillis() : 0;
    if (Date.now() - last > LAST_ACTIVE_EVERY_MS) patch.lastActiveAt = FieldValue().serverTimestamp();
    if (decoded.name && decoded.name !== u.displayName) patch.displayName = decoded.name;
    if (decoded.picture && decoded.picture !== u.photoURL) patch.photoURL = decoded.picture;
    if (Object.keys(patch).length) await ref.set(patch, { merge: true });
    return { uid: decoded.uid, ...u, ...patch, lastActiveAt: patch.lastActiveAt ? new Date() : u.lastActiveAt };
  }
  const settings = await getSettings();
  const invite = await inviteFor(email);
  let status = "pending";
  if (isBootAdmin || invite) status = "active";
  else if (settings.registration === "open") status = "active";
  else if (settings.registration === "closed") status = "blocked";
  const user = {
    email, displayName: decoded.name || email.split("@")[0] || "משתמש", photoURL: decoded.picture || "",
    provider: (decoded.firebase && decoded.firebase.sign_in_provider) || "",
    role: isBootAdmin || (invite && invite.role === "admin") ? "admin" : "user",
    status, statusReason: status === "blocked" ? "registration_closed" : "",
    googleConnected: false, googleEmail: "",
    quotaDaily: null, note: "",
    stats: { requests: 0, sent: 0, errors: 0, aiCalls: 0 },
    createdAt: FieldValue().serverTimestamp(), lastActiveAt: FieldValue().serverTimestamp(),
  };
  await ref.set(user);
  if (invite) await db().doc(`invites/${email}`).set({ usedAt: FieldValue().serverTimestamp(), uid: decoded.uid }, { merge: true });
  await db().collection("activity").add({
    uid: decoded.uid, email, action: "signup", ok: true, status: 200, ms: 0, at: FieldValue().serverTimestamp(),
    detail: status,
  });
  return { uid: decoded.uid, ...user, createdAt: new Date(), lastActiveAt: new Date() };
}

/** middleware: מאמת את הטוקן ומצרף req.user (גם למשתמש שממתין לאישור). */
async function authenticate(req, res, next) {
  const m = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "");
  if (!m) return res.status(401).json({ error: "unauthenticated" });
  let decoded;
  try {
    decoded = await auth().verifyIdToken(m[1], true);
  } catch {
    return res.status(401).json({ error: "unauthenticated" });
  }
  try {
    req.user = await ensureUser(decoded);
    req.settings = await getSettings();
    req.creds = await creds.load(decoded.uid);
    // מכאן והלאה, כל קריאה ל-AI / תמלול / הקראה משתמשת במפתחות של המשתמש הזה
    return creds.run(req.creds, () => next());
  } catch (e) {
    return next(e);
  }
}

/** middleware: רק משתמש פעיל (ובמצב תחזוקה - רק מנהל). */
function requireActive(req, res, next) {
  const u = req.user;
  if (u.status === "blocked") return res.status(403).json({ error: "account_blocked", detail: "החשבון חסום. פנה למנהל המערכת." });
  if (u.status !== "active") return res.status(403).json({ error: "account_pending", detail: "החשבון ממתין לאישור מנהל." });
  if (req.settings.maintenance && u.role !== "admin") {
    return res.status(503).json({ error: "maintenance", detail: "המערכת בתחזוקה. נסה שוב מאוחר יותר." });
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin" || req.user.status !== "active") return res.status(403).json({ error: "forbidden" });
  return next();
}

/** מכסה יומית: סופר בקשה ובודק שלא עברנו את הגבול. מחזיר true אם מותר. */
async function takeQuota(user, settings) {
  const limit = user.quotaDaily ?? settings.defaultQuota;
  const ref = db().doc(`users/${user.uid}/usage/${ilDayKey()}`);
  if (!limit || user.role === "admin") {
    await ref.set({ requests: FieldValue().increment(1) }, { merge: true });
    return true;
  }
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const used = snap.exists ? snap.get("requests") || 0 : 0;
    if (used >= limit) return false;
    tx.set(ref, { requests: used + 1 }, { merge: true });
    return true;
  });
}

function publicUser(u) {
  const iso = (v) => (v && v.toDate ? v.toDate().toISOString() : v instanceof Date ? v.toISOString() : v || null);
  return {
    uid: u.uid, email: u.email, displayName: u.displayName, photoURL: u.photoURL, role: u.role, status: u.status,
    googleConnected: !!u.googleConnected, googleEmail: u.googleEmail || "", createdAt: iso(u.createdAt),
    lastActiveAt: iso(u.lastActiveAt), quotaDaily: u.quotaDaily ?? null, stats: u.stats || {}, note: u.note || "",
    provider: u.provider || "", statusReason: u.statusReason || "",
  };
}

module.exports = { ensureUser, authenticate, requireActive, requireAdmin, takeQuota, publicUser };
