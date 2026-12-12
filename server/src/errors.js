"use strict";

/** צריך להתחבר (או להתחבר מחדש) לחשבון גוגל. */
class AuthError extends Error {}

/** מנוע ה-AI לא זמין או החזיר תשובה לא תקינה. */
class AIError extends Error {}

/** חרגת מהמכסה היומית. */
class QuotaError extends Error {}

/** שגיאת Google API (googleapis מחזיר GaxiosError עם status). */
function googleStatus(err) {
  if (!err) return null;
  if (err.response && err.response.status) return err.response.status;
  if (Number.isInteger(err.status)) return err.status;
  if (Number.isInteger(err.code) && err.code >= 400) return err.code;
  return null;
}

function isGoogleApiError(err) {
  return !!(err && (err.response && err.response.status || err.name === "GaxiosError"));
}

function isNetworkError(err) {
  const c = err && (err.code || (err.cause && err.cause.code));
  return ["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"].includes(c)
    || (err && err.name === "AbortError") || (err && err.name === "TimeoutError");
}

module.exports = { AuthError, AIError, QuotaError, googleStatus, isGoogleApiError, isNetworkError };
