"use strict";
/** אפליקציית Express אחת שמשרתת את כל ה-API (תחת /api) ואת ימות המשיח (/yemot). */
const express = require("express");
const general = require("./routes/general");
const guided = require("./routes/guided");
const admin = require("./routes/admin");
const yemot = require("./routes/yemot");
const authRoutes = require("./routes/auth");

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(express.json({ limit: "1mb" }));
  app.use("/api/stt", express.raw({ type: "audio/*", limit: "15mb" }));
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "same-origin");
    next();
  });

  app.use("/api/auth", authRoutes.router);
  app.use("/api", general.router);
  app.use("/api/guided", guided.router);
  app.use("/api/admin", admin.router);
  app.use("/", yemot.router);

  app.use("/api", (req, res) => res.status(404).json({ error: "not_found" }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error("Unhandled error", err);
    if (res.headersSent) return;
    res.status(500).json({ error: "internal_error", detail: "משהו השתבש בשרת. נסה שוב." });
  });
  return app;
}

module.exports = { createApp };
