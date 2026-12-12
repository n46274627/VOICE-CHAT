"use strict";
/**
 * מאגר מסמכים פשוט מעל Postgres, עם ממשק דומה ל-Firestore (doc / collection / where / orderBy / batch / transaction).
 * כך כל קוד המערכת נשאר כמו שהוא, ורק השכבה הזו התחלפה.
 *
 * טבלה אחת: docs(parent, id, data jsonb). מסמך users/abc נשמר עם parent="users", id="abc".
 * זמנים נשמרים כ-{"__ts": מילישניות} ומוחזרים כאובייקט Timestamp (toDate / toMillis).
 *
 * בלי DATABASE_URL - נשמר בזיכרון (לפיתוח בלבד; הנתונים נמחקים בהפעלה מחדש).
 */
const crypto = require("node:crypto");

// ---------- ערכים מיוחדים ----------
class Timestamp {
  constructor(ms) { this._ms = ms; }
  toMillis() { return this._ms; }
  toDate() { return new Date(this._ms); }
  toJSON() { return new Date(this._ms).toISOString(); }
  static now() { return new Timestamp(Date.now()); }
}
const OP = Symbol("op");
const FieldValue = {
  serverTimestamp: () => ({ [OP]: "ts" }),
  increment: (n) => ({ [OP]: "inc", n }),
  delete: () => ({ [OP]: "del" }),
};

const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Timestamp) && !v[OP];

/** ערך JS -> ערך לשמירה (JSON) */
function encode(v) {
  if (v instanceof Date) return { __ts: v.getTime() };
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (Array.isArray(v)) return v.map(encode);
  if (isPlain(v)) { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = encode(x); return o; }
  return v === undefined ? null : v;
}
/** ערך שמור -> ערך JS */
function decode(v) {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === "object") {
    if (typeof v.__ts === "number" && Object.keys(v).length === 1) return new Timestamp(v.__ts);
    const o = {}; for (const [k, x] of Object.entries(v)) o[k] = decode(x); return o;
  }
  return v;
}

/** מחיל שינוי (כולל increment / serverTimestamp / delete) על מסמך קיים */
function applyPatch(target, patch, merge) {
  const out = merge ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v && v[OP] === "del") { delete out[k]; continue; }
    if (v && v[OP] === "inc") { out[k] = (typeof out[k] === "number" ? out[k] : 0) + v.n; continue; }
    if (v && v[OP] === "ts") { out[k] = { __ts: Date.now() }; continue; }
    if (isPlain(v)) { out[k] = applyPatch(merge && isPlain(out[k]) ? out[k] : {}, v, true); continue; }
    out[k] = encode(v);
  }
  return out;
}
/** update עם מפתחות מנוקדים ("stats.requests") -> אובייקט מקונן */
function expandDotted(patch) {
  const out = {};
  for (const [k, v] of Object.entries(patch)) {
    const parts = k.split(".");
    let cur = out;
    for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]] = isPlain(cur[parts[i]]) ? cur[parts[i]] : {};
    cur[parts[parts.length - 1]] = v;
  }
  return out;
}

const getPath = (obj, field) => field.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
const splitPath = (path) => {
  const parts = String(path).split("/").filter(Boolean);
  if (parts.length % 2 !== 0) throw new Error(`bad doc path: ${path}`);
  return { parent: parts.slice(0, -1).join("/"), id: parts[parts.length - 1] };
};
const scalar = (v) => (v instanceof Date ? v.getTime() : v instanceof Timestamp ? v.toMillis() : v);

// ---------- תמונות מצב ----------
class DocSnap {
  constructor(ref, data) { this.ref = ref; this.id = ref.id; this._d = data; this.exists = data != null; }
  data() { return this._d == null ? undefined : decode(this._d); }
  get(field) { return this._d == null ? undefined : decode(getPath(this._d, field)); }
}

// ---------- הפניות ושאילתות ----------
class DocRef {
  constructor(db, parent, id) { this._db = db; this.parent = parent; this.id = id; this.path = `${parent}/${id}`; }
  collection(name) { return new Query(this._db, `${this.path}/${name}`); }
  get() { return this._db._getDoc(this); }
  set(data, opts = {}) { return this._db._write([{ type: "set", ref: this, data, merge: !!opts.merge }]); }
  update(data) { return this._db._write([{ type: "update", ref: this, data }]); }
  delete() { return this._db._write([{ type: "delete", ref: this }]); }
}

class Query {
  constructor(db, parent, filters = [], order = [], lim = null) {
    Object.assign(this, { _db: db, _parent: parent, _filters: filters, _order: order, _limit: lim });
  }
  doc(id) { return new DocRef(this._db, this._parent, id || crypto.randomBytes(10).toString("hex")); }
  async add(data) { const ref = this.doc(); await ref.set(data); return ref; }
  where(field, op, value) {
    if (!["==", "<", "<=", ">", ">="].includes(op)) throw new Error(`unsupported op ${op}`);
    return new Query(this._db, this._parent, [...this._filters, { field, op, value: scalar(value) }], this._order, this._limit);
  }
  orderBy(field, dir = "asc") { return new Query(this._db, this._parent, this._filters, [...this._order, { field, dir }], this._limit); }
  limit(n) { return new Query(this._db, this._parent, this._filters, this._order, n); }
  async get() {
    const rows = await this._db._backend.query(this._parent, this._filters, this._order, this._limit);
    const docs = rows.map((r) => new DocSnap(new DocRef(this._db, this._parent, r.id), r.data));
    return { docs, empty: !docs.length, size: docs.length, forEach: (fn) => docs.forEach(fn) };
  }
  count() {
    return { get: async () => { const n = await this._db._backend.count(this._parent, this._filters); return { data: () => ({ count: n }) }; } };
  }
}

class Batch {
  constructor(db) { this._db = db; this._ops = []; }
  set(ref, data, opts = {}) { this._ops.push({ type: "set", ref, data, merge: !!opts.merge }); return this; }
  update(ref, data) { this._ops.push({ type: "update", ref, data }); return this; }
  delete(ref) { this._ops.push({ type: "delete", ref }); return this; }
  commit() { return this._db._write(this._ops); }
}

class Store {
  constructor(backend) { this._backend = backend; this.kind = backend.kind; }
  doc(path) { const { parent, id } = splitPath(path); return new DocRef(this, parent, id); }
  collection(path) { return new Query(this, String(path).replace(/^\/+|\/+$/g, "")); }
  batch() { return new Batch(this); }
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); }
  async _getDoc(ref) { return new DocSnap(ref, await this._backend.getDoc(ref.parent, ref.id)); }

  /** כתיבה אטומית של כמה פעולות */
  _write(ops) {
    return this._backend.tx(async (t) => {
      for (const op of ops) {
        const { parent, id } = op.ref;
        if (op.type === "delete") { await t.del(parent, id); continue; }
        const cur = (await t.getDoc(parent, id, true)) || {};
        const patch = op.type === "update" ? expandDotted(op.data) : op.data;
        await t.put(parent, id, applyPatch(cur, patch, op.type === "update" || op.merge));
      }
    });
  }

  /** runTransaction: קריאה ונעילה של המסמכים, ואז כתיבה */
  runTransaction(fn) {
    return this._backend.tx(async (t) => {
      const writes = [];
      const tx = {
        get: async (ref) => new DocSnap(ref, await t.getDoc(ref.parent, ref.id, true)),
        set: (ref, data, opts = {}) => { writes.push({ type: "set", ref, data, merge: !!opts.merge }); return tx; },
        update: (ref, data) => { writes.push({ type: "update", ref, data }); return tx; },
        delete: (ref) => { writes.push({ type: "delete", ref }); return tx; },
      };
      const result = await fn(tx);
      for (const op of writes) {
        const { parent, id } = op.ref;
        if (op.type === "delete") { await t.del(parent, id); continue; }
        const cur = (await t.getDoc(parent, id, true)) || {};
        await t.put(parent, id, applyPatch(cur, op.type === "update" ? expandDotted(op.data) : op.data, op.type === "update" || op.merge));
      }
      return result;
    });
  }

  /** מחיקת כל המסמכים באוסף שעומדים בתנאי (לניקוי) */
  deleteWhere(parent, filters) { return this._backend.deleteWhere(parent, filters.map((f) => ({ ...f, value: scalar(f.value) }))); }
}

// ---------- Postgres ----------
const pathArr = (field) => `'{${field.split(".").map((p) => p.replace(/[^\w-]/g, "")).join(",")}}'`;
const fieldExpr = (field) => `COALESCE(data #> ${pathArr(field + ".__ts")}, data #> ${pathArr(field)})`;

function whereSql(filters, params) {
  return filters.map((f) => {
    params.push(JSON.stringify(f.value));
    return `${fieldExpr(f.field)} ${f.op === "==" ? "=" : f.op} $${params.length}::jsonb`;
  });
}

function pgBackend(exec) {
  // exec: { query(sql, params) -> {rows}, tx(fn(q)) }
  const ops = (q) => ({
    async getDoc(parent, id, lock) {
      const r = await q(`SELECT data FROM docs WHERE parent = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [parent, id]);
      return r.rows.length ? r.rows[0].data : null;
    },
    async put(parent, id, data) {
      await q(`INSERT INTO docs (parent, id, data, updated_at) VALUES ($1, $2, $3::jsonb, now())
               ON CONFLICT (parent, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [parent, id, JSON.stringify(data)]);
    },
    async del(parent, id) { await q("DELETE FROM docs WHERE parent = $1 AND id = $2", [parent, id]); },
  });
  return {
    kind: "postgres",
    async init() {
      await exec.query(`CREATE TABLE IF NOT EXISTS docs (
        parent text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (parent, id))`);
      await exec.query("CREATE INDEX IF NOT EXISTS docs_data_gin ON docs USING gin (data jsonb_path_ops)");
      // יומן הפעילות ממוין לפי זמן - אינדקס שמתאים בדיוק לביטוי שבשאילתה
      await exec.query(`CREATE INDEX IF NOT EXISTS docs_at ON docs (parent, (COALESCE(data #> '{at,__ts}', data #> '{at}')))`);
      await exec.query(`CREATE INDEX IF NOT EXISTS docs_created ON docs (parent, (COALESCE(data #> '{createdAt,__ts}', data #> '{createdAt}')))`);
    },
    getDoc: (p, id) => ops(exec.query).getDoc(p, id, false),
    async query(parent, filters, order, limit) {
      const params = [parent];
      const where = ["parent = $1", ...whereSql(filters, params), ...order.map((o) => `${fieldExpr(o.field)} IS NOT NULL`)];
      const orderBy = order.length ? " ORDER BY " + order.map((o) => `${fieldExpr(o.field)} ${o.dir === "desc" ? "DESC" : "ASC"}`).join(", ") : " ORDER BY id";
      const r = await exec.query(`SELECT id, data FROM docs WHERE ${where.join(" AND ")}${orderBy}${limit ? ` LIMIT ${Math.max(1, Math.min(+limit, 5000))}` : ""}`, params);
      return r.rows;
    },
    async count(parent, filters) {
      const params = [parent];
      const r = await exec.query(`SELECT count(*)::int AS n FROM docs WHERE ${["parent = $1", ...whereSql(filters, params)].join(" AND ")}`, params);
      return r.rows[0].n;
    },
    async deleteWhere(parent, filters) {
      const params = [parent];
      const r = await exec.query(`DELETE FROM docs WHERE ${["parent = $1", ...whereSql(filters, params)].join(" AND ")}`, params);
      return r.rowCount || r.affectedRows || 0;
    },
    tx: (fn) => exec.tx((q) => fn(ops(q))),
  };
}

/** חיבור ל-Postgres אמיתי (pg) */
function pgExec(url) {
  const { Pool } = require("pg");
  const ssl = /localhost|127\.0\.0\.1/.test(url) || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false };
  const pool = new Pool({ connectionString: url, ssl, max: 8 });
  pool.on("error", (e) => console.error("postgres pool error:", e.message));
  return {
    query: (sql, params) => pool.query(sql, params),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn((sql, params) => c.query(sql, params));
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally { c.release(); }
    },
    end: () => pool.end(),
  };
}

// ---------- זיכרון (פיתוח ובדיקות) ----------
function cmp(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  return a < b ? -1 : 1;
}
function memoryBackend() {
  const m = new Map();   // parent -> Map(id -> data)
  const col = (p) => { if (!m.has(p)) m.set(p, new Map()); return m.get(p); };
  const val = (data, field) => { const v = getPath(data, field); return v && typeof v === "object" && "__ts" in v ? v.__ts : v; };
  const match = (data, f) => {
    const v = val(data, f.field);
    if (v === undefined || v === null) return false;
    const c = cmp(v, f.value);
    return { "==": c === 0, "<": c < 0, "<=": c <= 0, ">": c > 0, ">=": c >= 0 }[f.op];
  };
  const rows = (parent, filters) => [...col(parent).entries()].filter(([, d]) => filters.every((f) => match(d, f))).map(([id, data]) => ({ id, data }));
  let chain = Promise.resolve();
  const ops = {
    getDoc: async (p, id) => { const d = col(p).get(id); return d ? JSON.parse(JSON.stringify(d)) : null; },
    put: async (p, id, data) => { col(p).set(id, JSON.parse(JSON.stringify(data))); },
    del: async (p, id) => { col(p).delete(id); },
  };
  return {
    kind: "memory",
    async init() {},
    getDoc: ops.getDoc,
    async query(parent, filters, order, limit) {
      let r = rows(parent, filters).filter((x) => order.every((o) => val(x.data, o.field) != null));
      r.sort((a, b) => {
        for (const o of order) { const c = cmp(val(a.data, o.field), val(b.data, o.field)); if (c) return o.dir === "desc" ? -c : c; }
        return a.id < b.id ? -1 : 1;
      });
      if (limit) r = r.slice(0, limit);
      return JSON.parse(JSON.stringify(r));
    },
    async count(parent, filters) { return rows(parent, filters).length; },
    async deleteWhere(parent, filters) { const r = rows(parent, filters); r.forEach((x) => col(parent).delete(x.id)); return r.length; },
    tx(fn) { const run = chain.then(() => fn(ops)); chain = run.catch(() => {}); return run; },
  };
}

/** יצירת המאגר: Postgres אם יש כתובת, אחרת זיכרון */
async function createStore({ url, exec } = {}) {
  const backend = exec ? pgBackend(exec) : url ? pgBackend(pgExec(url)) : memoryBackend();
  await backend.init();
  return new Store(backend);
}

module.exports = { createStore, pgBackend, memoryBackend, Store, Timestamp, FieldValue };
