"use strict";
/** הקשר של הבקשה הנוכחית (מי המשתמש, כמה קריאות AI) - עובד גם בתוך קריאות אסינכרוניות. */
const { AsyncLocalStorage } = require("node:async_hooks");

const als = new AsyncLocalStorage();

function run(ctx, fn) { return als.run(ctx, fn); }
function current() { return als.getStore() || null; }

/** מוסיף למונים של הבקשה הנוכחית (aiCalls, aiTokens, sent, ttsChars...) */
function bump(key, n = 1) {
  const c = current();
  if (c) c.metrics[key] = (c.metrics[key] || 0) + n;
}

function newContext(user) {
  return { uid: user.uid, email: user.email || "", user, metrics: {}, started: Date.now() };
}

module.exports = { run, current, bump, newContext };
