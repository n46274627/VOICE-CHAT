// NEXUS VOICE - ממשק הניהול: סקירה, משתמשים, יומן פעילות, הזמנות, הגדרות ומצב המערכת.
import { $, api, onUser, signOut, paintLogos, el, icon, initials, ago, dateTime, num, toast, confirmDialog } from "./core.js";

paintLogos();
const page = $("page");
let me = null;

// ---------- כניסה והרשאה ----------
function gate(html, withLogin = false) {
  const g = $("adminGate");
  g.hidden = false; $("adminApp").hidden = true;
  g.replaceChildren(el("div", { class: "gate-card" }, el("div", { class: "gate-mark", "data-logo": "" }), ...html));
  if (withLogin) g.querySelector(".gate-card").append(el("a", { class: "btn primary", href: "/?next=admin" }, "כניסה"));
  paintLogos(g);
}

onUser(async (u) => {
  if (!u) return gate([el("h1", { text: "ניהול המערכת" }), el("p", { class: "lead", text: "צריך להיכנס עם חשבון מנהל." })], true);
  try {
    const r = await api("/me");
    me = r.user;
  } catch { return gate([el("h1", { text: "השרת לא זמין" }), el("p", { class: "lead", text: "נסה לרענן את הדף בעוד רגע." })]); }
  if (me.role !== "admin" || me.status !== "active") {
    return gate([el("h1", { text: "אין הרשאת ניהול" }), el("p", { class: "lead", text: `החשבון ${me.email} אינו מנהל מערכת.` }),
      el("a", { class: "btn", href: "/" }, "חזרה לעוזר")]);
  }
  $("adminGate").hidden = true; $("adminApp").hidden = false;
  route();
  refreshPendingCount();
});
$("aLogout").addEventListener("click", (e) => { e.preventDefault(); signOut(); });

// ---------- ניווט ----------
const PAGES = { overview: overviewPage, users: usersPage, activity: activityPage, invites: invitesPage, settings: settingsPage, system: systemPage, chats: chatsPage };
window.addEventListener("hashchange", route);
function route() {
  if (!me) return;
  const [name, arg] = (location.hash.slice(1) || "overview").split("/");
  const fn = PAGES[name] || overviewPage;
  document.querySelectorAll("#aNav a").forEach((a) => a.classList.toggle("active", a.dataset.page === (PAGES[name] ? name : "overview")));
  page.replaceChildren(el("div", { class: "page-loading" }, el("div", { class: "spinner" })));
  page.scrollTop = 0;
  Promise.resolve(fn(arg ? decodeURIComponent(arg) : "")).catch((e) => {
    page.replaceChildren(el("div", { class: "notice error", text: e.userText || "טעינת הדף נכשלה. נסה לרענן." }));
  });
}

async function refreshPendingCount() {
  try {
    const { users } = await api("/admin/users");
    const n = users.filter((u) => u.status === "pending").length;
    $("pendingCount").hidden = !n; $("pendingCount").textContent = n;
  } catch { /* לא קריטי */ }
}

// ---------- רכיבים ----------
const head = (title, sub, ...actions) => el("header", { class: "page-head" },
  el("div", {}, el("h1", { text: title }), sub ? el("p", { class: "muted", text: sub }) : null),
  el("div", { class: "page-actions" }, actions));

const stat = (label, value, hint, tone = "") => el("div", { class: `stat ${tone}` },
  el("span", { class: "stat-label", text: label }), el("b", { class: "stat-value", text: value }), hint ? el("span", { class: "stat-hint", text: hint }) : null);

const card = (title, ...body) => el("section", { class: "card" }, title ? el("h2", { class: "card-title", text: title }) : null, ...body);

const STATUS = { active: ["פעיל", "ok"], pending: ["ממתין לאישור", "warn"], blocked: ["חסום", "err"] };
const badge = (status) => { const [t, c] = STATUS[status] || [status, ""]; return el("span", { class: `badge ${c}`, text: t }); };
const roleBadge = (role) => (role === "admin" ? el("span", { class: "badge info", text: "מנהל" }) : null);

function avatar(u, size = "") {
  const a = el("span", { class: `avatar ${size}` });
  if (u.photoURL) a.append(el("img", { src: u.photoURL, alt: "", referrerpolicy: "no-referrer", loading: "lazy" }));
  else a.textContent = initials(u.displayName, u.email);
  return a;
}

const ACTIONS = {
  chat: "שיחה", stt: "תמלול", tts: "הקראה", signup: "הרשמה", "action.confirm": "אישור שליחה", "action.cancel": "ביטול שליחה",
  "google.disconnect": "ניתוק Google", "guided.people": "חיפוש אנשים", "guided.mail.draft": "טיוטת מייל", "guided.mail.search": "חיפוש במייל",
  "guided.mail.unread": "מיילים חדשים", "guided.mail.read": "קריאת מייל", "guided.chat.spaces": "רשימת שיחות", "guided.chat.unread": "צ'אט: לא נקראו",
  "guided.chat.open": "פתיחת שיחה", "guided.chat.history": "היסטוריית צ'אט", "guided.chat.draft": "טיוטת צ'אט", "guided.chat.search": "חיפוש בצ'אט",
  "guided.chat.context": "הקשר הודעה", "guided.chat.info": "פרטי שיחה", "guided.contacts.parse": "זיהוי מייל", "guided.contacts.add": "הוספת איש קשר",
  "guided.contacts.list": "אנשי קשר", "guided.contacts.remove": "מחיקת איש קשר", yemot: "שיחת טלפון",
  "admin.user.update": "מנהל: עדכון משתמש", "admin.user.delete": "מנהל: מחיקת משתמש", "admin.user.disconnect_google": "מנהל: ניתוק Google",
  "admin.user.reset_sessions": "מנהל: איפוס שיחות", "admin.invites.add": "מנהל: הזמנות", "admin.invites.remove": "מנהל: ביטול הזמנה",
  "admin.settings.update": "מנהל: הגדרות", "admin.user.password": "מנהל: סיסמה חדשה", "setup.save": "שמירת מפתחות",
};
const actionName = (a) => ACTIONS[a] || (a && a.startsWith("yemot") ? "שיחת טלפון" : a);

/** גרף עמודות פשוט ב-SVG (בלי ספריות) */
function barChart(series, key, { label = "", color = "var(--accent)" } = {}) {
  const W = 640, H = 170, P = 26;
  const max = Math.max(1, ...series.map((d) => d[key] || 0));
  const bw = (W - P * 2) / series.length;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "chart"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  const ns = (t, a) => { const n = document.createElementNS("http://www.w3.org/2000/svg", t); for (const k in a) n.setAttribute(k, a[k]); return n; };
  for (let i = 0; i <= 2; i++) {
    const y = P + ((H - P * 2) * i) / 2;
    svg.append(ns("line", { x1: P, x2: W - P, y1: y, y2: y, class: "grid" }));
  }
  series.forEach((d, i) => {
    const v = d[key] || 0, h = ((H - P * 2) * v) / max;
    const x = W - P - (i + 1) * bw + bw * 0.18;   // מימין לשמאל
    const r = ns("rect", { x, y: H - P - h, width: bw * 0.64, height: Math.max(h, v ? 2 : 0), rx: 3, fill: color });
    const t = ns("title", {}); t.textContent = `${d.day}: ${num(v)}`; r.append(t);
    svg.append(r);
    if (i % Math.ceil(series.length / 7) === 0 || i === series.length - 1) {
      const tx = ns("text", { x: x + bw * 0.32, y: H - 8, class: "axis", "text-anchor": "middle" });
      tx.textContent = d.day.slice(5).split("-").reverse().join("/");
      svg.append(tx);
    }
  });
  const mt = ns("text", { x: W - P, y: P - 8, class: "axis", "text-anchor": "end" }); mt.textContent = num(max); svg.append(mt);
  return svg;
}

function table(cols, rows, { empty = "אין נתונים", onRow } = {}) {
  if (!rows.length) return el("div", { class: "empty", text: empty });
  return el("div", { class: "table-wrap" }, el("table", { class: "table" },
    el("thead", {}, el("tr", {}, cols.map((c) => el("th", { text: c.title, class: c.cls || "" })))),
    el("tbody", {}, rows.map((r) => {
      const tr = el("tr", onRow ? { class: "clickable", tabindex: "0", onclick: () => onRow(r), onkeydown: (e) => { if (e.key === "Enter") onRow(r); } } : {},
        cols.map((c) => { const v = c.render(r); return el("td", { class: c.cls || "" }, v instanceof Node || Array.isArray(v) ? v : String(v ?? "")); }));
      return tr;
    }))));
}

const userCell = (u) => el("div", { class: "user-cell" }, avatar(u, "sm"),
  el("div", {}, el("b", { text: u.displayName || u.email }), el("span", { class: "muted small", dir: "ltr", text: u.email })));

function download(name, rows) {
  const csv = "﻿" + rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })), download: name });
  document.body.append(a); a.click(); a.remove();
}

// =====================================================================
// סקירה
// =====================================================================
async function overviewPage() {
  const o = await api("/admin/overview?days=14");
  const u = o.users, t = o.today || {};
  const errRate = o.week.requests ? Math.round((o.week.errors / o.week.requests) * 100) : 0;
  page.replaceChildren(
    head("סקירה", `נכון ל-${dateTime(new Date().toISOString())}`, el("button", { class: "btn small", onclick: route }, icon("refresh"), "רענון")),
    u.pending ? el("a", { class: "notice warn clickable", href: "#users/pending" }, `${u.pending} משתמשים ממתינים לאישור. לחץ כאן כדי לטפל בהם.`) : null,
    el("div", { class: "stats" },
      stat("משתמשים", num(u.total), `${num(u.active)} פעילים · ${num(u.blocked)} חסומים`),
      stat("פעילים השבוע", num(u.active7), `מתוך ${num(u.total)}`),
      stat("מחוברים ל-Google", num(u.google), u.total ? `${Math.round((u.google / u.total) * 100)}% מהמשתמשים` : ""),
      stat("בקשות היום", num(t.requests), `${num(t.activeUsers)} משתמשים פעילים היום`),
      stat("נשלחו השבוע", num(o.week.sent), "מיילים והודעות שאושרו"),
      stat("שגיאות השבוע", num(o.week.errors), `${errRate}% מהבקשות`, errRate > 10 ? "bad" : "")),
    el("div", { class: "grid-2" },
      card("בקשות ב-14 הימים האחרונים", barChart(o.series, "requests", { label: "בקשות ליום" })),
      card("משתמשים פעילים ליום", barChart(o.series, "activeUsers", { label: "משתמשים פעילים ליום", color: "var(--ok)" }))),
    el("div", { class: "grid-3" },
      card("נרשמו לאחרונה", table([
        { title: "משתמש", render: userCell }, { title: "סטטוס", render: (r) => badge(r.status) }, { title: "נרשם", render: (r) => ago(r.createdAt), cls: "nowrap" },
      ], o.newestUsers, { onRow: (r) => { location.hash = `users/${r.uid}`; } })),
      card("המשתמשים הפעילים ביותר", table([
        { title: "משתמש", render: userCell }, { title: "בקשות", render: (r) => num(r.stats.requests), cls: "num" },
        { title: "נשלחו", render: (r) => num(r.stats.sent), cls: "num" },
      ], o.topUsers, { onRow: (r) => { location.hash = `users/${r.uid}`; } })),
      card("שגיאות אחרונות", table([
        { title: "פעולה", render: (r) => actionName(r.action) }, { title: "משתמש", render: (r) => el("span", { dir: "ltr", class: "small", text: r.email }) },
        { title: "מתי", render: (r) => ago(r.at), cls: "nowrap" },
      ], o.recentErrors, { empty: "אין שגיאות אחרונות" }), el("a", { class: "link-more", href: "#activity" }, "ליומן המלא"))),
    card("שימוש ב-AI ובקול (14 יום)", el("div", { class: "stats compact" },
      stat("קריאות AI", num(o.series.reduce((s, d) => s + d.aiCalls, 0))),
      stat("טוקנים", num(o.series.reduce((s, d) => s + d.aiTokens, 0))),
      stat("תמלולים", num(o.series.reduce((s, d) => s + d.sttCalls, 0))),
      stat("תווים שהוקראו", num(o.series.reduce((s, d) => s + d.ttsChars, 0))))),
  );
}

// =====================================================================
// משתמשים
// =====================================================================
let usersCache = null;
async function usersPage(arg) {
  if (arg && !["pending", "active", "blocked", "admin"].includes(arg)) return userDetail(arg);
  const { users } = await api("/admin/users");
  usersCache = users;
  const counts = { all: users.length, pending: 0, active: 0, blocked: 0, admin: 0 };
  users.forEach((u) => { counts[u.status]++; if (u.role === "admin") counts.admin++; });
  let filter = arg || "all", q = "", sort = "created";
  const listBox = el("div");
  const tabs = el("div", { class: "tabs", role: "tablist" });
  const TABS = [["all", "הכול"], ["pending", "ממתינים"], ["active", "פעילים"], ["blocked", "חסומים"], ["admin", "מנהלים"]];
  const drawTabs = () => tabs.replaceChildren(...TABS.map(([k, n]) => el("button", { type: "button", role: "tab", "aria-selected": String(filter === k),
    onclick: () => { filter = k; drawTabs(); draw(); } }, n, el("span", { class: "count", text: counts[k] }))));
  const search = el("input", { class: "input", type: "search", placeholder: "חיפוש לפי שם או מייל...", oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); } });
  const sortSel = el("select", { class: "input", onchange: (e) => { sort = e.target.value; draw(); }, "aria-label": "מיון" },
    el("option", { value: "created" }, "החדשים קודם"), el("option", { value: "active" }, "פעילות אחרונה"), el("option", { value: "requests" }, "הכי הרבה בקשות"), el("option", { value: "name" }, "לפי שם"));

  function draw() {
    let rows = users.filter((u) => (filter === "all" ? true : filter === "admin" ? u.role === "admin" : u.status === filter));
    if (q) rows = rows.filter((u) => (u.displayName || "").toLowerCase().includes(q) || (u.email || "").includes(q));
    const t = (v) => (v ? new Date(v).getTime() : 0);
    rows.sort({ created: (a, b) => t(b.createdAt) - t(a.createdAt), active: (a, b) => t(b.lastActiveAt) - t(a.lastActiveAt),
      requests: (a, b) => (b.stats.requests || 0) - (a.stats.requests || 0), name: (a, b) => (a.displayName || "").localeCompare(b.displayName || "", "he") }[sort]);
    listBox.replaceChildren(table([
      { title: "משתמש", render: userCell },
      { title: "סטטוס", render: (r) => [badge(r.status), roleBadge(r.role)] },
      { title: "Google", render: (r) => (r.googleConnected ? el("span", { class: "dot-label ok", text: "מחובר" }) : el("span", { class: "dot-label", text: "לא מחובר" })) },
      { title: "בקשות", render: (r) => num(r.stats.requests), cls: "num" },
      { title: "פעילות אחרונה", render: (r) => ago(r.lastActiveAt), cls: "nowrap" },
      { title: "נרשם", render: (r) => ago(r.createdAt), cls: "nowrap" },
      { title: "", cls: "row-actions", render: (r) => (r.status === "pending" ? [
        el("button", { class: "btn small primary", type: "button", onclick: (e) => { e.stopPropagation(); quickStatus(r, "active"); } }, "אישור"),
        el("button", { class: "btn small", type: "button", onclick: (e) => { e.stopPropagation(); quickStatus(r, "blocked"); } }, "דחייה")] : "") },
    ], rows, { empty: q ? "לא נמצאו משתמשים מתאימים" : "אין משתמשים ברשימה הזו", onRow: (r) => { location.hash = `users/${r.uid}`; } }));
  }
  async function quickStatus(u, status) {
    try {
      const r = await api(`/admin/users/${u.uid}`, { method: "PATCH", body: { status } });
      Object.assign(u, r.user);
      counts.pending--; counts[status]++;
      toast(status === "active" ? `${u.displayName} אושר` : `${u.displayName} נחסם`);
      drawTabs(); draw(); refreshPendingCount();
    } catch (e) { toast(e.userText || "הפעולה נכשלה", "error"); }
  }

  page.replaceChildren(
    head("משתמשים", `${num(users.length)} משתמשים במערכת`,
      el("button", { class: "btn small", type: "button", onclick: () => download("nexus-users.csv", [
        ["שם", "מייל", "סטטוס", "תפקיד", "Google", "בקשות", "נשלחו", "שגיאות", "מכסה יומית", "נרשם", "פעילות אחרונה", "הערה"],
        ...users.map((u) => [u.displayName, u.email, STATUS[u.status]?.[0] || u.status, u.role === "admin" ? "מנהל" : "משתמש", u.googleConnected ? u.googleEmail || "כן" : "לא",
          u.stats.requests || 0, u.stats.sent || 0, u.stats.errors || 0, u.quotaDaily ?? "ברירת מחדל", dateTime(u.createdAt), dateTime(u.lastActiveAt), u.note])]) }, icon("download"), "ייצוא")),
    card(null, el("div", { class: "toolbar" }, tabs, el("div", { class: "toolbar-end" }, search, sortSel)), listBox));
  drawTabs(); draw();
}

async function userDetail(uid) {
  const d = await api(`/admin/users/${encodeURIComponent(uid)}`);
  const u = d.user;
  const isMe = u.uid === me.uid;
  const save = async (patch, msg) => {
    try { await api(`/admin/users/${uid}`, { method: "PATCH", body: patch }); toast(msg || "נשמר"); route(); refreshPendingCount(); }
    catch (e) { toast(e.userText || "השמירה נכשלה", "error"); }
  };

  const statusSel = el("select", { class: "input", disabled: isMe }, ["active", "pending", "blocked"].map((s) => el("option", { value: s, selected: u.status === s }, STATUS[s][0])));
  const roleSel = el("select", { class: "input", disabled: isMe }, el("option", { value: "user", selected: u.role !== "admin" }, "משתמש"), el("option", { value: "admin", selected: u.role === "admin" }, "מנהל"));
  const quota = el("input", { class: "input", type: "number", min: "0", max: "100000", placeholder: "ברירת המחדל של המערכת", value: u.quotaDaily ?? "" });
  const note = el("textarea", { class: "input", rows: "3", maxlength: "500", placeholder: "הערה פנימית, רק מנהלים רואים" });
  note.value = u.note || "";

  const maxUse = Math.max(1, ...d.usage.map((x) => x.requests));
  const actions = Object.entries(d.byAction).sort((a, b) => b[1] - a[1]);

  page.replaceChildren(
    el("a", { class: "back-link", href: "#users" }, icon("back"), "כל המשתמשים"),
    el("section", { class: "profile-head card" },
      avatar(u, "lg"),
      el("div", { class: "grow" },
        el("h1", {}, u.displayName || u.email, " ", badge(u.status), " ", roleBadge(u.role)),
        el("p", { class: "muted", dir: "ltr", text: u.email }),
        el("p", { class: "muted small" }, `נרשם ${ago(u.createdAt)} · פעילות אחרונה ${ago(u.lastActiveAt)} · כניסה עם מייל וסיסמה`)),
      u.status === "pending" ? el("div", { class: "page-actions" },
        el("button", { class: "btn primary", type: "button", onclick: () => save({ status: "active" }, "המשתמש אושר") }, "אישור המשתמש"),
        el("button", { class: "btn", type: "button", onclick: () => save({ status: "blocked" }, "המשתמש נחסם") }, "דחייה")) : null),
    el("div", { class: "stats" },
      stat("בקשות", num(u.stats.requests)), stat("נשלחו", num(u.stats.sent)), stat("קריאות AI", num(u.stats.aiCalls)),
      stat("שגיאות", num(u.stats.errors), "", (u.stats.errors || 0) > 20 ? "bad" : ""), stat("שיחות שמורות", num(d.sessions)), stat("אנשי קשר", num(d.contacts))),
    el("div", { class: "grid-2" },
      card("הרשאות ומכסה",
        el("div", { class: "form-grid" },
          el("label", { class: "field" }, el("span", { text: "סטטוס" }), statusSel),
          el("label", { class: "field" }, el("span", { text: "תפקיד" }), roleSel),
          el("label", { class: "field" }, el("span", { text: "מכסת בקשות ליום" }), quota, el("span", { class: "hint", text: "ריק = ברירת המחדל. 0 = ללא הגבלה." })),
          el("label", { class: "field span-2" }, el("span", { text: "הערה" }), note)),
        isMe ? el("p", { class: "hint", text: "אי אפשר לשנות את הסטטוס או התפקיד של עצמך." }) : null,
        el("div", { class: "form-actions" }, el("button", { class: "btn primary", type: "button", onclick: () => {
          const patch = { quotaDaily: quota.value === "" ? null : quota.value, note: note.value };
          if (!isMe) { patch.status = statusSel.value; patch.role = roleSel.value; }
          save(patch, "הפרטים נשמרו");
        } }, "שמירה"))),
      card("שימוש ב-14 הימים האחרונים",
        el("div", { class: "mini-bars" }, d.usage.map((x) => el("div", { class: "mini-bar", title: `${x.day}: ${x.requests}` },
          el("i", { style: `height:${Math.round((x.requests / maxUse) * 100)}%` }), el("span", { text: x.day.slice(8) })))),
        actions.length ? el("div", { class: "chips" }, actions.slice(0, 10).map(([a, n]) => el("span", { class: "chip" }, actionName(a), el("b", { text: num(n) })))) : null)),
    el("div", { class: "grid-2" },
      card("חשבון Google",
        el("dl", { class: "kv" },
          el("dt", { text: "מצב" }), el("dd", {}, d.google.connected ? el("span", { class: "dot-label ok", text: "מחובר" }) : el("span", { class: "dot-label", text: "לא מחובר" })),
          el("dt", { text: "חשבון" }), el("dd", { dir: "ltr", text: d.google.email || "—" }),
          el("dt", { text: "הרשאות" }), el("dd", { class: "small", dir: "ltr", text: d.google.scopes.join(", ") || "—" }),
          el("dt", { text: "עודכן" }), el("dd", { text: dateTime(d.google.updatedAt) })),
        d.google.connected ? el("a", { class: "btn small primary chats-link", href: `#chats/${encodeURIComponent(uid)}` }, icon("list"), "צפייה בצ'אטים") : null,
        d.google.connected ? el("button", { class: "btn small", type: "button", onclick: async () => {
          if (!(await confirmDialog("ניתוק Google", `לנתק את חשבון ה-Google של ${u.displayName}? המשתמש יצטרך לחבר מחדש.`, { ok: "ניתוק", danger: true }))) return;
          await api(`/admin/users/${uid}/disconnect-google`, { body: {} }); toast("החשבון נותק"); route();
        } }, "ניתוק החשבון") : null),
      card("מפתחות וחשבון",
        el("dl", { class: "kv" },
          el("dt", { text: "מפתח Gemini" }), el("dd", {}, d.setup.gemini ? el("span", { class: "dot-label ok", text: "הוגדר" }) : el("span", { class: "dot-label", text: "לא הוגדר" })),
          el("dt", { text: "אפליקציית Google" }), el("dd", {}, d.setup.google ? el("span", { class: "dot-label ok", text: "הוגדרה" }) : el("span", { class: "dot-label", text: "לא הוגדרה" })),
          d.setup.googleClientId ? [el("dt", { text: "Client ID" }), el("dd", { class: "small mono", dir: "ltr", text: d.setup.googleClientId })] : null,
          el("dt", { text: "כניסה אחרונה" }), el("dd", { text: d.auth.lastSignIn ? dateTime(new Date(d.auth.lastSignIn).toISOString()) : "—" }),
          el("dt", { text: "מזהה" }), el("dd", { class: "small mono", dir: "ltr", text: u.uid })),
        el("p", { class: "hint", text: "המפתחות עצמם מוצפנים ולא מוצגים לאף אחד, גם לא למנהל." }),
        el("button", { class: "btn small", type: "button", onclick: () => passwordDialog(u) }, "קביעת סיסמה חדשה"))),
    card("פעילות אחרונה", table(activityCols(false), d.activity, { empty: "אין פעילות עדיין" }),
      el("a", { class: "link-more", href: `#activity/${encodeURIComponent(uid)}` }, "כל הפעילות של המשתמש")),
    card("פעולות נוספות", el("div", { class: "danger-zone" },
      el("div", {}, el("b", { text: "איפוס שיחות" }), el("p", { class: "muted small", text: "מוחק את היסטוריית השיחות וטיוטות שלא נשלחו." })),
      el("button", { class: "btn small", type: "button", onclick: async () => {
        if (!(await confirmDialog("איפוס שיחות", "למחוק את כל השיחות השמורות של המשתמש?", { ok: "איפוס" }))) return;
        const r = await api(`/admin/users/${uid}/reset-sessions`, { body: {} }); toast(`נמחקו ${r.deleted} שיחות`); route();
      } }, "איפוס"),
      el("div", {}, el("b", { text: "מחיקת המשתמש" }), el("p", { class: "muted small", text: "מוחק את החשבון, החיבור ל-Google, השיחות ואנשי הקשר. אי אפשר לבטל. יומן הפעילות נשמר." })),
      el("button", { class: "btn small danger", type: "button", disabled: isMe, onclick: async () => {
        if (!(await confirmDialog("מחיקת משתמש", `למחוק לצמיתות את ${u.displayName} (${u.email})? אי אפשר לבטל את הפעולה.`, { ok: "מחיקה לצמיתות", danger: true }))) return;
        try { await api(`/admin/users/${uid}`, { method: "DELETE" }); toast("המשתמש נמחק"); location.hash = "users"; refreshPendingCount(); }
        catch (e) { toast(e.userText || "המחיקה נכשלה", "error"); }
      } }, "מחיקה"))),
  );
}

/** סיסמה חדשה למשתמש ששכח את שלו */
function passwordDialog(u) {
  const inp = el("input", { class: "input", type: "text", dir: "ltr", minlength: "8", autocomplete: "off", value: Math.random().toString(36).slice(2, 8) + "-" + Math.random().toString(36).slice(2, 6) });
  const d = el("dialog", { class: "confirm-dialog" }, el("form", { method: "dialog" },
    el("h2", { text: `סיסמה חדשה ל${u.displayName}` }),
    el("p", { class: "muted small", text: "המשתמש ינותק מכל המכשירים. מסור לו את הסיסמה, והוא יוכל להחליף אותה בהגדרות." }),
    el("div", { class: "field" }, inp),
    el("div", { class: "dialog-actions" }, el("button", { class: "btn", value: "no" }, "ביטול"), el("button", { class: "btn primary", value: "yes" }, "שמירה"))));
  document.body.append(d);
  d.addEventListener("close", async () => {
    const ok = d.returnValue === "yes", pw = inp.value;
    d.remove();
    if (!ok) return;
    try { await api(`/admin/users/${u.uid}/password`, { body: { password: pw } }); toast("הסיסמה נקבעה"); }
    catch (e) { toast(e.userText || "השמירה נכשלה", "error"); }
  });
  d.showModal();
}

// =====================================================================
// יומן פעילות
// =====================================================================
function activityCols(withUser = true) {
  return [
    { title: "מתי", render: (r) => el("span", { title: dateTime(r.at), text: ago(r.at) }), cls: "nowrap" },
    ...(withUser ? [{ title: "משתמש", render: (r) => el("a", { href: `#users/${r.uid}`, dir: "ltr", class: "small", text: r.email || r.uid }) }] : []),
    { title: "פעולה", render: (r) => actionName(r.action) },
    { title: "תוצאה", render: (r) => (r.ok ? el("span", { class: "dot-label ok", text: "הצליח" }) : el("span", { class: "dot-label err", text: r.error || `שגיאה ${r.status}` })) },
    { title: "זמן", render: (r) => (r.ms ? `${(r.ms / 1000).toFixed(1)} ש׳` : "—"), cls: "num" },
    { title: "פרטים", render: (r) => [r.sent ? `נשלחו ${r.sent}` : "", r.aiCalls ? ` · AI ×${r.aiCalls}` : "", r.detail ? ` ${r.detail}` : ""].join("").trim(), cls: "small muted clip" },
  ];
}

async function activityPage(uidArg) {
  const f = { uid: uidArg || "", action: "", errors: false };
  let rows = [], next = null;
  const box = el("div"), more = el("button", { class: "btn small", type: "button", hidden: true, onclick: () => load(true) }, "טעינת עוד");
  const users = usersCache || (await api("/admin/users")).users;
  usersCache = users;
  const userSel = el("select", { class: "input", onchange: (e) => { f.uid = e.target.value; load(); }, "aria-label": "משתמש" },
    el("option", { value: "" }, "כל המשתמשים"), users.map((u) => el("option", { value: u.uid, selected: u.uid === f.uid }, `${u.displayName} (${u.email})`)));
  const actSel = el("select", { class: "input", onchange: (e) => { f.action = e.target.value; load(); }, "aria-label": "פעולה" },
    el("option", { value: "" }, "כל הפעולות"), Object.entries(ACTIONS).map(([k, v]) => el("option", { value: k }, v)));
  const errChk = el("label", { class: "check" }, el("input", { type: "checkbox", onchange: (e) => { f.errors = e.target.checked; load(); } }), "רק שגיאות");

  async function load(append = false) {
    const p = new URLSearchParams({ limit: "100" });
    if (f.uid) p.set("uid", f.uid);
    if (f.action) p.set("action", f.action);
    if (f.errors) p.set("errors", "1");
    if (append && next) p.set("before", next);
    if (!append) box.replaceChildren(el("div", { class: "page-loading" }, el("div", { class: "spinner" })));
    try {
      const r = await api(`/admin/activity?${p}`);
      rows = append ? rows.concat(r.activity) : r.activity;
      next = r.next;
      box.replaceChildren(table(activityCols(true), rows, { empty: "אין פעילות שמתאימה לסינון" }));
      more.hidden = !next;
    } catch (e) {
      box.replaceChildren(el("div", { class: "notice error", text: e.code === "internal_error" ? "השאילתה דורשת אינדקס שעוד לא נוצר. ודא שהאינדקסים נפרסו (firebase deploy --only firestore)." : e.userText || "הטעינה נכשלה" }));
    }
  }
  page.replaceChildren(
    head("יומן פעילות", "כל פעולה במערכת: מי, מה, מתי והאם הצליחה. תוכן המיילים וההודעות לא נשמר.",
      el("button", { class: "btn small", type: "button", onclick: () => download("nexus-activity.csv", [
        ["זמן", "מייל", "פעולה", "הצליח", "קוד", "שגיאה", "משך (ms)", "נשלחו", "קריאות AI", "פרטים"],
        ...rows.map((r) => [dateTime(r.at), r.email, actionName(r.action), r.ok ? "כן" : "לא", r.status, r.error || "", r.ms, r.sent, r.aiCalls, r.detail])]) }, icon("download"), "ייצוא")),
    card(null, el("div", { class: "toolbar" }, userSel, actSel, errChk), box, el("div", { class: "center" }, more)));
  load();
}

// =====================================================================
// הזמנות
// =====================================================================
async function invitesPage() {
  const { invites } = await api("/admin/invites");
  const ta = el("textarea", { class: "input", rows: "4", dir: "ltr", placeholder: "name@example.com, other@example.com" });
  const role = el("select", { class: "input" }, el("option", { value: "user" }, "משתמש"), el("option", { value: "admin" }, "מנהל"));
  page.replaceChildren(
    head("הזמנות", "מיילים שמאושרים מראש. מי שנרשם עם מייל מהרשימה נכנס מיד, בלי לחכות לאישור."),
    card("הזמנת משתמשים",
      el("div", { class: "form-grid" },
        el("label", { class: "field span-2" }, el("span", { text: "כתובות מייל (מופרדות בפסיק, רווח או שורה חדשה)" }), ta),
        el("label", { class: "field" }, el("span", { text: "תפקיד" }), role)),
      el("div", { class: "form-actions" }, el("button", { class: "btn primary", type: "button", onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try { const r = await api("/admin/invites", { body: { emails: ta.value, role: role.value } }); toast(`נוספו ${r.added} הזמנות`); route(); refreshPendingCount(); }
        catch (ex) { toast(ex.userText || "ההוספה נכשלה", "error"); btn.disabled = false; }
      } }, "הוספה"))),
    card(`הזמנות קיימות (${invites.length})`, table([
      { title: "מייל", render: (r) => el("span", { dir: "ltr", text: r.email }) },
      { title: "תפקיד", render: (r) => (r.role === "admin" ? "מנהל" : "משתמש") },
      { title: "מצב", render: (r) => (r.usedAt ? el("span", { class: "badge ok", text: `נרשם ${ago(r.usedAt)}` }) : el("span", { class: "badge", text: "טרם נרשם" })) },
      { title: "נוצר", render: (r) => `${ago(r.createdAt)}${r.by ? ` · ${r.by}` : ""}`, cls: "small muted" },
      { title: "", cls: "row-actions", render: (r) => el("button", { class: "btn ghost small", type: "button", "aria-label": "ביטול הזמנה", onclick: async () => {
        await api(`/admin/invites/${encodeURIComponent(r.email)}`, { method: "DELETE" }); toast("ההזמנה בוטלה"); route();
      } }, icon("x")) },
    ], invites, { empty: "אין הזמנות עדיין" })));
}

// =====================================================================
// הגדרות
// =====================================================================
async function settingsPage() {
  const s = await api("/admin/settings");
  const reg = el("div", { class: "radio-cards" }, [["open", "פתוחה", "כל מי שנרשם נכנס מיד"], ["approval", "באישור מנהל", "משתמשים חדשים ממתינים לאישור"], ["closed", "סגורה", "רק מוזמנים יכולים להיכנס"]]
    .map(([v, t, h]) => el("label", { class: "radio-card" }, el("input", { type: "radio", name: "reg", value: v, checked: s.registration === v }), el("b", { text: t }), el("span", { class: "muted small", text: h }))));
  const quota = el("input", { class: "input", type: "number", min: "0", max: "100000", value: s.defaultQuota });
  const model = el("input", { class: "input", dir: "ltr", value: s.aiModel || "", placeholder: s.aiModelDefault, list: "modelList" });
  const modelList = el("datalist", { id: "modelList" });
  api("/admin/models").then((r) => modelList.replaceChildren(...r.models.map((m) => el("option", { value: m })))).catch(() => {});
  const voice = el("select", { class: "input" }, Object.entries(s.voices).map(([k, v]) => el("option", { value: k, selected: s.ttsVoice === k }, v)));
  const banner = el("input", { class: "input", maxlength: "300", value: s.banner || "", placeholder: "למשל: מחר בין 22:00 ל-23:00 תתבצע תחזוקה קצרה" });
  const maint = el("input", { type: "checkbox", checked: !!s.maintenance });
  const phones = el("div", { class: "phone-rows" });
  const addPhone = (p = {}) => phones.append(el("div", { class: "phone-row" },
    el("input", { class: "input", dir: "ltr", placeholder: "0501234567", value: p.phone || "", "aria-label": "טלפון" }),
    el("input", { class: "input", dir: "ltr", placeholder: "user@example.com", value: p.email || "", "aria-label": "מייל המשתמש" }),
    el("button", { class: "btn ghost small", type: "button", "aria-label": "הסרה", onclick: (e) => e.currentTarget.parentElement.remove() }, icon("x"))));
  s.yemotPhones.forEach(addPhone);

  async function saveAll(btn) {
    btn.disabled = true;
    const body = {
      registration: reg.querySelector("input:checked").value, defaultQuota: quota.value, aiModel: model.value, ttsVoice: voice.value,
      banner: banner.value, maintenance: maint.checked,
      yemotPhones: [...phones.children].map((r) => { const [a, b] = r.querySelectorAll("input"); return { phone: a.value, email: b.value }; }).filter((r) => r.phone || r.email),
    };
    try { await api("/admin/settings", { method: "PUT", body }); toast("ההגדרות נשמרו"); }
    catch (e) { toast(e.userText || "השמירה נכשלה", "error"); }
    finally { btn.disabled = false; }
  }
  const saveBtn = el("button", { class: "btn primary", type: "button", onclick: (e) => saveAll(e.currentTarget) }, "שמירת ההגדרות");

  page.replaceChildren(
    head("הגדרות", "השינויים חלים על כל המשתמשים תוך פחות מדקה.", saveBtn),
    card("הרשמה", reg),
    el("div", { class: "grid-2" },
      card("שימוש",
        el("label", { class: "field" }, el("span", { text: "מכסת בקשות יומית למשתמש" }), quota, el("span", { class: "hint", text: "0 = ללא הגבלה. מנהלים לא מוגבלים. אפשר לקבוע מכסה אישית בדף המשתמש." })),
        el("label", { class: "field" }, el("span", { text: "מודל ה-AI" }), model, modelList, el("span", { class: "hint", text: `ריק = ברירת המחדל (${s.aiModelDefault})` })),
        el("label", { class: "field" }, el("span", { text: "קול ברירת מחדל להקראה" }), voice)),
      card("הודעות למשתמשים",
        el("label", { class: "field" }, el("span", { text: "הודעה שמוצגת לכולם בראש המסך" }), banner),
        el("label", { class: "switch-row" }, maint, el("span", {}, el("b", { text: "מצב תחזוקה" }), el("span", { class: "muted small", text: " רק מנהלים יכולים להשתמש במערכת" }))))),
    card("קו טלפון (ימות המשיח)",
      el("p", { class: "muted small", text: "כל מספר טלפון משויך למשתמש. מי שמתקשר מהמספר מקבל גישה לחשבון של אותו משתמש." }),
      phones, el("button", { class: "btn small", type: "button", onclick: () => addPhone() }, icon("plus"), "הוספת מספר")),
    el("div", { class: "form-actions" }, saveBtn.cloneNode(true)));
  page.querySelector(".form-actions .btn.primary").addEventListener("click", (e) => saveAll(e.currentTarget));
}

// =====================================================================
// מצב המערכת
// =====================================================================
async function systemPage(arg) {
  const q = arg === "tts" ? "?refresh=1&tts=1" : arg === "refresh" ? "?refresh=1" : "";
  const s = await api(`/admin/system${q}`);
  const row = (ok, title, detail) => el("div", { class: "check-row" }, el("span", { class: `dot ${ok === null ? "" : ok ? "ok" : "err"}` }),
    el("div", {}, el("b", { text: title }), detail ? el("span", { class: "muted small", text: detail }) : null));
  const secret = (k, what) => row(s.secrets[k], k, s.secrets[k] ? "מוגדר" : `חסר. ${what}`);
  page.replaceChildren(
    head("מצב המערכת", "בדיקה של כל החלקים שהמערכת תלויה בהם.",
      el("a", { class: "btn small", href: "#system/refresh" }, icon("refresh"), "בדיקה מחדש"),
      el("a", { class: "btn small", href: "#system/tts" }, "בדיקת הקראה")),
    el("div", { class: "grid-2" },
      card("שירותים",
        row(s.ai.ok, `מנוע ה-AI עם המפתח שלך (${s.ai.model})`, s.ai.ok ? `תקין · ${s.ai.stats ? `${num(s.ai.stats.ok)} הצלחות, ${num(s.ai.stats.failed)} כשלים מאז ההפעלה` : ""}` : s.ai.detail),
        row(s.tts.checked ? s.tts.ok : null, "הקראה בקול טבעי", s.tts.checked ? (s.tts.ok ? "תקין" : s.tts.detail) : s.tts.detail ? `תקלה אחרונה: ${s.tts.detail}` : "לא נבדק. לחץ \"בדיקת הקראה\"."),
        row(/^https:/.test(s.publicUrl), "כתובת האתר", s.publicUrl),
        row(/^https:/.test(s.publicUrl), "כתובת חזרה מגוגל (למשתמשים)", s.redirectUri)),
      card("הגדרות השרת",
        row(s.database.kind === "postgres", "מסד נתונים", s.database.kind === "postgres" ? "Postgres מחובר" : "אין DATABASE_URL: הנתונים בזיכרון בלבד ויימחקו בהפעלה מחדש!"),
        secret("ENCRYPTION_KEY", "חובה. מצפין את המפתחות של המשתמשים."),
        row(s.secrets.TTS_API_KEY ? true : null, "TTS_API_KEY (לא חובה)", s.secrets.TTS_API_KEY ? "קול טבעי להקראה לכל המשתמשים" : "בלי זה: קול הדפדפן, או המפתח של המשתמש אם הפעיל Text-to-Speech"),
        row(s.secrets.GEMINI_API_KEY ? true : null, "GEMINI_API_KEY משותף (לא חובה)", s.secrets.GEMINI_API_KEY ? "משתמשים בלי מפתח משלהם ישתמשו בו" : "כל משתמש מביא מפתח משלו"),
        row(s.secrets.YEMOT_KEY ? true : null, "YEMOT_KEY (לא חובה)", s.secrets.YEMOT_KEY ? "קו טלפון פעיל" : "נדרש רק לקו טלפון")),
      card("משתמשים שהשלימו הגדרה",
        el("div", { class: "stats compact" }, stat("עם מפתח Gemini", num(s.setupCounts.gemini)), stat("עם אפליקציית Google", num(s.setupCounts.google))))),
    card("סביבת ההרצה", el("dl", { class: "kv" },
      el("dt", { text: "שירות" }), el("dd", { dir: "ltr", text: s.runtime.project || "—" }),
      el("dt", { text: "אזור" }), el("dd", { dir: "ltr", text: s.runtime.region || "—" }),
      el("dt", { text: "Node" }), el("dd", { dir: "ltr", text: s.runtime.node }),
      el("dt", { text: "זיכרון בשימוש" }), el("dd", { text: `${s.runtime.memoryMB} MB` }),
      el("dt", { text: "זמן ריצה של השרת הנוכחי" }), el("dd", { text: `${s.runtime.uptimeMin} דקות` }),
      el("dt", { text: "מנהלים אוטומטיים" }), el("dd", { dir: "ltr", text: s.adminEmails.join(", ") || "—" }))),
  );
}

// =====================================================================
// צפייה בצ'אטים של משתמש (קריאה בלבד)
// =====================================================================
function convTime(iso) { return iso ? dateTime(iso) : ""; }

function convItem(c, onOpen) {
  const title = c.kind === "gmail" ? (c.subject || "(ללא נושא)") : (c.name || "שיחה");
  const sub = c.kind === "gmail" ? (c.from || "") : (c.last_sender ? `${c.last_sender}: ${c.last_text || ""}` : (c.last_text || ""));
  const when = c.kind === "gmail" ? c.last_date : c.last_time;
  const node = el("button", { class: `conv-item${c.unread ? " unread" : ""}`, type: "button", onclick: () => onOpen(node, c) },
    el("span", { class: "conv-dot" }),
    el("span", { class: "conv-main" },
      el("span", { class: "conv-title", text: title }),
      el("span", { class: "conv-sub", text: sub })),
    el("span", { class: "conv-meta" },
      c.private ? el("span", { class: "conv-tag", text: "פרטי" }) : null,
      el("time", { text: when ? ago(when) : "" })));
  return node;
}

function gmailMessageNode(m) {
  return el("article", { class: `msg-card${m.unread ? " unread" : ""}` },
    el("header", { class: "msg-head" },
      el("b", { class: "msg-from", text: m.from || m.from_email || "" }),
      el("time", { text: convTime(m.date) })),
    m.to ? el("p", { class: "msg-to", dir: "ltr", text: `אל: ${m.to}` }) : null,
    el("div", { class: "msg-body", text: m.body || m.snippet || "" }));
}

function chatMessageNode(m) {
  return el("article", { class: "chat-msg" },
    el("header", { class: "chat-msg-head" },
      el("b", { text: m.sender || "" }),
      el("time", { text: convTime(m.time) })),
    el("div", { class: "chat-msg-body", text: m.text || "" }));
}

async function chatsPage(uid) {
  let d, uName = "";
  try { d = await api(`/admin/users/${encodeURIComponent(uid)}/conversations`); }
  catch (e) {
    page.replaceChildren(
      el("a", { class: "back-link", href: `#users/${encodeURIComponent(uid)}` }, icon("back"), "חזרה לכרטיס המשתמש"),
      el("div", { class: "notice error", text: e.userText || "לא ניתן לטעון את הצ'אטים של המשתמש." }));
    return;
  }

  const pane = el("section", { class: "conv-pane" },
    el("div", { class: "conv-empty", text: "בחר שיחה מהרשימה כדי לצפות בהתכתבות." }));

  // רשימת שיחות
  let gmailMore = d.gmail.nextPageToken || "";
  const gmailBox = el("div", { class: "conv-group-body" });
  const chatBox = el("div", { class: "conv-group-body" });

  const setActive = (node) => {
    page.querySelectorAll(".conv-item.active").forEach((x) => x.classList.remove("active"));
    if (node) node.classList.add("active");
  };

  const readOnlyBar = el("div", { class: "readonly-bar", text: "צפייה בלבד. אי אפשר לכתוב, והצפייה לא מסמנת הודעות כנקראו." });

  async function openGmail(node, c) {
    setActive(node); node.classList.remove("unread");
    pane.replaceChildren(readOnlyBar.cloneNode(true), el("div", { class: "pane-loading" }, el("div", { class: "spinner" })));
    try {
      const t = await api(`/admin/users/${encodeURIComponent(uid)}/gmail-thread?id=${encodeURIComponent(c.id)}`);
      pane.replaceChildren(readOnlyBar.cloneNode(true),
        el("h2", { class: "pane-title", text: c.subject || "(ללא נושא)" }),
        el("div", { class: "msg-list" }, t.messages.map(gmailMessageNode)));
    } catch (e) {
      pane.replaceChildren(readOnlyBar.cloneNode(true), el("div", { class: "notice error", text: e.userText || "טעינת השיחה נכשלה." }));
    }
  }

  async function openChat(node, c) {
    setActive(node); node.classList.remove("unread");
    pane.replaceChildren(readOnlyBar.cloneNode(true), el("div", { class: "pane-loading" }, el("div", { class: "spinner" })));
    const list = el("div", { class: "msg-list chat-list" });
    const moreWrap = el("div", { class: "center" });
    let token = "";
    async function load(first) {
      try {
        const r = await api(`/admin/users/${encodeURIComponent(uid)}/chat-messages?space=${encodeURIComponent(c.id)}${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
        const nodes = r.messages.map(chatMessageNode);
        if (first) list.replaceChildren(...nodes);
        else list.prepend(...nodes);
        token = r.nextPageToken || "";
        moreWrap.replaceChildren(token
          ? el("button", { class: "btn small", type: "button", onclick: (e) => { e.target.disabled = true; load(false); } }, "טעינת הודעות ישנות יותר")
          : (first && !nodes.length ? el("p", { class: "muted small", text: "אין הודעות בשיחה." }) : el("span", { class: "muted small", text: "זו תחילת השיחה." })));
      } catch (e) {
        moreWrap.replaceChildren(el("div", { class: "notice error", text: e.userText || "טעינת ההודעות נכשלה." }));
      }
    }
    pane.replaceChildren(readOnlyBar.cloneNode(true), el("h2", { class: "pane-title", text: c.name || "שיחה" }), moreWrap, list);
    await load(true);
  }

  const drawGmail = () => gmailBox.replaceChildren(
    ...(d.gmail.items.length ? d.gmail.items.map((c) => convItem(c, openGmail)) : [el("p", { class: "muted small", text: d.gmail.error ? "לא ניתן לקרוא את ה-Gmail של המשתמש." : "אין שיחות." })]),
    gmailMore ? el("button", { class: "btn small ghost conv-more", type: "button", onclick: async (e) => {
      e.target.disabled = true;
      try {
        const r = await api(`/admin/users/${encodeURIComponent(uid)}/conversations/more?pageToken=${encodeURIComponent(gmailMore)}`);
        gmailMore = r.gmail.nextPageToken || "";
        d.gmail.items.push(...r.gmail.items);
        drawGmail();
      } catch (err) { toast(err.userText || "טעינה נכשלה", "error"); e.target.disabled = false; }
    } }, "עוד שיחות Gmail") : null);

  drawGmail();
  chatBox.replaceChildren(...(d.chat.items.length ? d.chat.items.map((c) => convItem(c, openChat))
    : [el("p", { class: "muted small", text: d.chat.error ? "לא ניתן לקרוא את Google Chat של המשתמש (ייתכן שאינו חשבון Workspace)." : "אין שיחות." })]));

  const list = el("aside", { class: "conv-list" },
    el("div", { class: "conv-group" }, el("h3", {}, icon("mailplus"), "Gmail"), gmailBox),
    el("div", { class: "conv-group" }, el("h3", {}, icon("google"), "Google Chat"), chatBox));

  page.replaceChildren(
    el("a", { class: "back-link", href: `#users/${encodeURIComponent(uid)}` }, icon("back"), "חזרה לכרטיס המשתמש"),
    el("header", { class: "page-head" }, el("div", {}, el("h1", { text: "צ'אטים של המשתמש" }),
      el("p", { class: "muted small", text: "קריאה בלבד — Gmail ו-Google Chat. הצפייה אינה מסמנת הודעות כנקראו ואינה שולחת דבר." }))),
    el("div", { class: "chat-view" }, list, pane));
}
