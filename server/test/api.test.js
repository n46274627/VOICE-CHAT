"use strict";
/** בדיקת קצה לקצה של ה-API (בלי רשת חיצונית): הרשמה, כניסה, אישור מנהל, מפתחות אישיים, ניהול. */
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "boss@example.com";
process.env.ENCRYPTION_KEY = "test-key";
process.env.GEMINI_API_KEY = "";
const dbm = require("../src/db");

let base, server;
test.before(async () => {
  await dbm.init("");
  const app = require("../src/app").createApp();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

async function call(path, { token, method, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(base + path, { method: method || (body ? "POST" : "GET"), headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

test("signup, approval, personal keys, admin", async () => {
  // מנהל (לפי ADMIN_EMAILS) נכנס מיד
  let r = await call("/auth/signup", { body: { email: "Boss@example.com", password: "password123", name: "המנהל" } });
  assert.equal(r.status, 200);
  const admin = r.data.token;
  r = await call("/me", { token: admin });
  assert.equal(r.data.user.role, "admin");
  assert.equal(r.data.user.status, "active");
  assert.equal(r.data.setup.gemini, false);

  // משתמש רגיל ממתין לאישור (ברירת המחדל)
  r = await call("/auth/signup", { body: { email: "dana@example.com", password: "short", name: "דנה" } });
  assert.equal(r.data.error, "weak_password");
  r = await call("/auth/signup", { body: { email: "dana@example.com", password: "dana-pass-1", name: "דנה" } });
  const dana = r.data.token;
  r = await call("/auth/signup", { body: { email: "dana@example.com", password: "dana-pass-1", name: "דנה" } });
  assert.equal(r.data.error, "email_in_use");
  r = await call("/me", { token: dana });
  assert.equal(r.data.user.status, "pending");
  r = await call("/status", { token: dana });
  assert.equal(r.status, 403);

  // סיסמה שגויה / טוקן לא תקין
  r = await call("/auth/login", { body: { email: "dana@example.com", password: "nope-nope" } });
  assert.equal(r.status, 401);
  r = await call("/me", { token: "garbage" });
  assert.equal(r.status, 401);

  // המנהל מאשר
  r = await call("/admin/users", { token: admin });
  const danaRow = r.data.users.find((u) => u.email === "dana@example.com");
  r = await call(`/admin/users/${danaRow.uid}`, { token: admin, method: "PATCH", body: { status: "active" } });
  assert.equal(r.data.user.status, "active");
  r = await call("/admin/users", { token: dana });
  assert.equal(r.status, 403);

  // מפתחות אישיים: נשמרים מוצפנים, והדפדפן מקבל רק "מוגדר" ו-4 תווים אחרונים
  r = await call("/setup", { token: dana, method: "PUT", body: { googleClientId: "bad" } });
  assert.equal(r.status, 400);
  r = await call("/setup", { token: dana, method: "PUT", body: { googleClientId: "123-abc.apps.googleusercontent.com", googleClientSecret: "GOCSPX-secretvalue1234" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.google, true);
  assert.equal(r.data.googleSecretHint, "••••1234");
  assert.ok(!JSON.stringify(r.data).includes("secretvalue"));
  const raw = (await dbm.db().doc(`user_creds/${danaRow.uid}`).get()).data();
  assert.ok(!JSON.stringify(raw).includes("secretvalue"));
  r = await call("/me", { token: dana });
  assert.equal(r.data.googleConfigured, true);
  r = await call("/auth/google/url", { token: dana });
  assert.match(r.data.url, /client_id=123-abc\.apps\.googleusercontent\.com/);
  r = await call("/status", { token: dana });
  assert.equal(r.data.ai.ok, false);
  assert.equal(r.data.ai.missingKey, true);

  // יומן פעילות וניהול
  r = await call("/admin/activity", { token: admin });
  assert.ok(r.data.activity.some((a) => a.action === "setup.save"));
  r = await call(`/admin/users/${danaRow.uid}`, { token: admin });
  assert.equal(r.data.setup.google, true);
  assert.equal(r.data.setup.gemini, false);
  r = await call("/admin/overview", { token: admin });
  assert.equal(r.data.users.total, 2);
  r = await call("/admin/system", { token: admin });
  assert.equal(r.data.setupCounts.google, 1);
  assert.equal(r.data.database.kind, "memory");

  // החלפת סיסמה מנתקת טוקנים ישנים; מנהל יכול לקבוע סיסמה חדשה
  r = await call("/auth/password", { token: dana, body: { current: "dana-pass-1", password: "dana-pass-2" } });
  assert.equal(r.status, 200);
  const dana2 = r.data.token;
  assert.equal((await call("/me", { token: dana })).status, 401);
  assert.equal((await call("/me", { token: dana2 })).status, 200);
  r = await call(`/admin/users/${danaRow.uid}/password`, { token: admin, body: { password: "reset-pass-9" } });
  assert.equal(r.status, 200);
  assert.equal((await call("/me", { token: dana2 })).status, 401);
  r = await call("/auth/login", { body: { email: "dana@example.com", password: "reset-pass-9" } });
  assert.equal(r.status, 200);

  // יציאה ומחיקה
  await call("/auth/logout", { token: r.data.token, body: {} });
  assert.equal((await call("/me", { token: r.data.token })).status, 401);
  r = await call(`/admin/users/${danaRow.uid}`, { token: admin, method: "DELETE" });
  assert.equal(r.status, 200);
  r = await call("/auth/login", { body: { email: "dana@example.com", password: "reset-pass-9" } });
  assert.equal(r.status, 401);
  assert.equal((await dbm.db().doc(`user_creds/${danaRow.uid}`).get()).exists, false);
});
