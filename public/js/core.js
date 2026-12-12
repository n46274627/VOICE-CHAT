// NEXUS VOICE - בסיס משותף לאפליקציה ולממשק הניהול: התחברות, קריאות לשרת וכלי עזר.
// ההתחברות נעשית מול השרת שלנו (מייל וסיסמה). הטוקן נשמר בדפדפן ונשלח בכל בקשה.

export const $ = (id) => document.getElementById(id);
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* מצב פרטי */ } },
};

// ---------- התחברות ----------
const TOKEN_KEY = "nexus.token";
const listeners = new Set();
let token = store.get(TOKEN_KEY);
const notify = () => listeners.forEach((fn) => fn(token ? { token } : null));

function setToken(t) { token = t || null; store.set(TOKEN_KEY, token); notify(); }

/** קורא ל-fn עכשיו ובכל פעם שמצב ההתחברות משתנה */
export function onUser(fn) { listeners.add(fn); setTimeout(() => fn(token ? { token } : null), 0); return () => listeners.delete(fn); }

async function authCall(path, body) {
  const r = await fetch("/api/auth" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.detail || "auth"); e.code = data.error || `http_${r.status}`; e.detail = data.detail; throw e; }
  return data;
}
export async function signInEmail(email, password) { setToken((await authCall("/login", { email, password })).token); }
export async function signUpEmail(email, password, name) { setToken((await authCall("/signup", { email, password, name })).token); }
export async function signOut() {
  const t = token;
  setToken(null);
  if (t) fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
}
export async function changePassword(current, password) {
  const r = await api("/auth/password", { body: { current, password } });
  if (r.token) { token = r.token; store.set(TOKEN_KEY, token); }
}

/** הודעות שגיאה ברורות בעברית להתחברות */
export function authErrorText(e) {
  if (e && e.detail) return e.detail;
  if (e && e.code === "http_429") return "יותר מדי ניסיונות. נסה שוב בעוד כמה דקות.";
  if (e instanceof TypeError) return "אין חיבור לשרת. בדוק את החיבור לאינטרנט ונסה שוב.";
  return "ההתחברות נכשלה. נסה שוב.";
}

// ---------- קריאות לשרת ----------
export class ApiError extends Error {
  constructor(status, data) {
    super((data && (data.detail || data.error)) || `server ${status}`);
    this.status = status; this.data = data || {};
    this.code = this.data.error || "";
    this.userText = this.data.detail || "";
  }
}

/** קריאה ל-/api. body אובייקט -> JSON. raw: מחזיר את ה-Response עצמו (לקול). */
export async function api(path, { method, body, headers = {}, raw = false, signal } = {}) {
  if (!token) throw new ApiError(401, { error: "unauthenticated" });
  const h = { Authorization: `Bearer ${token}`, ...headers };
  let payload = body;
  if (body !== undefined && !(body instanceof Blob) && typeof body !== "string") {
    h["Content-Type"] = "application/json"; payload = JSON.stringify(body);
  }
  const res = await fetch("/api" + path, { method: method || (body !== undefined ? "POST" : "GET"), headers: h, body: payload, signal });
  // הטוקן פג או בוטל (למשל אחרי החלפת סיסמה במכשיר אחר) - חוזרים למסך הכניסה
  if (res.status === 401 && !path.startsWith("/auth/password")) {
    const d = await res.clone().json().catch(() => ({}));
    if (d.error === "unauthenticated") setToken(null);
  }
  if (raw) {
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
    return res;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

// ---------- כלי עזר לממשק ----------
export const LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="currentColor"/><g fill="#fff"><rect x="8" y="13" width="2.6" height="6" rx="1.3"/><rect x="12.5" y="9" width="2.6" height="14" rx="1.3"/><rect x="17" y="11" width="2.6" height="10" rx="1.3"/><rect x="21.4" y="14" width="2.6" height="4" rx="1.3"/></g></svg>';
export function paintLogos(root = document) { root.querySelectorAll("[data-logo]").forEach((el) => { el.innerHTML = LOGO; }); }

export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k === "html") n.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(n.dataset, v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}
export const icon = (name, cls = "icon") => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", cls);
  const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
  u.setAttribute("href", `#i-${name}`);
  s.appendChild(u);
  return s;
};

export function initials(name, email) {
  const src = (name || email || "?").trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  const a = (parts[0] || "?")[0];
  // בעברית אות אחת נראית טוב יותר (שתי אותיות כמו "יי" נקראות כגרשיים)
  if (/[\u0590-\u05FF]/.test(a) || !parts[1]) return a.toUpperCase();
  return (a + parts[1][0]).toUpperCase();
}

const rtf = new Intl.RelativeTimeFormat("he", { numeric: "auto" });
export function ago(iso) {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const s = Math.round((t - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return "עכשיו";
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return new Date(iso).toLocaleDateString("he-IL");
}
export const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "—");
export const num = (n) => new Intl.NumberFormat("he-IL").format(n || 0);

let toastWrap = null;
export function toast(text, kind = "") {
  if (!toastWrap) { toastWrap = el("div", { class: "toasts", role: "status", "aria-live": "polite" }); document.body.append(toastWrap); }
  const t = el("div", { class: `toast ${kind}`, text });
  toastWrap.append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 300); }, 3200);
}

/** חלון אישור מעוצב (במקום confirm של הדפדפן) */
export function confirmDialog(title, text, { ok = "אישור", danger = false } = {}) {
  return new Promise((resolve) => {
    const d = el("dialog", { class: "confirm-dialog" },
      el("form", { method: "dialog" },
        el("h2", { text: title }), el("p", { class: "muted", text }),
        el("div", { class: "dialog-actions" },
          el("button", { class: "btn", value: "no", type: "submit" }, "ביטול"),
          el("button", { class: `btn ${danger ? "danger-solid" : "primary"}`, value: "yes", type: "submit" }, ok))));
    document.body.append(d);
    d.addEventListener("close", () => { resolve(d.returnValue === "yes"); d.remove(); });
    d.showModal();
  });
}
