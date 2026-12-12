"use strict";
/** כניסה, הרשמה, יציאה והחלפת סיסמה (במקום Firebase Authentication). */
const express = require("express");
const accounts = require("../accounts");
const { authenticate } = require("../users");

const router = express.Router();
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const bearer = (req) => (/^Bearer\s+(.+)$/i.exec(req.get("authorization") || "") || [])[1] || "";

const handle = (fn) => async (req, res, next) => {
  try { res.json(await fn(req)); } catch (e) {
    if (e instanceof accounts.AccountError) return res.status(e.status).json({ error: e.code, detail: e.message });
    return next(e);
  }
};

router.post("/signup", handle(async (req) => {
  const b = req.body || {};
  const r = await accounts.signUp(str(b.email, 200), str(b.password, 300), str(b.name, 80));
  return { token: r.token };
}));

router.post("/login", handle(async (req) => {
  const b = req.body || {};
  const r = await accounts.signIn(str(b.email, 200), str(b.password, 300), req.ip || "");
  return { token: r.token };
}));

router.post("/logout", handle(async (req) => {
  await accounts.signOut(bearer(req));
  return { ok: true };
}));

router.post("/password", authenticate, handle(async (req) => {
  const b = req.body || {};
  await accounts.changePassword(req.user.uid, str(b.current, 300), str(b.password, 300));
  // החלפת סיסמה מנתקת את כל המכשירים - מנפיקים טוקן חדש למכשיר הנוכחי
  const r = await accounts.signIn(req.user.email, str(b.password, 300), req.ip || "");
  return { ok: true, token: r.token };
}));

module.exports = { router };
