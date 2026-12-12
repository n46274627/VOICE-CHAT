"use strict";
/** אנשי קשר שהמשתמש הוסיף בעצמו (users/{uid}/contacts). כל שאר החיפוש נעשה ישירות מול Gmail ו-Google Chat. */
const { db, FieldValue } = require("../db");

const _cache = new Map();   // uid -> {at, data}

async function allContacts(uid) {
  const c = _cache.get(uid);
  if (c && Date.now() - c.at < 60000) return c.data;
  const snap = await db().collection(`users/${uid}/contacts`).orderBy("name").limit(500).get();
  const data = snap.docs.map((d) => ({ email: d.id, name: d.get("name") || "", manual: true }));
  _cache.set(uid, { at: Date.now(), data });
  return data;
}

async function addManual(uid, email, name) {
  email = String(email).trim().toLowerCase();
  name = String(name).trim();
  if (!/^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(email)) throw new Error("bad email");
  await db().doc(`users/${uid}/contacts/${email}`).set({ name, createdAt: FieldValue().serverTimestamp() });
  _cache.delete(uid);
  return { email, name };
}

async function remove(uid, email) {
  await db().doc(`users/${uid}/contacts/${String(email).toLowerCase()}`).delete();
  _cache.delete(uid);
}

async function count(uid) {
  const agg = await db().collection(`users/${uid}/contacts`).count().get();
  return agg.data().count;
}

module.exports = { allContacts, addManual, remove, count };
