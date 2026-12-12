"use strict";
/**
 * חיבור לקו טלפון של ימות המשיח (שלוחה מסוג API).
 *
 * הגדרת השלוחה בימות (ext.ini):
 *     type=api
 *     api_link=https://<כתובת האתר>/yemot
 *     api_add_0=key=<YEMOT_KEY>
 *     api_wait_answer_music_on_hold=yes
 *
 * כל מספר טלפון משויך למשתמש באתר (בממשק הניהול: הגדרות -> טלפון). מספר שלא שויך - נחסם.
 * העוזר לא שולח שום מייל או הודעה בלי אישור מפורש (הקשה 1 אחרי שהוקרא הנמען והתוכן).
 */
const crypto = require("node:crypto");
const express = require("express");
const config = require("../config");
const ai = require("../ai");
const manager = require("../conversation/manager");
const ctx = require("../context");
const { db, getSettings } = require("../db");
const { tracked } = require("../activity");
const creds = require("../creds");

const router = express.Router();
const MAX_TTS = 900;
const MAIN_MENU = "למיילים חדשים הקישו 1, להודעות חדשות בצ'אט הקישו 2, לבקשה חופשית בקול הקישו 3, לסיום נתקו";
const AFTER_MENU = "לאישור או להמשך הקישו 1, לביטול הקישו 2, לבקשה בקול הקישו 3, לחזרה על התשובה הקישו 4, לתפריט הראשי הקישו 0";

/** טקסט שמנוע ההקראה של ימות מקבל: בלי נקודה, מקף, = ו-& (הם תווים שמורים בפרוטוקול). */
function ttsText(text) {
  let t = String(text || "").replace(/https?:\/\/\S+/g, " קישור ");
  t = t.replace(/\n/g, ", ").replace(/\./g, ",").replace(/-/g, " ").replace(/=/g, " שווה ");
  t = t.replace(/&/g, " ו ").replace(/["']/g, "");
  t = t.replace(/[^\p{L}\p{N}_\s,?!:;()@/]/gu, " ");
  t = t.replace(/\s+/g, " ").replace(/^[ ,]+|[ ,]+$/g, "");
  if (t.length > MAX_TTS) t = t.slice(0, MAX_TTS).replace(/ [^ ]*$/, "") + ", ההמשך קוצר";
  return t || "אין תוכן";
}

const readDigits = (text, v, keys = "01234") => `read=t-${ttsText(text)}=${v},no,1,1,10,No,yes,no,,${keys},2,Ok,none,,no`;
const readVoice = (text, v) => `read=t-${ttsText(text)}=${v},no,voice`;

async function handleCall(uid, params) {
  if (params.hangup === "yes") return "noop=ok";   // ניתוק: טיוטה שלא אושרה לא תישלח
  const callId = String(params.ApiCallId || "").replace(/[^\w-]/g, "").slice(0, 40) || "nocall";
  const sid = "yemot-" + callId;
  const ref = db().doc(`yemot_calls/${callId}`);
  const snap = await ref.get();
  const meta = snap.exists ? snap.data() : { step: 0, mode: "menu", last: "", uid };
  if (meta.uid !== uid) return "id_list_message=t-הגישה נחסמה&go_to_folder=/";
  const step = meta.step;
  const value = String(params[`V${step}`] || "").trim();

  const nextRead = async (text, mode, voice = false) => {
    Object.assign(meta, { step: step + 1, mode, updatedAt: Date.now(), expireAt: new Date(Date.now() + 86400000) });
    await ref.set(meta);
    const v = `V${step + 1}`;
    return voice ? readVoice(text, v) : readDigits(text, v);
  };
  const askAssistant = async (text) => {
    const out = await manager.handle(uid, sid, text);
    let r = out.reply || "לא הבנתי";
    if (out.pending_action) r += `, הנמען: ${out.pending_action.to || ""}`;
    meta.last = r;
    return nextRead(r + ", " + AFTER_MENU, "after");
  };

  if (step === 0 || !value || value.toLowerCase() === "none") {
    if (step === 0) return nextRead("שלום, כאן NEXUS, " + MAIN_MENU, "menu");
    if (meta.mode === "voice") return nextRead("לא שמעתי בקשה, " + MAIN_MENU, "menu");
    return nextRead("לא נבחרה אפשרות, " + (meta.mode === "after" ? AFTER_MENU : MAIN_MENU), meta.mode || "menu");
  }
  if (meta.mode === "voice") return askAssistant(value.startsWith("Digits-") ? value.slice(7) : value);
  if (meta.mode === "menu") {
    if (value === "1") return askAssistant("תקריא לי את המיילים החדשים");
    if (value === "2") return askAssistant("תקריא לי את ההודעות החדשות בצ'אט");
    if (value === "3") return nextRead("אמרו את הבקשה אחרי הצפצוף, ולסיום הקישו סולמית", "voice", true);
    return nextRead(MAIN_MENU, "menu");
  }
  if (meta.mode === "after") {
    if (value === "1") return askAssistant("כן");
    if (value === "2") return askAssistant("לא");
    if (value === "3") return nextRead("אמרו את הבקשה אחרי הצפצוף, ולסיום הקישו סולמית", "voice", true);
    if (value === "4") return nextRead((meta.last || "") + ", " + AFTER_MENU, "after");
    if (value === "0") return nextRead(MAIN_MENU, "menu");
  }
  return nextRead(MAIN_MENU, "menu");
}

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const normPhone = (p) => String(p || "").replace(/\D/g, "").replace(/^972/, "0");

router.all("/yemot", express.urlencoded({ extended: false }), async (req, res, next) => {
  const params = { ...req.query, ...(req.method === "POST" && req.body && typeof req.body === "object" ? req.body : {}) };
  res.type("text/plain; charset=utf-8");
  const key = config.YEMOT_KEY;
  if (!key || !safeEq(params.key || "", key)) {
    console.warn("yemot: request with a wrong or missing key");
    return res.send("id_list_message=t-הגישה נחסמה&go_to_folder=/");
  }
  const settings = await getSettings();
  const phones = settings.yemotPhones || {};
  const phone = normPhone(params.ApiPhone);
  const uid = Object.entries(phones).find(([p]) => normPhone(p) === phone)?.[1];
  if (!uid) return res.send("id_list_message=t-המספר שלכם לא מורשה&go_to_folder=/");
  const user = (await db().doc(`users/${uid}`).get()).data();
  if (!user || user.status !== "active") return res.send("id_list_message=t-החשבון לא פעיל&go_to_folder=/");
  req.user = { uid, ...user };
  ai.setModel(settings.aiModel);
  const c = await creds.load(uid);
  return creds.run(c, () => tracked("phone", async () => {
    try {
      res.send(await handleCall(uid, params));
    } catch (e) {
      console.error("yemot call failed", e);
      const c = ctx.current(); if (c) c.error = "yemot";
      res.send("id_list_message=t-הייתה תקלה, נסו שוב מאוחר יותר&go_to_folder=/");
    }
  }, { log: params.hangup !== "yes" })(req, res, next));
});

module.exports = { router, ttsText };
