"use strict";
/**
 * הגדרות NEXUS VOICE.
 * כל הערכים מגיעים ממשתני סביבה (ב-Render: Environment). ראה .env.example.
 * המפתחות האישיים של כל משתמש (Gemini, Google) נשמרים מוצפנים במסד הנתונים - ראה creds.js.
 * הגדרות שמנהל המערכת משנה (מודל AI, מכסות, הרשמה) נשמרות במסד הנתונים: settings/app.
 */

const env = (k, d = "") => (process.env[k] ?? d).toString().trim();

module.exports = {
  /** כתובת מסד הנתונים (Postgres, למשל מ-Supabase) */
  get DATABASE_URL() { return env("DATABASE_URL"); },
  /** מפתח להצפנת המפתחות של המשתמשים. חובה בשרת אמיתי, ואסור לשנות אותו אחרי שמשתמשים נרשמו. */
  get ENCRYPTION_KEY() { return env("ENCRYPTION_KEY"); },
  /** לא חובה: מפתח Google Cloud להקראה בקול טבעי (Text-to-Speech). בלי זה - קול הדפדפן. */
  get TTS_API_KEY() { return env("TTS_API_KEY"); },

  // לא חובה: מפתחות משותפים לכל המשתמשים. משתמש שהגדיר מפתח משלו - משתמש בשלו.
  get GEMINI_API_KEY() { return env("GEMINI_API_KEY"); },
  get GOOGLE_CLIENT_ID() { return env("GOOGLE_CLIENT_ID"); },
  get GOOGLE_CLIENT_SECRET() { return env("GOOGLE_CLIENT_SECRET"); },
  get YEMOT_KEY() { return env("YEMOT_KEY"); },

  /** כתובת האתר הציבורית, למשל https://my-project.web.app (בלי / בסוף) */
  get PUBLIC_URL() {
    const u = env("PUBLIC_URL") || env("RENDER_EXTERNAL_URL")
      || (env("RAILWAY_PUBLIC_DOMAIN") ? `https://${env("RAILWAY_PUBLIC_DOMAIN")}` : "")
      || `http://localhost:${env("PORT", "8080")}`;
    return u.replace(/\/+$/, "");
  },
  /** מיילים שיקבלו הרשאת מנהל אוטומטית בכניסה הראשונה, מופרדים בפסיק */
  get ADMIN_EMAILS() {
    return env("ADMIN_EMAILS").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  },

  get REDIRECT_URI() { return `${module.exports.PUBLIC_URL}/api/auth/google/callback`; },

  AI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
  get AI_MODEL_DEFAULT() { return env("AI_MODEL", "gemini-3.5-flash-lite"); },
  get STT_MODEL() { return env("STT_MODEL", ""); },

  GMAIL_SCOPES: ["https://www.googleapis.com/auth/gmail.modify"],
  CHAT_SCOPES: [
    "https://www.googleapis.com/auth/chat.spaces.readonly",
    "https://www.googleapis.com/auth/chat.messages.readonly",
    "https://www.googleapis.com/auth/chat.messages.create",
    "https://www.googleapis.com/auth/chat.users.readstate",
  ],
  get ALL_SCOPES() {
    return [...module.exports.GMAIL_SCOPES, ...module.exports.CHAT_SCOPES,
      "openid", "https://www.googleapis.com/auth/userinfo.email"];
  },

  GOOGLE_TIMEOUT_MS: 25000,
  SESSION_TTL_MS: 24 * 3600 * 1000,

  /** ברירות מחדל להגדרות המערכת (ניתנות לשינוי בממשק הניהול) */
  DEFAULT_SETTINGS: {
    registration: "approval",   // open | approval | closed
    defaultQuota: 300,          // בקשות ליום למשתמש (0 = ללא הגבלה)
    aiModel: "",                // ריק = AI_MODEL מהקובץ .env
    ttsVoice: "he-IL-Wavenet-B",
    banner: "",                 // הודעה שמוצגת לכל המשתמשים
    maintenance: false,         // מצב תחזוקה: רק מנהלים יכולים להשתמש
    yemotPhones: {},            // { "0501234567": "uid" }
  },
};
