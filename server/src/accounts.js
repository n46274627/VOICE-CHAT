"use strict";
/**
 * חשבונות כניסה (מייל + סיסמה) בשרת עצמו - במקום Firebase Authentication.
 * סיסמאות נשמרות כ-scrypt עם salt. כניסה מחזירה טוקן אקראי; בשרת נשמר רק ה-hash שלו.
 *   auth_accounts/{email}   -> uid, hash, salt, name, disabled, createdAt, lastSignIn
 *   auth_tokens/{sha256}    -> uid, createdAt, expiresAt
 */
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { db } = require("./db");

const scrypt = promisify(crypto.scrypt);
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const EMAIL_RE = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/;

class AccountError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const normEmail = (e) => String(e || "").trim().toLowerCase();

async function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const buf = await scrypt(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return { hash: buf.toString("hex"), salt };
}

function checkPassword(p) {
  if (typeof p !== "string" || p.length < 8) throw new AccountError("weak_password", "הסיסמה צריכה להיות באורך 8 תווים לפחות.");
  if (p.length > 200) throw new AccountError("weak_password", "הסיסמה ארוכה מדי.");
}

// ---------- הגבלת ניסיונות כניסה (בזיכרון) ----------
const _fails = new Map();   // key -> {n, until}
function throttle(key) {
  const f = _fails.get(key);
  if (f && f.until > Date.now()) throw new AccountError("too_many_requests", "יותר מדי ניסיונות. נסה שוב בעוד כמה דקות.", 429);
}
function failed(key) {
  const f = _fails.get(key) || { n: 0, until: 0 };
  f.n += 1;
  if (f.n >= 8) { f.until = Date.now() + 10 * 60 * 1000; f.n = 0; }
  _fails.set(key, f);
  if (_fails.size > 5000) _fails.clear();
}

async function issueToken(uid) {
  const token = crypto.randomBytes(32).toString("base64url");
  await db().doc(`auth_tokens/${sha(token)}`).set({ uid, createdAt: Date.now(), expiresAt: Date.now() + TOKEN_TTL_MS });
  return token;
}

async function signUp(email, password, name) {
  email = normEmail(email);
  name = String(name || "").trim().slice(0, 80);
  if (!EMAIL_RE.test(email)) throw new AccountError("invalid_email", "כתובת המייל לא תקינה.");
  if (!name) throw new AccountError("missing_name", "נא להקליד שם.");
  checkPassword(password);
  const ref = db().doc(`auth_accounts/${email}`);
  const uid = crypto.randomBytes(14).toString("hex");
  const { hash, salt } = await hashPassword(password);
  const created = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return false;
    tx.set(ref, { uid, hash, salt, name, disabled: false, createdAt: Date.now(), lastSignIn: Date.now() });
    return true;
  });
  if (!created) throw new AccountError("email_in_use", "כבר יש חשבון עם המייל הזה. אפשר להיכנס.");
  await db().doc(`auth_uids/${uid}`).set({ email });
  return { token: await issueToken(uid), uid };
}

async function signIn(email, password, ip = "") {
  email = normEmail(email);
  const key = `${ip}|${email}`;
  throttle(key);
  const snap = await db().doc(`auth_accounts/${email}`).get();
  const a = snap.exists ? snap.data() : null;
  const { hash } = await hashPassword(password || "", a ? a.salt : "0000");
  if (!a || !crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(a.hash, "hex"))) {
    failed(key);
    throw new AccountError("invalid_credential", "המייל או הסיסמה לא נכונים.", 401);
  }
  if (a.disabled) throw new AccountError("account_disabled", "החשבון הושבת. פנה למנהל המערכת.", 403);
  _fails.delete(key);
  await snap.ref.set({ lastSignIn: Date.now() }, { merge: true });
  return { token: await issueToken(a.uid), uid: a.uid };
}

async function signOut(token) {
  if (token) await db().doc(`auth_tokens/${sha(token)}`).delete();
}

async function accountOf(uid) {
  const u = await db().doc(`auth_uids/${uid}`).get();
  if (!u.exists) return null;
  const snap = await db().doc(`auth_accounts/${u.get("email")}`).get();
  return snap.exists ? { email: u.get("email"), ref: snap.ref, ...snap.data() } : null;
}

/** בודק טוקן ומחזיר את פרטי המשתמש (במבנה שהקוד הקיים מצפה לו) */
async function verify(token) {
  if (!token || token.length > 200) throw new AccountError("unauthenticated", "", 401);
  const ref = db().doc(`auth_tokens/${sha(token)}`);
  const snap = await ref.get();
  if (!snap.exists || snap.get("expiresAt") < Date.now()) throw new AccountError("unauthenticated", "", 401);
  const uid = snap.get("uid");
  const a = await accountOf(uid);
  if (!a || a.disabled) throw new AccountError("unauthenticated", "", 401);
  return { uid, email: a.email, name: a.name, email_verified: true, firebase: { sign_in_provider: "password" } };
}

async function changePassword(uid, current, next) {
  const a = await accountOf(uid);
  if (!a) throw new AccountError("not_found", "החשבון לא נמצא.", 404);
  const { hash } = await hashPassword(current || "", a.salt);
  if (hash !== a.hash) throw new AccountError("invalid_credential", "הסיסמה הנוכחית לא נכונה.", 401);
  await setPassword(uid, next);
}

async function setPassword(uid, password) {
  checkPassword(password);
  const a = await accountOf(uid);
  if (!a) throw new AccountError("not_found", "החשבון לא נמצא.", 404);
  const { hash, salt } = await hashPassword(password);
  await a.ref.set({ hash, salt }, { merge: true });
  await revokeAll(uid);
}

async function revokeAll(uid) {
  return db().deleteWhere("auth_tokens", [{ field: "uid", op: "==", value: uid }]);
}

async function removeAccount(uid) {
  const a = await accountOf(uid);
  await revokeAll(uid);
  if (a) await a.ref.delete();
  await db().doc(`auth_uids/${uid}`).delete();
}

/** ממשק בסגנון firebase-admin auth() - כך שהקוד של הניהול והמשתמשים לא השתנה */
function adminApi() {
  return {
    verifyIdToken: (token) => verify(token),
    async getUser(uid) {
      const a = await accountOf(uid);
      if (!a) throw new AccountError("not_found", "", 404);
      return { uid, disabled: !!a.disabled, emailVerified: true,
        metadata: { lastSignInTime: a.lastSignIn ? new Date(a.lastSignIn).toUTCString() : null, creationTime: new Date(a.createdAt).toUTCString() },
        providerData: [{ providerId: "password" }] };
    },
    revokeRefreshTokens: (uid) => revokeAll(uid),
    deleteUser: (uid) => removeAccount(uid),
  };
}

module.exports = { signUp, signIn, signOut, verify, changePassword, setPassword, revokeAll, removeAccount, adminApi, AccountError, TOKEN_TTL_MS };
