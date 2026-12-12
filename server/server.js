"use strict";
/**
 * NEXUS VOICE - השרת. מגיש את האתר (תיקיית public) ואת ה-API (/api) ואת קו הטלפון (/yemot).
 * רץ בכל שירות שמריץ Node (Render, Railway, שרת רגיל):  npm start
 */
const path = require("node:path");
const express = require("express");
const config = require("./src/config");
const dbm = require("./src/db");

const PUBLIC_DIR = path.join(__dirname, "..", "public");

async function cleanup() {
  const day = 24 * 3600 * 1000;
  const store = dbm.db();
  const jobs = [
    ["sessions", [{ field: "touched", op: "<", value: Date.now() - 7 * day }]],
    ["oauth_states", [{ field: "createdAt", op: "<", value: Date.now() - 3600 * 1000 }]],
    ["yemot_calls", [{ field: "updatedAt", op: "<", value: Date.now() - day }]],
    ["auth_tokens", [{ field: "expiresAt", op: "<", value: Date.now() }]],
    ["activity", [{ field: "at", op: "<", value: new Date(Date.now() - 180 * day) }]],
  ];
  for (const [col, f] of jobs) {
    try { await store.deleteWhere(col, f); } catch (e) { console.warn(`cleanup ${col} failed:`, e.message); }
  }
}

async function main() {
  if (process.env.NODE_ENV === "production" && !config.ENCRYPTION_KEY) {
    console.error("חסר ENCRYPTION_KEY בהגדרות השרת. בלי זה אי אפשר לשמור את המפתחות של המשתמשים בבטחה.");
    process.exit(1);
  }
  await dbm.init(config.DATABASE_URL);
  const app = require("./src/app").createApp();
  const site = express();
  site.disable("x-powered-by");
  site.set("trust proxy", true);
  site.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    res.set("Permissions-Policy", "microphone=(self), camera=(), geolocation=()");
    res.set("X-Frame-Options", "DENY");
    next();
  });
  site.get("/healthz", (req, res) => res.json({ ok: true }));
  site.use(app);   // /api ו-/yemot
  site.get("/admin", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "admin.html")));
  site.use(express.static(PUBLIC_DIR, {
    extensions: ["html"], index: "index.html",
    setHeaders: (res, file) => res.set("Cache-Control", file.endsWith(".html") ? "no-cache" : "public, max-age=300"),
  }));
  site.use((req, res) => res.status(404).sendFile(path.join(PUBLIC_DIR, "index.html")));

  const port = Number(process.env.PORT) || 8080;
  site.listen(port, () => console.log(`NEXUS VOICE פועל: ${config.PUBLIC_URL} (פורט ${port}, מסד נתונים: ${dbm.db().kind})`));

  setTimeout(cleanup, 60 * 1000);
  setInterval(cleanup, 6 * 3600 * 1000).unref();
}

main().catch((e) => { console.error("הפעלת השרת נכשלה:", e); process.exit(1); });
