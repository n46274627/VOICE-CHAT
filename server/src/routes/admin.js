"use strict";
/** ממשק ניהול: סקירה, משתמשים, יומן פעילות, הזמנות, הגדרות ומצב מערכת. רק למנהלים. */
const express = require("express");
const config = require("../config");
const ai = require("../ai");
const tts = require("../speech/tts");
const googleAuth = require("../googleAuth");
const contacts = require("../services/contacts");
const { FirestoreStore } = require("../conversation/state");
const { db, auth, iso, getSettings, saveSettings, FieldValue } = require("../db");
const { authenticate, requireAdmin, publicUser } = require("../users");
const { audit } = require("../activity");
const creds = require("../creds");
const accounts = require("../accounts");
const { ilDayKey, ilDayKeyOffset } = require("../util");

const router = express.Router();
router.use(authenticate, requireAdmin);
const sessions = new FirestoreStore();

const STATUSES = ["active", "pending", "blocked"];
const ROLES = ["user", "admin"];

function userRow(doc) { return publicUser({ uid: doc.id, ...doc.data() }); }

function activityRow(d) {
  const a = d.data();
  return { id: d.id, uid: a.uid, email: a.email, action: a.action, ok: a.ok, status: a.status, ms: a.ms,
    error: a.error || null, detail: a.detail || "", sent: a.sent || 0, aiCalls: a.aiCalls || 0, at: iso(a.at) };
}

async function dailySeries(days) {
  const keys = Array.from({ length: days }, (_, i) => ilDayKeyOffset(days - 1 - i));
  const docs = await db().getAll(...keys.map((k) => db().doc(`stats_daily/${k}`)));
  const active = await Promise.all(keys.map((k) => db().collection(`stats_daily/${k}/active`).count().get()));
  return keys.map((k, i) => {
    const d = docs[i].exists ? docs[i].data() : {};
    return { day: k, requests: d.requests || 0, errors: d.errors || 0, sent: d.sent || 0, aiCalls: d.aiCalls || 0,
      aiTokens: d.aiTokens || 0, ttsChars: d.ttsChars || 0, sttCalls: d.sttCalls || 0, activeUsers: active[i].data().count };
  });
}

/** מונה משתמשים לפי תנאי - בלי לטעון את כולם */
const countWhere = async (field, value) => (await db().collection("users").where(field, "==", value).count().get()).data().count;

// ---------- סקירה ----------
router.get("/overview", async (req, res) => {
  const days = Math.max(7, Math.min(parseInt(req.query.days, 10) || 14, 60));
  const [total, active, pending, blocked, admins, google, series, recentErrors, newest] = await Promise.all([
    db().collection("users").count().get().then((s) => s.data().count),
    countWhere("status", "active"), countWhere("status", "pending"), countWhere("status", "blocked"),
    countWhere("role", "admin"), countWhere("googleConnected", true),
    dailySeries(days),
    db().collection("activity").where("ok", "==", false).orderBy("at", "desc").limit(6).get(),
    db().collection("users").orderBy("createdAt", "desc").limit(6).get(),
  ]);
  const week = series.slice(-7);
  const sum = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0);
  const since7 = new Date(Date.now() - 7 * 86400000);
  const active7 = (await db().collection("users").where("lastActiveAt", ">=", since7).count().get()).data().count;
  const top = await db().collection("users").orderBy("stats.requests", "desc").limit(5).get();
  res.json({
    users: { total, active, pending, blocked, admins, google, active7 },
    today: series[series.length - 1],
    week: { requests: sum(week, "requests"), errors: sum(week, "errors"), sent: sum(week, "sent"), aiCalls: sum(week, "aiCalls") },
    series,
    recentErrors: recentErrors.docs.map(activityRow),
    newestUsers: newest.docs.map(userRow),
    topUsers: top.docs.map(userRow),
  });
});

// ---------- משתמשים ----------
router.get("/users", async (req, res) => {
  const snap = await db().collection("users").orderBy("createdAt", "desc").limit(1000).get();
  res.json({ users: snap.docs.map(userRow) });
});

router.get("/users/:uid", async (req, res) => {
  const uid = req.params.uid;
  const snap = await db().doc(`users/${uid}`).get();
  if (!snap.exists) return res.status(404).json({ error: "not_found" });
  const keys = Array.from({ length: 14 }, (_, i) => ilDayKeyOffset(13 - i));
  const usageDocs = await db().getAll(...keys.map((k) => db().doc(`users/${uid}/usage/${k}`)));
  const [act, nSessions, nContacts, priv] = await Promise.all([
    db().collection("activity").where("uid", "==", uid).orderBy("at", "desc").limit(60).get(),
    sessions.countFor(uid), contacts.count(uid), db().doc(`private/${uid}`).get(),
  ]);
  let authInfo = {};
  try {
    const a = await auth().getUser(uid);
    authInfo = { disabled: a.disabled, emailVerified: a.emailVerified, lastSignIn: a.metadata.lastSignInTime,
      created: a.metadata.creationTime, providers: a.providerData.map((p) => p.providerId) };
  } catch { authInfo = { missing: true }; }
  const byAction = {};
  for (const d of act.docs) {
    const a = d.get("action");
    byAction[a] = (byAction[a] || 0) + 1;
  }
  res.json({
    user: userRow(snap), auth: authInfo,
    usage: keys.map((k, i) => ({ day: k, requests: usageDocs[i].exists ? usageDocs[i].get("requests") || 0 : 0 })),
    activity: act.docs.map(activityRow), byAction,
    sessions: nSessions, contacts: nContacts,
    setup: (({ gemini, google, googleClientId }) => ({ gemini, google, googleClientId }))(creds.publicView(await creds.load(uid))),
    google: { connected: priv.exists && !!priv.get("refresh_token"), email: priv.exists ? priv.get("email") || "" : "",
      scopes: priv.exists ? String(priv.get("scope") || "").split(/\s+/).filter(Boolean).map((s) => s.split("/").pop()) : [],
      updatedAt: priv.exists && priv.get("updatedAt") ? new Date(priv.get("updatedAt")).toISOString() : null },
  });
});

/** האם הפעולה משאירה את המערכת בלי אף מנהל פעיל */
async function wouldRemoveLastAdmin(uid, patch) {
  const cur = (await db().doc(`users/${uid}`).get()).data() || {};
  if (cur.role !== "admin" || cur.status !== "active") return false;
  const losing = (patch.role && patch.role !== "admin") || (patch.status && patch.status !== "active");
  if (!losing) return false;
  const admins = await db().collection("users").where("role", "==", "admin").where("status", "==", "active").count().get();
  return admins.data().count <= 1;
}

router.patch("/users/:uid", async (req, res) => {
  const uid = req.params.uid;
  const b = req.body || {};
  const patch = {};
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return res.status(400).json({ detail: "סטטוס לא תקין" });
    patch.status = b.status;
    patch.statusReason = b.status === "blocked" ? "admin" : "";
  }
  if (b.role !== undefined) {
    if (!ROLES.includes(b.role)) return res.status(400).json({ detail: "תפקיד לא תקין" });
    patch.role = b.role;
  }
  if (b.quotaDaily !== undefined) {
    const q = b.quotaDaily === null || b.quotaDaily === "" ? null : parseInt(b.quotaDaily, 10);
    if (q !== null && (Number.isNaN(q) || q < 0 || q > 100000)) return res.status(400).json({ detail: "מכסה לא תקינה" });
    patch.quotaDaily = q;
  }
  if (b.note !== undefined) patch.note = String(b.note).slice(0, 500);
  if (!Object.keys(patch).length) return res.status(400).json({ detail: "אין מה לעדכן" });
  if (uid === req.user.uid && (patch.role === "user" || (patch.status && patch.status !== "active"))) {
    return res.status(400).json({ detail: "אי אפשר להוריד הרשאות או לחסום את עצמך" });
  }
  if (await wouldRemoveLastAdmin(uid, patch)) return res.status(400).json({ detail: "חייב להישאר לפחות מנהל פעיל אחד" });
  await db().doc(`users/${uid}`).set({ ...patch, updatedAt: FieldValue().serverTimestamp() }, { merge: true });
  if (patch.status === "blocked") { try { await auth().revokeRefreshTokens(uid); } catch { /* ייתכן שהמשתמש נמחק */ } }
  await audit(req.user, "user.update", `${uid} ${JSON.stringify(patch)}`);
  res.json({ user: userRow(await db().doc(`users/${uid}`).get()) });
});

router.post("/users/:uid/disconnect-google", async (req, res) => {
  await googleAuth.disconnect(req.params.uid);
  await audit(req.user, "user.disconnect_google", req.params.uid);
  res.json({ ok: true });
});

/** סיסמה חדשה למשתמש (למשל כששכח). מנתק אותו מכל המכשירים. */
router.post("/users/:uid/password", async (req, res) => {
  try {
    await accounts.setPassword(req.params.uid, String((req.body || {}).password || ""));
  } catch (e) {
    if (e instanceof accounts.AccountError) return res.status(e.status).json({ detail: e.message });
    throw e;
  }
  await audit(req.user, "user.password", req.params.uid);
  res.json({ ok: true });
});

router.post("/users/:uid/reset-sessions", async (req, res) => {
  const n = await sessions.deleteAllFor(req.params.uid);
  await audit(req.user, "user.reset_sessions", `${req.params.uid} (${n})`);
  res.json({ ok: true, deleted: n });
});

async function deleteCollection(path) {
  for (;;) {
    const snap = await db().collection(path).limit(400).get();
    if (snap.empty) return;
    const batch = db().batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

/** מחיקת משתמש: נתונים בשרת, טוקן גוגל, שיחות, אנשי קשר וחשבון ההתחברות. יומן הפעילות נשאר לתיעוד. */
router.delete("/users/:uid", async (req, res) => {
  const uid = req.params.uid;
  if (uid === req.user.uid) return res.status(400).json({ detail: "אי אפשר למחוק את עצמך" });
  if (await wouldRemoveLastAdmin(uid, { status: "blocked" })) return res.status(400).json({ detail: "חייב להישאר לפחות מנהל פעיל אחד" });
  try { await googleAuth.disconnect(uid); } catch { /* אין חיבור */ }
  await sessions.deleteAllFor(uid);
  await deleteCollection(`users/${uid}/contacts`);
  await deleteCollection(`users/${uid}/usage`);
  await creds.remove(uid);
  await db().doc(`users/${uid}`).delete();
  try { await auth().deleteUser(uid); } catch { /* כבר לא קיים */ }
  await audit(req.user, "user.delete", uid);
  res.json({ ok: true });
});

// ---------- יומן פעילות ----------
router.get("/activity", async (req, res) => {
  const limit = Math.max(10, Math.min(parseInt(req.query.limit, 10) || 100, 500));
  let q = db().collection("activity");
  if (req.query.uid) q = q.where("uid", "==", String(req.query.uid));
  if (req.query.action) q = q.where("action", "==", String(req.query.action));
  if (req.query.errors === "1") q = q.where("ok", "==", false);
  q = q.orderBy("at", "desc");
  if (req.query.before) {
    const d = new Date(String(req.query.before));
    if (!Number.isNaN(d.getTime())) q = q.where("at", "<", d);
  }
  const snap = await q.limit(limit).get();
  const rows = snap.docs.map(activityRow);
  res.json({ activity: rows, next: rows.length === limit ? rows[rows.length - 1].at : null });
});

// ---------- הזמנות (רשימת מיילים שמאושרים מראש) ----------
router.get("/invites", async (req, res) => {
  const snap = await db().collection("invites").orderBy("createdAt", "desc").limit(500).get();
  res.json({ invites: snap.docs.map((d) => ({ email: d.id, role: d.get("role") || "user", createdAt: iso(d.get("createdAt")),
    by: d.get("by") || "", usedAt: iso(d.get("usedAt")) })) });
});

router.post("/invites", async (req, res) => {
  const emails = String((req.body || {}).emails || "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase())
    .filter((e) => /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(e)).slice(0, 200);
  const role = (req.body || {}).role === "admin" ? "admin" : "user";
  if (!emails.length) return res.status(400).json({ detail: "לא נמצאו כתובות מייל תקינות" });
  const batch = db().batch();
  for (const e of emails) batch.set(db().doc(`invites/${e}`), { role, by: req.user.email, createdAt: FieldValue().serverTimestamp() }, { merge: true });
  await batch.commit();
  // משתמשים שכבר נרשמו וממתינים - מאושרים מיד
  for (const e of emails) {
    const u = await db().collection("users").where("email", "==", e).limit(1).get();
    if (!u.empty && u.docs[0].get("status") === "pending") await u.docs[0].ref.set({ status: "active", role }, { merge: true });
  }
  await audit(req.user, "invites.add", emails.join(", "));
  res.json({ ok: true, added: emails.length });
});

router.delete("/invites/:email", async (req, res) => {
  await db().doc(`invites/${String(req.params.email).toLowerCase()}`).delete();
  await audit(req.user, "invites.remove", req.params.email);
  res.json({ ok: true });
});

// ---------- הגדרות ----------
async function settingsView() {
  const s = await getSettings(true);
  const uids = Object.values(s.yemotPhones || {});
  const users = uids.length ? await db().getAll(...uids.map((u) => db().doc(`users/${u}`))) : [];
  const emailOf = new Map(users.filter((d) => d.exists).map((d) => [d.id, d.get("email")]));
  return { ...s, yemotPhones: Object.entries(s.yemotPhones || {}).map(([phone, uid]) => ({ phone, uid, email: emailOf.get(uid) || "" })),
    aiModelDefault: config.AI_MODEL_DEFAULT, voices: tts.VOICES };
}

router.get("/settings", async (req, res) => res.json(await settingsView()));

router.put("/settings", async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.registration !== undefined) {
    if (!["open", "approval", "closed"].includes(b.registration)) return res.status(400).json({ detail: "מצב הרשמה לא תקין" });
    patch.registration = b.registration;
  }
  if (b.defaultQuota !== undefined) {
    const q = parseInt(b.defaultQuota, 10);
    if (Number.isNaN(q) || q < 0 || q > 100000) return res.status(400).json({ detail: "מכסה לא תקינה" });
    patch.defaultQuota = q;
  }
  if (b.aiModel !== undefined) patch.aiModel = String(b.aiModel).trim().slice(0, 80);
  if (b.ttsVoice !== undefined) {
    if (!tts.VOICES[b.ttsVoice]) return res.status(400).json({ detail: "קול לא מוכר" });
    patch.ttsVoice = b.ttsVoice;
  }
  if (b.banner !== undefined) patch.banner = String(b.banner).slice(0, 300);
  if (b.maintenance !== undefined) patch.maintenance = !!b.maintenance;
  if (b.yemotPhones !== undefined) {
    if (!Array.isArray(b.yemotPhones)) return res.status(400).json({ detail: "רשימת טלפונים לא תקינה" });
    const map = {};
    for (const row of b.yemotPhones.slice(0, 100)) {
      const phone = String(row.phone || "").replace(/[^\d+]/g, "");
      const email = String(row.email || "").trim().toLowerCase();
      if (!phone || !email) continue;
      const u = await db().collection("users").where("email", "==", email).limit(1).get();
      if (u.empty) return res.status(400).json({ detail: `לא נמצא משתמש עם המייל ${email}` });
      map[phone] = u.docs[0].id;
    }
    patch.yemotPhones = map;
  }
  // yemotPhones מוחלף במלואו (לא ממוזג)
  if (patch.yemotPhones) await db().doc("settings/app").set({ yemotPhones: FieldValue().delete() }, { merge: true });
  await saveSettings(patch);
  if (patch.aiModel !== undefined) ai.setModel(patch.aiModel);
  await audit(req.user, "settings.update", Object.keys(patch).join(", "));
  res.json(await settingsView());
});

// ---------- מצב מערכת ----------
async function setupCounts() {
  const all = await db().collection("user_creds").get();
  let gemini = 0, google = 0;
  for (const d of all.docs) { if (d.get("geminiKey")) gemini++; if (d.get("googleClientId") && d.get("googleClientSecret")) google++; }
  return { gemini, google };
}

router.get("/system", async (req, res) => {
  const s = await getSettings();
  ai.setModel(s.aiModel);
  const aiStatus = await ai.ping(req.query.refresh === "1");
  let ttsOk = false, ttsDetail = "";
  if (req.query.tts === "1") {
    try { await tts.synthesize("בדיקה", s.ttsVoice, "normal"); ttsOk = true; } catch (e) { ttsDetail = e.message; }
  }
  res.json({
    ai: aiStatus,
    tts: { checked: req.query.tts === "1", ok: ttsOk, detail: ttsDetail || tts.lastError() },
    database: { kind: db().kind },
    secrets: {
      ENCRYPTION_KEY: !!config.ENCRYPTION_KEY, TTS_API_KEY: !!config.TTS_API_KEY,
      GEMINI_API_KEY: !!config.GEMINI_API_KEY, GOOGLE_CLIENT_ID: !!config.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: !!config.GOOGLE_CLIENT_SECRET, YEMOT_KEY: !!config.YEMOT_KEY,
    },
    setupCounts: await setupCounts(),
    publicUrl: config.PUBLIC_URL, redirectUri: config.REDIRECT_URI, adminEmails: config.ADMIN_EMAILS,
    runtime: { node: process.version, region: process.env.RENDER_REGION || process.env.RAILWAY_REGION || "",
      project: process.env.RENDER_SERVICE_NAME || process.env.RAILWAY_SERVICE_NAME || "", memoryMB: Math.round(process.memoryUsage().rss / 1048576),
      uptimeMin: Math.round(process.uptime() / 60) },
    today: ilDayKey(),
  });
});

router.get("/models", async (req, res) => {
  try { res.json({ models: await ai.listModels(), current: ai.model() }); } catch { res.json({ models: [], current: ai.model() }); }
});

module.exports = { router };


const gmail = require("../services/gmail");
const chat = require("../services/chat");
// ---------- צפייה בצ'אטים של משתמש (קריאה בלבד) ----------
/** בודק שהמשתמש קיים ומחובר לגוגל; מחזיר שגיאה ידידותית אחרת. */
async function requireGoogleUser(req, res) {
  const uid = req.params.uid;
  const snap = await db().doc(`users/${uid}`).get();
  if (!snap.exists) { res.status(404).json({ error: "not_found" }); return null; }
  const priv = await db().doc(`private/${uid}`).get();
  if (!priv.exists || !priv.get("refresh_token")) {
    res.status(409).json({ detail: "המשתמש עדיין לא חיבר חשבון Google." }); return null;
  }
  return uid;
}
function googleError(res, e) {
  const msg = e && e.permission ? "למשתמש חסרות הרשאות קריאה ב-Google Chat."
    : e && /invalid_grant|חסרות הרשאות|לא מחובר/.test(String(e.message || "")) ? e.message
    : "לא ניתן לקרוא כרגע מ-Google. ייתכן שהחיבור של המשתמש פג וצריך לחבר מחדש.";
  res.status(502).json({ detail: msg });
}
router.get("/users/:uid/conversations", async (req, res) => {
  const uid = await requireGoogleUser(req, res);
  if (!uid) return;
  try {
    const [gm, ch] = await Promise.allSettled([
      gmail.adminListThreads(uid, { max: 25 }),
      chat.adminConversations(uid, 80),
      ]);
    await audit(req.user, "user.chats.view", uid);
    res.json({
      gmail: gm.status === "fulfilled" ? gm.value : { items: [], nextPageToken: "", error: true },
      chat: ch.status === "fulfilled" ? { items: ch.value } : { items: [], error: true },
    });
  } catch (e) { googleError(res, e); }
});
router.get("/users/:uid/conversations/more", async (req, res) => {
  const uid = await requireGoogleUser(req, res);
  if (!uid) return;
  try {
    const gm = await gmail.adminListThreads(uid, { pageToken: String(req.query.pageToken || ""), max: 25 });
    res.json({ gmail: gm });
  } catch (e) { googleError(res, e); }
});
router.get("/users/:uid/gmail-thread", async (req, res) => {
  const uid = await requireGoogleUser(req, res);
  if (!uid) return;
  const id = String(req.query.id || "");
  if (!id) return res.status(400).json({ detail: "חסר מזהה שיחה" });
  try { res.json(await gmail.adminGetThread(uid, id)); }
  catch (e) { googleError(res, e); }
});
router.get("/users/:uid/chat-messages", async (req, res) => {
  const uid = await requireGoogleUser(req, res);
  if (!uid) return;
  const space = String(req.query.space || "");
  if (!/^spaces\/[\w-]+$/.test(space)) return res.status(400).json({ detail: "מזהה מרחב לא תקין" });
  try {
    res.json(await chat.adminSpaceMessages(uid, space, { pageToken: String(req.query.pageToken || ""), limit: 30 }));
  } catch (e) { googleError(res, e); }
});
