"use strict";
/** מנוע AI בענן (Gemini דרך הממשק התואם OpenAI). בלי מפתח או בתקלה - זורק AIError, והקוד עובר לכללים. */
const config = require("./config");
const { AIError } = require("./errors");
const ctx = require("./context");
const creds = require("./creds");

const stats = { ok: 0, failed: 0, lastError: "", lastMs: 0, lastOkAt: null };
let _modelOverride = "";   // מהגדרות המערכת (ממשק הניהול)

function setModel(m) { _modelOverride = String(m || "").trim(); }
function model() { return _modelOverride || config.AI_MODEL_DEFAULT; }

function errorText(data) {
  if (Array.isArray(data) && data.length) data = data[0];
  if (data && typeof data === "object") {
    const err = data.error ?? data;
    if (err && typeof err === "object") return String(err.message || err.status || "").slice(0, 200);
    return String(err).slice(0, 200);
  }
  return String(data ?? "").slice(0, 200);
}

async function post(path, payload, timeoutMs = 25000) {
  const r = await fetch(config.AI_BASE_URL + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${creds.geminiKey()}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  try { data = await r.json(); } catch { /* תשובה לא JSON */ }
  return { status: r.status, data };
}

async function chat(messages, { json = false, temperature = 0.2 } = {}) {
  if (!creds.geminiKey()) throw new AIError("מנוע ה-AI לא הוגדר (חסר מפתח Gemini)");
  const payload = { model: model(), messages, temperature };
  if (json) payload.response_format = { type: "json_object" };
  const t0 = Date.now();
  let res;
  try {
    res = await post("/chat/completions", payload);
  } catch (e) {
    stats.failed++; stats.lastError = `network: ${e.name}`;
    throw new AIError(`cloud: ${e.name}`);
  }
  stats.lastMs = Date.now() - t0;
  if (res.status !== 200) {
    stats.failed++; stats.lastError = `HTTP ${res.status} ${errorText(res.data)}`;
    throw new AIError(`cloud HTTP ${res.status} ${errorText(res.data)}`);
  }
  try {
    const out = res.data.choices[0].message.content || "";
    stats.ok++; stats.lastOkAt = new Date().toISOString();
    ctx.bump("aiCalls");
    if (res.data.usage && res.data.usage.total_tokens) ctx.bump("aiTokens", res.data.usage.total_tokens);
    return out;
  } catch {
    stats.failed++; stats.lastError = "bad response";
    throw new AIError("cloud: bad response");
  }
}

const _pings = new Map();   // hash של המפתח -> {at, result}
/** בדיקה אמיתית מול הענן (נשמרת ל-10 דקות כדי לא לבזבז מכסה). */
async function ping(force = false) {
  const key = creds.geminiKey();
  if (!key) return { ok: false, model: model(), detail: "עוד לא הוגדר מפתח Gemini", missingKey: true };
  const id = require("node:crypto").createHash("sha256").update(key).digest("hex").slice(0, 16);
  const cached = _pings.get(id);
  if (!force && cached && Date.now() - cached.at < 600000 && cached.result.model === model()) return cached.result;
  let ok = false, detail = "";
  try {
    const r = await post("/chat/completions", { model: model(), max_tokens: 5, messages: [{ role: "user", content: "ping" }] }, 20000);
    ok = r.status === 200;
    if (!ok) detail = `HTTP ${r.status}: ${errorText(r.data)}`;
  } catch (e) {
    detail = `תקשורת: ${e.name}`;
  }
  if (!ok && /HTTP 4(00|01|03)/.test(detail) && /api key|API_KEY|permission/i.test(detail)) detail = "המפתח לא תקין או שאין לו הרשאה. " + detail;
  const result = { ok, model: model(), detail, stats };
  _pings.set(id, { at: Date.now(), result });
  if (_pings.size > 2000) _pings.clear();
  return result;
}

async function listModels() {
  if (!creds.geminiKey()) return [];
  const r = await fetch(config.AI_BASE_URL + "/models", {
    headers: { Authorization: `Bearer ${creds.geminiKey()}` }, signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status !== 200) return [];
  return (data.data || []).map((m) => String(m.id || "").replace(/^models\//, "")).filter(Boolean).sort();
}

function parseJson(text) {
  try {
    const d = JSON.parse(text);
    if (d && typeof d === "object" && !Array.isArray(d)) return d;
  } catch {
    const m = /\{[\s\S]*\}/.exec(text || "");
    if (m) {
      try { return JSON.parse(m[0]); } catch { /* ממשיכים לשגיאה */ }
    }
  }
  throw new AIError("תשובת AI לא בפורמט JSON");
}

module.exports = { chat, ping, listModels, parseJson, setModel, model, stats };
