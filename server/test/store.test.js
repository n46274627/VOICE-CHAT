"use strict";
/** בדיקות למאגר המסמכים: אותן בדיקות רצות על Postgres אמיתי (PGlite, בתוך התהליך) ועל הזיכרון. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createStore, FieldValue } = require("../src/store");

async function pglite() {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  return {
    query: (sql, params) => pg.query(sql, params),
    tx: (fn) => pg.transaction((t) => fn((sql, params) => t.query(sql, params))),
  };
}

for (const kind of ["postgres", "memory"]) {
  test(`store (${kind}): documents, merge, increment, timestamps`, async () => {
    const db = kind === "postgres" ? await createStore({ exec: await pglite() }) : await createStore();
    assert.equal(db.kind, kind);
    const ref = db.doc("users/u1");
    assert.equal((await ref.get()).exists, false);
    await ref.set({ email: "a@x.com", stats: { requests: 1 }, createdAt: FieldValue.serverTimestamp(), when: new Date(5000) });
    let s = await ref.get();
    assert.equal(s.exists, true);
    assert.equal(s.get("stats.requests"), 1);
    assert.equal(typeof s.get("createdAt").toMillis(), "number");
    assert.equal(s.get("when").toDate().getTime(), 5000);
    await ref.update({ "stats.requests": FieldValue.increment(2), "stats.sent": FieldValue.increment(1) });
    await ref.set({ role: "admin", email: FieldValue.delete() }, { merge: true });
    s = await ref.get();
    assert.deepEqual(s.get("stats"), { requests: 3, sent: 1 });
    assert.equal(s.get("role"), "admin");
    assert.equal(s.get("email"), undefined);
    await ref.set({ only: true });
    assert.deepEqual((await ref.get()).data(), { only: true });
    await ref.delete();
    assert.equal((await ref.get()).exists, false);
  });

  test(`store (${kind}): queries, order, limit, count, batch, transaction`, async () => {
    const db = kind === "postgres" ? await createStore({ exec: await pglite() }) : await createStore();
    const b = db.batch();
    for (let i = 0; i < 10; i++) {
      b.set(db.collection("activity").doc(`a${i}`), { uid: i % 2 ? "odd" : "even", ok: i !== 3, n: i, at: new Date(1000 * i) });
    }
    await b.commit();
    await db.collection("users/u1/contacts").add({ name: "בתיה" });
    await db.doc("users/u1/contacts/x@y.com").set({ name: "אבי" });

    const odd = await db.collection("activity").where("uid", "==", "odd").orderBy("at", "desc").limit(3).get();
    assert.deepEqual(odd.docs.map((d) => d.id), ["a9", "a7", "a5"]);
    const errs = await db.collection("activity").where("ok", "==", false).get();
    assert.deepEqual(errs.docs.map((d) => d.id), ["a3"]);
    const before = await db.collection("activity").where("at", "<", new Date(3000)).orderBy("at").get();
    assert.deepEqual(before.docs.map((d) => d.id), ["a0", "a1", "a2"]);
    const big = await db.collection("activity").where("n", ">=", 8).get();
    assert.equal(big.size, 2);
    assert.equal((await db.collection("activity").count().get()).data().count, 10);
    assert.equal((await db.collection("activity").where("uid", "==", "even").count().get()).data().count, 5);
    const names = await db.collection("users/u1/contacts").orderBy("name").get();
    assert.deepEqual(names.docs.map((d) => d.get("name")), ["אבי", "בתיה"]);
    assert.equal((await db.collection("users").get()).size, 0);   // תתי-אוספים לא מופיעים באוסף האב

    const ref = db.doc("users/u1/usage/2026-12-12");
    const take = () => db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const used = snap.exists ? snap.get("requests") || 0 : 0;
      if (used >= 3) return false;
      tx.set(ref, { requests: used + 1 }, { merge: true });
      return true;
    });
    const results = await Promise.all([take(), take(), take(), take(), take()]);
    assert.equal(results.filter(Boolean).length, 3);
    assert.equal((await ref.get()).get("requests"), 3);

    const all = await db.getAll(db.doc("activity/a1"), db.doc("activity/zz"));
    assert.deepEqual(all.map((s) => s.exists), [true, false]);
    const n = await db.deleteWhere("activity", [{ field: "at", op: "<", value: new Date(5000) }]);
    assert.equal(n, 5);
    assert.equal((await db.collection("activity").count().get()).data().count, 5);
  });
}
