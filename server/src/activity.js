"use strict";
/**
 * יומן פעילות וסטטיסטיקה לממשק הניהול.
 * נשמר רק מה שצריך לניהול (סוג פעולה, הצלחה, זמן, מונים) - לא תוכן של מיילים או הודעות.
 */
const { db, FieldValue } = require("./db");
const ctx = require("./context");
const { ilDayKey } = require("./util");

/**
 * עוטף route: מריץ אותו בתוך הקשר של משתמש (לספירת קריאות AI וכו'), ובסיום כותב רשומת פעילות ומעדכן מונים.
 * opts.log=false - רק מונים, בלי רשומה ביומן (למשל הקראה בקול, שנקראת הרבה).
 */
function tracked(action, handler, opts = {}) {
  return async (req, res, next) => {
    const c = ctx.newContext(req.user);
    c.action = action;
    let failed = false;
    try {
      await ctx.run(c, () => handler(req, res, next));
    } catch (e) {
      failed = true;
      c.error = c.error || (e && (e.code || e.name)) || "error";
      next(e);
    } finally {
      record(req, res, c, failed, opts).catch((e) => console.warn("activity record failed:", e.message));
    }
  };
}

async function record(req, res, c, failed, opts) {
  const ms = Date.now() - c.started;
  const status = failed ? 500 : res.statusCode;
  const ok = !failed && status < 400 && !c.error;
  const m = c.metrics;
  const day = ilDayKey();
  const inc = (n) => FieldValue().increment(n);
  const batch = db().batch();
  const counters = { requests: inc(opts.count === false ? 0 : 1), errors: inc(ok ? 0 : 1) };
  for (const k of ["sent", "aiCalls", "aiTokens", "ttsChars", "sttCalls"]) if (m[k]) counters[k] = inc(m[k]);
  batch.set(db().doc(`stats_daily/${day}`), { ...counters, day }, { merge: true });
  batch.set(db().doc(`stats_daily/${day}/active/${c.uid}`), { at: FieldValue().serverTimestamp() });
  const userStats = { "stats.requests": inc(opts.count === false ? 0 : 1) };
  if (!ok) userStats["stats.errors"] = inc(1);
  if (m.sent) userStats["stats.sent"] = inc(m.sent);
  if (m.aiCalls) userStats["stats.aiCalls"] = inc(m.aiCalls);
  batch.update(db().doc(`users/${c.uid}`), userStats);
  if (opts.log !== false) {
    batch.set(db().collection("activity").doc(), {
      uid: c.uid, email: c.email, action: c.action, ok, status, ms,
      error: c.error || null, sent: m.sent || 0, aiCalls: m.aiCalls || 0, aiTokens: m.aiTokens || 0,
      at: FieldValue().serverTimestamp(),
    });
  }
  await batch.commit();
}

/** רשומת פעילות מנהל (שינוי משתמש, הגדרות) */
async function audit(adminUser, action, detail) {
  await db().collection("activity").add({
    uid: adminUser.uid, email: adminUser.email, action: `admin.${action}`, ok: true, status: 200, ms: 0,
    detail: String(detail || "").slice(0, 300), at: FieldValue().serverTimestamp(),
  });
}

module.exports = { tracked, audit };
