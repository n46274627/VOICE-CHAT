"use strict";
/** מצב שיחה ושמירתו ב-Firestore (אוסף sessions), כך שהקשר השיחה נשמר בין בקשות ובין שרתים. */
const crypto = require("node:crypto");
const config = require("../config");

function stable(v) {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  return JSON.stringify(v);
}

class PendingAction {
  constructor(id, kind, target, subject, body, digest = "") {
    Object.assign(this, { id, kind, target, subject, body, digest });
  }

  static create(kind, target, subject, body) {
    const a = new PendingAction(crypto.randomBytes(5).toString("hex"), kind, target, subject, body);
    a.digest = a.compute();
    return a;
  }

  compute() {
    return crypto.createHash("sha256").update(stable([this.kind, this.target, this.subject, this.body])).digest("hex");
  }

  public() {
    return { id: this.id, kind: this.kind, to: this.target.name || this.target.to, address: this.target.to || "",
      subject: this.subject, body: this.body };
  }

  toJSON() {
    const { id, kind, target, subject, body, digest } = this;
    return { id, kind, target, subject, body, digest };
  }
}

class Session {
  constructor(id, uid, data = {}) {
    this.id = id;
    this.uid = uid;
    this.history = data.history || [];     // [[role, text], ...]
    this.results = data.results || [];
    this.index = data.index || 0;
    this.domain = data.domain || "gmail";
    const p = data.pending;
    this.pending = p ? new PendingAction(p.id, p.kind, p.target, p.subject, p.body, p.digest) : null;
    this.choice = data.choice || null;
    this.partial = data.partial || null;
    this.last_reply = data.last_reply || "";
    this.start = data.start || 0;
    this.touched = Date.now();
  }

  current() {
    if (!this.results.length) return null;
    return this.results[Math.min(this.index, this.results.length - 1)];
  }

  toData() {
    return {
      history: this.history, results: this.results, index: this.index, domain: this.domain,
      pending: this.pending ? this.pending.toJSON() : null, choice: this.choice, partial: this.partial,
      last_reply: this.last_reply, start: this.start,
    };
  }
}

const MAX_HISTORY = 40;
const MAX_RESULTS = 20;

/** שמירה ב-Firestore. כל שיחה שייכת למשתמש אחד בלבד. */
class FirestoreStore {
  constructor() { this.db = require("../db").db; }

  async get(uid, sessionId) {
    if (sessionId && /^[\w-]{6,64}$/.test(sessionId)) {
      const snap = await this.db().doc(`sessions/${sessionId}`).get();
      if (snap.exists) {
        const d = snap.data();
        const fresh = Date.now() - (d.touched || 0) < config.SESSION_TTL_MS;
        if (d.uid === uid && fresh) {
          try { return new Session(sessionId, uid, JSON.parse(d.data)); } catch { /* שיחה פגומה - מתחילים מחדש */ }
        }
        if (d.uid === uid) return new Session(sessionId, uid);
      } else if (sessionId.startsWith(uid.slice(0, 6) + "-") || sessionId.startsWith("yemot-")) {
        return new Session(sessionId, uid);
      }
    }
    return new Session(`${uid.slice(0, 6)}-${crypto.randomBytes(12).toString("hex")}`, uid);
  }

  async save(s) {
    s.history = s.history.slice(-MAX_HISTORY);
    s.results = s.results.slice(0, MAX_RESULTS);
    s.touched = Date.now();
    await this.db().doc(`sessions/${s.id}`).set({
      uid: s.uid, data: JSON.stringify(s.toData()), touched: s.touched,
      expireAt: new Date(s.touched + config.SESSION_TTL_MS * 7),
    });
  }

  async delete(uid, sessionId) {
    const ref = this.db().doc(`sessions/${sessionId}`);
    const snap = await ref.get();
    if (snap.exists && snap.get("uid") === uid) await ref.delete();
  }

  async deleteAllFor(uid) {
    const snap = await this.db().collection("sessions").where("uid", "==", uid).limit(500).get();
    const batch = this.db().batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    return snap.size;
  }

  async countFor(uid) {
    return (await this.db().collection("sessions").where("uid", "==", uid).count().get()).data().count;
  }
}

/** שמירה בזיכרון - לבדיקות בלבד */
class MemoryStore {
  constructor() { this.m = new Map(); }
  async get(uid, sid) {
    const d = sid && this.m.get(sid);
    if (d && d.uid === uid) return new Session(sid, uid, JSON.parse(d.data));
    return new Session(sid && !d ? sid : `${uid.slice(0, 6)}-${crypto.randomBytes(6).toString("hex")}`, uid);
  }
  async save(s) {
    s.history = s.history.slice(-MAX_HISTORY);
    s.results = s.results.slice(0, MAX_RESULTS);
    this.m.set(s.id, { uid: s.uid, data: JSON.stringify(s.toData()) });
  }
  async delete(uid, sid) { this.m.delete(sid); }
  async deleteAllFor() { const n = this.m.size; this.m.clear(); return n; }
  async countFor() { return this.m.size; }
}

module.exports = { PendingAction, Session, FirestoreStore, MemoryStore };
