// NEXUS VOICE - האפליקציה: התחברות, שיחה חופשית, תפריט מודרך, קול (הקראה והקלטה) ומצב שיחה.
import {
  $, store, api, ApiError, onUser, signOut, signInEmail, signUpEmail, changePassword, authErrorText,
  paintLogos, el, icon, initials, toast, confirmDialog,
} from "./core.js";

paintLogos();

// =====================================================================
// מסכים
// =====================================================================
const SCREENS = ["loading", "login", "pending", "setup", "app"];
function show(name) {
  for (const s of SCREENS) $(`screen-${s}`).hidden = s !== name;
  document.body.dataset.screen = name;
}

let me = null;          // המשתמש מהשרת (/me)
let meInfo = {};        // banner, maintenance, googleConfigured
let started = false;    // האפליקציה כבר אותחלה

onUser(async (fbUser) => {
  if (!fbUser) { me = null; started = false; stopAll(); show("login"); return; }
  show("loading");
  await loadMe();
});

async function loadMe() {
  try {
    const r = await api("/me");
    me = r.user; meInfo = r;
  } catch (e) {
    if (e.status === 401) { await signOut(); return; }
    show("login");
    $("loginError").textContent = "השרת לא זמין כרגע. נסה לרענן בעוד רגע.";
    return;
  }
  if (me.status !== "active") return showPending();
  if (new URLSearchParams(location.search).get("next") === "admin" && me.role === "admin") { location.href = "/admin"; return; }
  if (meInfo.maintenance && me.role !== "admin") {
    return showPending("המערכת בתחזוקה", "אנחנו משפרים כמה דברים. אפשר לחזור בעוד זמן קצר.");
  }
  if (!setupComplete() && store.get("nexus.skipSetup") !== me.uid) return showSetup();
  startApp();
}

function showPending(title, text) {
  $("pendingEmail").textContent = me ? me.email : "";
  if (title) { $("pendingTitle").textContent = title; $("pendingText").textContent = text; }
  else if (me.status === "blocked") {
    $("pendingTitle").textContent = "אין גישה כרגע";
    $("pendingText").textContent = me.statusReason === "registration_closed"
      ? "ההרשמה למערכת סגורה כרגע. אפשר לפנות למנהל המערכת כדי לקבל גישה."
      : "החשבון הזה הושעה. לפרטים אפשר לפנות למנהל המערכת.";
  } else {
    $("pendingTitle").textContent = "הבקשה התקבלה";
    $("pendingText").textContent = "החשבון שלך ממתין לאישור מנהל המערכת. כשהוא יאושר, אפשר יהיה להיכנס מכאן.";
  }
  show("pending");
}
$("pendingRetry").addEventListener("click", () => { show("loading"); loadMe(); });
$("pendingLogout").addEventListener("click", (e) => { e.preventDefault(); signOut(); });

// =====================================================================
// אשף ההגדרה: מפתח Gemini, אפליקציית Google, חיבור החשבון
// =====================================================================
const hasGemini = () => !!(meInfo.setup && (meInfo.setup.gemini || meInfo.setup.sharedGemini));
const hasGoogleApp = () => !!(meInfo.setup && (meInfo.setup.google || meInfo.setup.sharedGoogle));
const setupComplete = () => hasGemini() && hasGoogleApp() && me.googleConnected;

function showSetup() {
  const st = meInfo.setup || {};
  $("redirectUri").textContent = st.redirectUri || "";
  $("geminiDone").hidden = !hasGemini();
  $("geminiDone").textContent = st.gemini ? `הוגדר (${st.geminiHint})` : st.sharedGemini ? "המערכת מספקת מפתח" : "הוגדר";
  $("geminiKey").value = "";
  $("geminiKey").placeholder = st.gemini ? `${st.geminiHint} (אפשר להדביק מפתח חדש)` : "AIza...";
  $("googleAppDone").hidden = !hasGoogleApp();
  $("clientId").value = st.googleClientId || "";
  $("clientSecret").value = "";
  $("clientSecret").placeholder = st.googleSecret ? `${st.googleSecretHint} (אפשר להדביק חדש)` : "GOCSPX-...";
  $("connectDone").hidden = !me.googleConnected;
  $("connectDone").textContent = me.googleConnected ? `מחובר: ${me.googleEmail || ""}` : "";
  $("connectGoogle").disabled = !hasGoogleApp();
  // השלב הפתוח: הראשון שעוד לא הושלם
  const steps = [["stepGemini", hasGemini()], ["stepGoogle", hasGoogleApp()], ["stepConnect", !!me.googleConnected]];
  const openIdx = steps.findIndex(([, done]) => !done);
  steps.forEach(([id, done], i) => {
    const li = $(id);
    li.classList.toggle("done", done);
    li.classList.toggle("open", i === openIdx);
  });
  $("setupFinish").hidden = !setupComplete();
  $("setupLater").hidden = setupComplete();
  ["geminiError", "googleAppError", "connectError"].forEach((id) => { $(id).textContent = ""; });
  show("setup");
}
document.querySelectorAll(".wstep-head").forEach((h) => h.addEventListener("click", () => {
  const li = h.parentElement;
  const open = !li.classList.contains("open");
  document.querySelectorAll(".wstep").forEach((x) => x.classList.remove("open"));
  li.classList.toggle("open", open);
}));

async function saveSetup(body, errId, btn) {
  $(errId).textContent = "";
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = "בודק...";
  try {
    const r = await api("/setup", { method: "PUT", body });
    meInfo.setup = { ...meInfo.setup, ...r };
    toast("נשמר");
    showSetup();
    if (started) refreshStatus();
  } catch (e) {
    $(errId).textContent = e.userText || "השמירה נכשלה. נסה שוב.";
  } finally { btn.disabled = false; btn.textContent = label; }
}
$("saveGemini").addEventListener("click", (e) => {
  const v = $("geminiKey").value.trim();
  if (!v) { $("geminiError").textContent = "הדבק את המפתח בשדה."; return; }
  saveSetup({ geminiKey: v }, "geminiError", e.currentTarget);
});
$("saveGoogleApp").addEventListener("click", (e) => {
  const id = $("clientId").value.trim(), sec = $("clientSecret").value.trim();
  if (!id) { $("googleAppError").textContent = "הדבק את ה-Client ID."; return; }
  if (!sec && !(meInfo.setup && meInfo.setup.googleSecret)) { $("googleAppError").textContent = "הדבק את ה-Client Secret."; return; }
  saveSetup(sec ? { googleClientId: id, googleClientSecret: sec } : { googleClientId: id }, "googleAppError", e.currentTarget);
});
$("copyRedirect").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("redirectUri").textContent); toast("הכתובת הועתקה"); }
  catch { toast("לא הצלחתי להעתיק. סמן את הכתובת והעתק ידנית.", "error"); }
});
$("connectGoogle").addEventListener("click", () => connectGoogle());
$("setupLater").addEventListener("click", (e) => { e.preventDefault(); store.set("nexus.skipSetup", me.uid); startApp(); });
$("setupFinish").addEventListener("click", () => startApp());

/** חיבור Gmail + Chat: נפתח בחלון חדש, וכשחוזרים לחלון - בודקים שוב */
async function connectGoogle() {
  const w = window.open("", "_blank");
  try {
    const { url } = await api("/auth/google/url");
    if (w) w.location.href = url; else location.href = url;
    const onFocus = () => {
      window.removeEventListener("focus", onFocus);
      setTimeout(async () => {
        try { const r = await api("/me"); me = r.user; meInfo = r; } catch { return; }
        if (document.body.dataset.screen === "setup") showSetup(); else refreshStatus();
        if (me.googleConnected) toast("חשבון Google מחובר");
      }, 400);
    };
    window.addEventListener("focus", onFocus);
  } catch (e) {
    if (w) w.close();
    const msg = e.userText || "לא הצלחתי להתחיל את החיבור לגוגל.";
    if (document.body.dataset.screen === "setup") $("connectError").textContent = msg; else toast(msg, "error");
  }
}

// ---------- כניסה ----------
let signupMode = false;
function setSignup(on) {
  signupMode = on;
  $("nameField").hidden = !on;
  $("loginTitle").textContent = on ? "יצירת חשבון" : "שלום, ברוכים הבאים";
  $("emailSubmit").textContent = on ? "הרשמה" : "כניסה";
  $("toggleSignup").textContent = on ? "כבר יש לך חשבון? כניסה" : "אין לך חשבון? הרשמה";
  $("loginPass").autocomplete = on ? "new-password" : "current-password";
  $("passHint").hidden = !on;
  $("loginError").textContent = "";
}
$("toggleSignup").addEventListener("click", () => setSignup(!signupMode));
$("emailForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("loginEmail").value.trim(), pass = $("loginPass").value, name = $("loginName").value.trim();
  const err = $("loginError"); err.textContent = "";
  if (signupMode && !name) { err.textContent = "נא להקליד שם."; return; }
  const btn = $("emailSubmit"); btn.disabled = true;
  try {
    if (signupMode) await signUpEmail(email, pass, name); else await signInEmail(email, pass);
  } catch (ex) { err.textContent = authErrorText(ex); } finally { btn.disabled = false; }
});
$("forgotPass").addEventListener("click", () => {
  $("loginError").textContent = "כדי לאפס סיסמה, פנה למנהל המערכת. הוא יכול לקבוע לך סיסמה חדשה מממשק הניהול.";
});

// =====================================================================
// האפליקציה
// =====================================================================
let sessionId = null;
let busy = false, listening = false, voiceTurn = false, transcribing = false;
const messagesEl = $("messages"), chatEl = $("chat"), input = $("messageInput");
const sendBtn = $("sendButton"), micBtn = $("mic"), stateText = $("stateText");
const DEFAULT_PH = "כתוב או דבר עם NEXUS...";
let statusTimer = null;

function startApp() {
  show("app");
  const name = me.displayName || me.email;
  $("userName").textContent = name.split(" ")[0];
  $("menuName").textContent = name;
  $("menuEmail").textContent = me.email;
  const av = $("userAvatar");
  av.textContent = "";
  if (me.photoURL) av.append(el("img", { src: me.photoURL, alt: "", referrerpolicy: "no-referrer" }));
  else av.textContent = initials(me.displayName, me.email);
  $("adminLink").hidden = me.role !== "admin";
  $("greeting").textContent = greetingText() + ", " + name.split(" ")[0];
  setBanner(meInfo.banner);
  if (started) { refreshStatus(); return; }
  started = true;
  sessionId = store.get(`nexus.session.${me.uid}`);
  setMode(store.get("nexus.mode") || "ai", { silent: true });
  refreshCallUi();
  refreshStatus();
  clearInterval(statusTimer);
  statusTimer = setInterval(refreshStatus, 120000);
  loadHistory();
}

function greetingText() {
  const h = new Date().getHours();
  if (h < 5) return "לילה טוב";
  if (h < 12) return "בוקר טוב";
  if (h < 17) return "צהריים טובים";
  if (h < 21) return "ערב טוב";
  return "לילה טוב";
}

function setBanner(text) {
  $("bannerWrap").hidden = !text;
  $("banner").textContent = text || "";
}

function stopAll() {
  stopSpeaking(); stopLive();
  clearInterval(statusTimer);
  if (recState) recStop(false);
}

// ---------- תפריט משתמש וצד ----------
const userMenu = $("userMenu"), userChip = $("userChip");
function toggleUserMenu(open) {
  userMenu.hidden = !open;
  userChip.setAttribute("aria-expanded", String(open));
}
userChip.addEventListener("click", (e) => { e.stopPropagation(); toggleUserMenu(userMenu.hidden); });
document.addEventListener("click", (e) => { if (!userMenu.hidden && !userMenu.contains(e.target)) toggleUserMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { toggleUserMenu(false); toggleSide(false); } });
$("signOut").addEventListener("click", async () => { stopAll(); await signOut(); });
$("openSettings").addEventListener("click", () => { toggleUserMenu(false); openSettings(); });

function toggleSide(open) {
  $("side").classList.toggle("open", open);
  $("scrim").hidden = !open;
}
$("menuBtn").addEventListener("click", () => toggleSide(!$("side").classList.contains("open")));
$("scrim").addEventListener("click", () => toggleSide(false));

// ---------- מצב עבודה ----------
let appMode = "ai";
function setMode(mode, { silent = false } = {}) {
  appMode = mode === "guided" ? "guided" : "ai";
  store.set("nexus.mode", appMode);
  document.querySelectorAll(".mode-switch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === appMode)));
  $("modeHint").textContent = appMode === "ai"
    ? "מדברים במילים שלך: \"מה חדש במייל?\", \"תכתוב לדני שאני מאחר\"."
    : "בוחרים צעד אחר צעד מתוך כפתורים. אפשר גם לומר את מספר האפשרות.";
  if (!silent) guideRoot();
}
document.querySelectorAll(".mode-switch button").forEach((b) => b.addEventListener("click", () => { setMode(b.dataset.mode); toggleSide(false); }));

document.querySelectorAll("[data-quick]").forEach((b) => b.addEventListener("click", () => {
  toggleSide(false);
  stopSpeaking(); stopLive(); pendingInput = null; input.placeholder = DEFAULT_PH;
  ({
    mailUnread: () => mailUnread("general"),
    chatUnread: () => chatConverse(null),
    mailSend, chatSend: () => chatScope(chatSend), mailSearch, addContact,
  })[b.dataset.quick]();
}));

$("examples").addEventListener("click", (e) => {
  const b = e.target.closest("[data-say]");
  if (b) send(b.dataset.say);
});

$("sideConnect").addEventListener("click", () => { toggleSide(false); showSetup(); });

// ---------- מצב מערכת ----------
function setConn(dot, textEl, cls, text) { $(dot).className = "dot " + cls; $(textEl).textContent = text; }
async function refreshStatus() {
  try {
    const s = await api("/status");
    setConn("aiDot", "aiText", s.ai.ok ? "ok" : "warn", s.ai.ok ? "מנוע ההבנה פעיל" : s.ai.missingKey ? "חסר מפתח Gemini" : "מנוע ההבנה לא זמין");
    $("aiText").title = s.ai.ok ? "" : (s.ai.detail || "");
    setConn("googleDot", "googleText", s.google ? "ok" : "warn", s.google ? (s.googleEmail || "חשבון Google מחובר") : "חשבון Google לא מחובר");
    $("sideConnect").hidden = !!s.google && s.ai.ok;
    me.googleConnected = !!s.google; me.googleEmail = s.googleEmail;
  } catch (e) {
    setConn("aiDot", "aiText", "err", "השרת לא זמין");
    setConn("googleDot", "googleText", "err", "השרת לא זמין");
    if (e.code === "maintenance") setBanner(e.userText);
  }
}

// =====================================================================
// הודעות בשיחה
// =====================================================================
function hideWelcome() { $("welcome").hidden = true; }
function scrollDown() { requestAnimationFrame(() => { chatEl.scrollTop = chatEl.scrollHeight; }); }

function addMessage(text, role, extra = {}) {
  hideWelcome();
  const msg = el("div", { class: `msg ${role}${extra.error ? " error" : ""}` });
  if (role === "assistant") msg.append(el("div", { class: "msg-avatar", "aria-hidden": "true", "data-logo": "" }));
  const bubble = el("div", { class: "msg-body" });
  const content = el("div", { class: "msg-text" });
  content.textContent = text;
  bubble.append(content);
  if (role === "assistant" && text) {
    bubble.append(el("button", { class: "speak-btn", type: "button", title: "הקראה", "aria-label": "הקראה", onclick: () => speak(text) }, icon("speaker")));
  }
  if (extra.links && extra.links.length) bubble.append(linkList(extra.links));
  if (extra.pending_action) bubble.append(pendingCard(extra.pending_action));
  if (extra.choices && extra.choices.length) bubble.append(choiceChips(extra.choices));
  if (extra.buttons && extra.buttons.length) bubble.append(guideButtons(extra.buttons, extra.collapse));
  if (extra.auth_required) {
    bubble.append(el("div", { class: "actions" },
      el("button", { class: "btn primary small", type: "button", onclick: () => (hasGoogleApp() ? connectGoogle() : showSetup()) }, icon("google"), "חיבור חשבון Google")));
  }
  msg.append(bubble);
  messagesEl.append(msg);
  paintLogos(msg);
  scrollDown();
  return msg;
}

function typingBubble() {
  const m = addMessage("", "assistant");
  m.querySelector(".msg-text").replaceChildren(el("span", { class: "typing", "aria-label": "חושב" }, el("span"), el("span"), el("span")));
  return m;
}

/** קישורים לחיצים - רק http/https, בלשונית חדשה, עם שם האתר האמיתי */
function linkList(links) {
  const box = el("div", { class: "links" });
  for (const l of links) {
    let u; try { u = new URL(l.url); } catch { continue; }
    if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    box.append(el("a", { href: u.href, target: "_blank", rel: "noopener noreferrer", title: u.href },
      icon("link"), l.label || u.hostname));
  }
  return box;
}

const okLinks = (m) => (m.links || []).filter((l) => /^https?:\/\//i.test(l.url || ""));
const chatLine = (m) => `${m.sender} (${m.when}): ${m.text}`;

function offerLinks(links, then) {
  links = (links || []).filter((l) => /^https?:\/\//i.test(l.url || ""));
  if (!links.length) return then && then();
  const n = links.length;
  confirmStep(n === 1 ? "יש כאן קישור אחד. להציג אותו?" : `יש כאן ${n} קישורים. להציג אותם?`, () => {
    addMessage("הנה הקישורים:", "assistant", { links });
    if (then) then();
  }, () => then && then());
}

function chatLinks(messages, then) {
  const withLinks = (messages || []).filter((m) => okLinks(m).length);
  if (!withLinks.length) return then && then();
  const showOne = (m) => addMessage(`הקישורים מההודעה של ${m.sender} (${m.when}):`, "assistant", { links: okLinks(m) });
  if (withLinks.length === 1) {
    const m = withLinks[0], n = okLinks(m).length;
    return confirmStep(`בהודעה של ${m.sender} יש ${n === 1 ? "קישור" : n + " קישורים"}. להציג?`,
      () => { showOne(m); if (then) then(); }, () => then && then());
  }
  say(`ב-${withLinks.length} הודעות יש קישורים. להציג?`, [
    ...withLinks.map((m) => ({ label: `${m.sender} · ${m.when}: ${m.text.slice(0, 40)}`, onClick: () => { showOne(m); if (then) then(); } })),
    { label: "את כולם", onClick: () => { withLinks.forEach(showOne); if (then) then(); } },
    { label: "לא צריך", onClick: () => then && then() },
    ...NAV(),
  ]);
  expect("כן / לא", (t) => { if (YES.test(t.trim())) withLinks.forEach(showOne); return then && then(); });
}

/** כרטיס טיוטה: שום דבר לא נשלח בלי לחיצה על "שליחה" (או "כן" בקול) */
function pendingCard(p) {
  const rows = [["אל", p.to + (p.address && p.address !== p.to ? ` (${p.address})` : "")],
                ["סוג", p.kind === "email" ? "מייל" : "Google Chat"]];
  if (p.subject) rows.push(["נושא", p.subject]);
  const card = el("div", { class: "draft-card" },
    el("div", { class: "draft-head" }, icon(p.kind === "email" ? "mail" : "chat"), el("b", { text: "טיוטה לאישור" })),
    el("dl", {}, rows.map(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])),
    el("div", { class: "draft-body", text: p.body }));
  const ok = el("button", { class: "btn primary small", type: "button" }, icon("send"), "שליחה");
  const no = el("button", { class: "btn small", type: "button" }, "ביטול");
  const status = el("span", { class: "draft-status" });
  const done = (txt, cls) => { ok.disabled = no.disabled = true; status.textContent = txt; status.className = "draft-status " + (cls || ""); };
  const post = (verb) => api(`/actions/${encodeURIComponent(p.id)}/${verb}`, { body: { session_id: sessionId } });
  ok.addEventListener("click", async () => {
    ok.disabled = no.disabled = true;
    try { const r = await post("confirm"); handleReply(r); done(r.sent ? "נשלח" : "", "ok"); }
    catch (e) { ok.disabled = no.disabled = false; addMessage(e.userText || "השליחה נכשלה. נסה שוב.", "assistant", { error: true }); }
  });
  no.addEventListener("click", async () => {
    ok.disabled = no.disabled = true;
    try { handleReply(await post("cancel")); done("בוטל"); } catch { ok.disabled = no.disabled = false; }
  });
  card.append(el("div", { class: "actions" }, ok, no, status));
  return card;
}

function choiceChips(choices) {
  return el("div", { class: "bubbles" }, choices.map((c, i) =>
    el("button", { class: "bubble", type: "button", onclick: () => send(String(i + 1), c) }, el("span", { class: "num", text: i + 1 }), c)));
}

function saveSession(id) { sessionId = id; store.set(`nexus.session.${me.uid}`, id); }

function handleReply(data) {
  if (!(data.buttons && data.buttons.length)) activeChoices = null;
  if (data.session_id) saveSession(data.session_id);
  addMessage(data.reply || "לא התקבלה תשובה.", "assistant", data);
  if (data.auth_required) refreshStatus();
  if (shouldSpeak() && data.reply) speak(data.reply);
  voiceTurn = false;
}

const shouldSpeak = () => autoSpeakOn() || voiceTurn || callMode();

function errorText(e) {
  if (e instanceof ApiError) {
    if (e.code === "quota_exceeded" || e.code === "maintenance" || e.code === "account_blocked" || e.code === "account_pending") return e.userText;
    if (e.userText) return e.userText;
    if (e.status === 401) return "פג תוקף ההתחברות. נא להיכנס מחדש.";
  }
  return "לא הצלחתי להתחבר לשרת. בדוק את החיבור לאינטרנט ונסה שוב.";
}

async function send(text, shownText) {
  text = (text || "").trim();
  if (!text || busy) return;
  stopSpeaking();
  busy = true; sendBtn.disabled = true;
  addMessage(shownText || text, "user");
  const typing = typingBubble();
  setState("thinking");
  try {
    const data = await api("/chat", { body: { message: text, session_id: sessionId } });
    typing.remove();
    handleReply(data);
  } catch (e) {
    typing.remove();
    addMessage(errorText(e), "assistant", { error: true });
    if (e.code === "account_blocked" || e.code === "account_pending") loadMe();
    voiceTurn = false;
  } finally {
    busy = false; sendBtn.disabled = false;
    if (!document.body.classList.contains("speaking")) setState("idle");
  }
}

$("chatForm").addEventListener("submit", (e) => { e.preventDefault(); const t = input.value; input.value = ""; routeText(t); });

$("newChat").addEventListener("click", async () => {
  stopSpeaking(); stopLive();
  if (sessionId) { try { await api(`/conversation/${encodeURIComponent(sessionId)}`, { method: "DELETE" }); } catch { /* לא קריטי */ } }
  sessionId = null; store.set(`nexus.session.${me.uid}`, null);
  messagesEl.textContent = ""; $("welcome").hidden = false;
  pendingInput = null; activeChoices = null; input.placeholder = DEFAULT_PH;
  if (appMode === "guided") guideRoot();
});

async function loadHistory() {
  messagesEl.textContent = ""; $("welcome").hidden = false;
  if (sessionId) {
    try {
      const h = await api(`/conversation/${encodeURIComponent(sessionId)}`);
      const items = h.history || [];
      items.forEach((m, i) => {
        const last = i === items.length - 1;
        addMessage(m.text, m.role, last && m.role === "assistant" && h.pending_action ? { pending_action: h.pending_action } : {});
      });
    } catch { /* שיחה שפגה */ }
  }
  if (appMode === "guided") guideRoot();
}

// =====================================================================
// מצבים: מוכן / מקשיב / חושב / מדבר
// =====================================================================
function setState(state, text) {
  document.body.classList.remove("listening", "thinking", "speaking");
  if (state !== "idle") document.body.classList.add(state);
  stateText.textContent = text || { idle: "מוכן", listening: "מקשיב...", thinking: "מעבד...", speaking: "מדבר... לחיצה על המיקרופון עוצרת" }[state];
}

const autoSpeakBtn = $("autoSpeak");
const autoSpeakOn = () => store.get("nexus.autoSpeak") !== "0";
function refreshAutoSpeak() { autoSpeakBtn.setAttribute("aria-pressed", String(autoSpeakOn())); }
autoSpeakBtn.addEventListener("click", () => {
  store.set("nexus.autoSpeak", autoSpeakOn() ? "0" : "1");
  refreshAutoSpeak();
  if (!autoSpeakOn()) stopSpeaking();
});
refreshAutoSpeak();

// =====================================================================
// הקראה: קול טבעי מהשרת (Google TTS), ואם לא זמין - קול הדפדפן
// =====================================================================
let hebrewVoice = null, currentAudio = null, speakToken = 0;
function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith("he"));
  hebrewVoice = voices.find((v) => /natural|online|neural/i.test(v.name)) || voices[0] || null;
}
if ("speechSynthesis" in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

const SPEED_RATE = { slow: 0.85, normal: 1.0, fast: 1.15, faster: 1.3 };
function browserSpeak(text, token) {
  if (!("speechSynthesis" in window) || !text.trim()) { setState("idle"); return; }
  const rate = SPEED_RATE[store.get("nexus.speed") || "normal"] || 1.0;
  const parts = text.replace(/\s+/g, " ").match(/[^.!?\n]+[.!?]?/g) || [text];
  const chosenId = store.get("nexus.voice") || "";
  const chosen = chosenId.startsWith("browser:") ? speechSynthesis.getVoices().find((v) => "browser:" + v.name === chosenId) : null;
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part.trim());
    u.lang = "he-IL"; u.rate = rate;
    if (chosen || hebrewVoice) u.voice = chosen || hebrewVoice;
    if (i === 0) u.onstart = () => { if (token === speakToken) setState("speaking"); };
    if (i === parts.length - 1) u.onend = u.onerror = () => { if (token === speakToken && !busy) setState("idle"); };
    speechSynthesis.speak(u);
  });
}

/** קטעים: הראשון קצר (כדי להתחיל לדבר מהר), השאר עד ~220 תווים */
function speechChunks(text) {
  text = text.replace(/\s+/g, " ").trim();
  const sents = text.split(/(?<=[.!?:;])\s+/).filter(Boolean);
  const out = [];
  let first = sents.shift() || "";
  if (first.length > 70) {
    let cut = first.lastIndexOf(", ", 70);
    if (cut < 25) cut = first.lastIndexOf(" ", 60);
    if (cut > 15) { sents.unshift(first.slice(cut + 1).trim()); first = first.slice(0, cut + 1); }
  }
  if (first) out.push(first);
  let cur = "";
  for (const sent of sents) {
    const limit = out.length < 2 ? 110 : 220;
    if (cur && (cur + " " + sent).length > limit) { out.push(cur); cur = sent; } else cur = cur ? cur + " " + sent : sent;
  }
  if (cur) out.push(cur);
  return out;
}

async function fetchSpeech(part, voice) {
  const res = await api("/tts", { body: { text: part, voice, speed: store.get("nexus.speed") || "normal" }, raw: true });
  return URL.createObjectURL(await res.blob());
}

async function speak(text) {
  stopSpeaking();
  micAbortIfIdle();
  const token = ++speakToken;
  text = (text || "").slice(0, 3000);
  if (!text.trim()) return;
  const voice = store.get("nexus.voice") || "";
  if (voice === "browser" || voice.startsWith("browser:")) { browserSpeak(text, token); return; }
  setState("speaking", "מכין קול...");
  const parts = speechChunks(text);
  const jobs = new Array(parts.length);
  let next = 0, played = 0;
  const pump = () => { while (next < parts.length && next < played + 2) { const i = next++; jobs[i] = fetchSpeech(parts[i], voice); jobs[i].catch(() => {}); } };
  pump();
  for (let i = 0; i < parts.length; i++) {
    let url;
    try { url = await jobs[i]; } catch { if (token === speakToken) browserSpeak(parts.slice(i).join(" "), token); return; }
    if (token !== speakToken) { URL.revokeObjectURL(url); return; }
    played = i; pump();
    const ok = await new Promise((resolve) => {
      const audio = new Audio(url);
      currentAudio = audio;
      audio.onplay = () => { if (token === speakToken) setState("speaking"); };
      audio.onended = () => resolve(true);
      audio.onerror = () => resolve(false);
      audio.onpause = () => { if (token !== speakToken) resolve(false); };
      audio.play().catch(() => resolve(false));
    });
    URL.revokeObjectURL(url);
    if (token !== speakToken) return;
    if (!ok) { browserSpeak(parts.slice(i + 1).join(" "), token); return; }
  }
  currentAudio = null;
  if (token === speakToken && !busy) setState("idle");
}
function stopSpeaking() {
  speakToken++;
  if (currentAudio) { currentAudio.pause(); currentAudio = null; }
  if ("speechSynthesis" in window && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
  if (document.body.classList.contains("speaking")) setState("idle");
}

// =====================================================================
// זיהוי דיבור: הקלטה + תמלול מדויק בשרת, או הזיהוי של הדפדפן
// =====================================================================
const SILENCE_MS = 3000;
const NUMBER_SILENCE_MS = 1200;
let srStart = null, srAbort = null, callArmed = false;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

if (SR) {
  const rec = new SR();
  rec.lang = "he-IL"; rec.interimResults = true; rec.continuous = true;
  let heard = "", silenceTimer = null, countdownTimer = null, finishing = false, wanted = false;
  const clearTimers = () => { clearTimeout(silenceTimer); clearInterval(countdownTimer); silenceTimer = countdownTimer = null; };
  const finish = () => { finishing = true; wanted = false; clearTimers(); try { rec.stop(); } catch { /* */ } };
  function armSilence() {
    clearTimers();
    if (!heard.trim()) { setState("listening", callMode() ? "מקשיב... אפשר לדבר או לומר מספר" : "מקשיב... אפשר לדבר"); return; }
    if (choiceNumber(heard) !== null) { silenceTimer = setTimeout(finish, NUMBER_SILENCE_MS); return; }
    let left = SILENCE_MS / 1000;
    setState("listening", `מקשיב... אשלח אחרי ${left} שניות של שקט`);
    countdownTimer = setInterval(() => { left -= 1; if (left > 0) setState("listening", `מקשיב... אשלח אחרי ${left} שניות של שקט`); }, 1000);
    silenceTimer = setTimeout(finish, SILENCE_MS);
  }
  rec.onstart = () => { listening = true; micBtn.classList.add("on"); armSilence(); };
  rec.onresult = (e) => {
    let text = "";
    for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript + " ";
    heard = text.replace(/\s+/g, " ").trim();
    input.value = heard;
    armSilence();
  };
  rec.onerror = (e) => {
    if (e.error === "not-allowed") { wanted = false; callArmed = false; toast("אין הרשאה למיקרופון. יש לאשר גישה למיקרופון בדפדפן.", "error"); }
    else if (e.error !== "no-speech" && e.error !== "aborted") addMessage("לא הצלחתי לזהות את הדיבור. נסה שוב.", "assistant", { error: true });
  };
  rec.onend = () => {
    if (wanted && !finishing) { const kept = heard; try { rec.start(); heard = kept; return; } catch { /* */ } }
    clearTimers();
    listening = false; micBtn.classList.remove("on");
    if (!busy) setState("idle");
    const t = heard.trim();
    heard = ""; finishing = false; wanted = false;
    if (t) { input.value = ""; voiceTurn = true; routeText(t); }
  };
  srStart = () => { if (listening) return; heard = ""; finishing = false; wanted = true; try { rec.start(); } catch { /* */ } };
  srAbort = () => { if (listening && !heard.trim()) { wanted = false; finishing = false; clearTimers(); try { rec.abort(); } catch { /* */ } } };
  var srToggle = () => { if (listening) finish(); else srStart(); };   // eslint-disable-line no-var
}

micBtn.addEventListener("click", () => {
  callArmed = true;
  if (document.body.classList.contains("speaking")) { stopSpeaking(); return; }
  if (useRecorder()) { recToggle(); return; }
  if (SR) srToggle(); else toast("הדפדפן הזה לא תומך בזיהוי דיבור. אפשר להקליד.", "error");
});

const REC_OK = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && !!(window.AudioContext || window.webkitAudioContext);
let sttFallback = false, recState = null;
function useRecorder() {
  if (!REC_OK) return false;
  if (!SR) return true;
  return (store.get("nexus.stt") || "ai") === "ai" && !sttFallback;
}

function encodeWav(chunks, rate) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const ratio = rate / 16000;
  const outLen = Math.floor(total / ratio);
  const pcm = new Int16Array(outLen);
  const all = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; }
  for (let i = 0; i < outLen; i++) {
    const a = Math.floor(i * ratio), b = Math.min(total, Math.floor((i + 1) * ratio));
    let sum = 0; for (let j = a; j < b; j++) sum += all[j];
    const v = Math.max(-1, Math.min(1, sum / Math.max(1, b - a)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: "audio/wav" });
}

async function recStart() {
  if (listening || recState || transcribing) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    callArmed = false;
    toast("אין הרשאה למיקרופון. יש לאשר גישה למיקרופון בדפדפן.", "error");
    return;
  }
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try { await ctx.resume(); } catch { /* */ }
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const st = { stream, ctx, src, proc, chunks: [], speech: false, lastLoud: 0, t0: performance.now(), floor: 0.002, n: 0, shown: -1 };
  recState = st; listening = true; micBtn.classList.add("on");
  setState("listening", callMode() ? "מקליט... אפשר לדבר" : "מקליט... אפשר לדבר");
  proc.onaudioprocess = (e) => {
    if (recState !== st) return;
    const d = e.inputBuffer.getChannelData(0);
    let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
    const rms = Math.sqrt(sum / d.length);
    st.n++;
    if (st.n <= 3) st.floor = Math.max(st.floor, rms);
    const now = performance.now();
    if (rms > Math.max(0.012, st.floor * 2.5)) { st.speech = true; st.lastLoud = now; }
    st.chunks.push(new Float32Array(d));
    if (!st.speech && st.chunks.length > 4) st.chunks.shift();
    if (st.speech) {
      const quiet = now - st.lastLoud;
      const left = Math.ceil((SILENCE_MS - quiet) / 1000);
      if (quiet > 600 && left !== st.shown && left > 0) { st.shown = left; setState("listening", `מקליט... אשלח אחרי ${left} שניות של שקט`); }
      else if (quiet <= 600 && st.shown !== 0) { st.shown = 0; setState("listening", "מקליט..."); }
      if (quiet >= SILENCE_MS || now - st.t0 > 90000) recStop(true);
    } else if (!callMode() && now - st.t0 > 10000) {
      recStop(false);
    }
  };
  src.connect(proc); proc.connect(ctx.destination);
}

async function recStop(doSend) {
  const st = recState;
  if (!st) return;
  recState = null;
  try { st.proc.disconnect(); st.src.disconnect(); } catch { /* */ }
  st.stream.getTracks().forEach((t) => t.stop());
  st.ctx.close().catch(() => {});
  listening = false; micBtn.classList.remove("on");
  if (!doSend || !st.speech) { if (!busy) setState("idle"); return; }
  transcribing = true;
  setState("thinking", "מתמלל את ההקלטה...");
  try {
    const r = await api("/stt", { method: "POST", body: encodeWav(st.chunks, st.ctx.sampleRate), headers: { "Content-Type": "audio/wav" } });
    const text = (r.text || "").trim();
    if (!text) { setState("idle", "לא שמעתי דיבור ברור. נסה שוב."); return; }
    transcribing = false;
    voiceTurn = true;
    routeText(text);
  } catch (e) {
    if (e.status === 503) {
      sttFallback = !!SR;
      addMessage("התמלול המדויק לא זמין כרגע." + (SR ? " בינתיים עובר לזיהוי הדיבור של הדפדפן. נסה לדבר שוב." : ""), "assistant", { error: true });
    } else addMessage(errorText(e), "assistant", { error: true });
  } finally {
    transcribing = false;
    if (!busy && !document.body.classList.contains("speaking") && !listening) setState("idle");
  }
}
function recToggle() { if (recState) recStop(true); else recStart(); }
const micStart = () => (useRecorder() ? recStart() : srStart && srStart());
function micAbortIfIdle() {
  if (recState) { if (!recState.speech) recStop(false); return; }
  if (srAbort) srAbort();
}

// ---------- מצב שיחה: מיקרופון פתוח, בחירה במספרים ----------
const IS_PHONE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 820);
function callMode() {
  const v = store.get("nexus.callMode") || "auto";
  return v === "on" || (v === "auto" && IS_PHONE);
}
function refreshCallUi() {
  const on = callMode();
  document.body.classList.toggle("callmode", on);
  $("callChip").setAttribute("aria-pressed", String(on));
  if (on && !callArmed && started) setState("idle", "מצב שיחה: לחיצה אחת על המיקרופון כדי להתחיל");
}
$("callChip").addEventListener("click", () => {
  const next = callMode() ? "off" : "on";
  store.set("nexus.callMode", next); $("callSel").value = next;
  if (next === "on") callArmed = true;
  refreshCallUi();
});
setInterval(() => {
  if (!started || !callMode() || !callArmed || listening || busy || transcribing || document.hidden) return;
  if (document.body.classList.contains("speaking")) return;
  micStart();
}, 700);

// =====================================================================
// תפריט מודרך: בכל שלב אפשר ללחוץ, לדבר או להקליד
// =====================================================================
let pendingInput = null, live = null, activeChoices = null;
const NAV = () => [{ label: "תפריט ראשי", nav: true, home: true, onClick: guideRoot }];

function routeText(t) {
  t = (t || "").trim();
  if (!t) return;
  const n = choiceNumber(t);
  if (n !== null && activeChoices && !live && !(pendingInput && pendingInput.numeric)) {
    const b = activeChoices.map[n];
    if (b && !b.disabled) { pendingInput = null; input.placeholder = DEFAULT_PH; b.click(); return; }
    if (!b) { say(`אין אפשרות ${n}. ` + activeChoices.spoken, [], { keepChoices: true }); return; }
  }
  if (pendingInput) { const fn = pendingInput; pendingInput = null; addMessage(t, "user"); fn(t); return; }
  send(t);
}

function expect(placeholder, fn, opts = {}) {
  input.placeholder = placeholder;
  pendingInput = (t) => { input.placeholder = DEFAULT_PH; fn(t); };
  pendingInput.numeric = !!opts.numeric;
  input.focus({ preventScroll: true });
}

function guideButtons(buttons, collapse) {
  const wrap = el("div", { class: "bubbles" + (collapse ? " scroll" : "") });
  const map = {}, spokenParts = [];
  let n = 0;
  for (const b of buttons) {
    const numb = b.home ? 0 : ++n;
    if (!b.home) spokenParts.push(`${numb}, ${b.label}`);
    const btn = el("button", { type: "button", class: "bubble" + (b.nav ? " nav" : "") },
      el("span", { class: "num", text: numb }), b.label);
    map[numb] = btn;
    btn.addEventListener("click", () => {
      if (!b.keep) wrap.querySelectorAll(".bubble:not(.nav)").forEach((x) => { x.disabled = true; });
      if (!b.nav && !b.silent) addMessage(b.label, "user");
      if (activeChoices && activeChoices.map === map) activeChoices = null;
      stopSpeaking();
      b.onClick();
    });
    wrap.append(btn);
  }
  if (map[0]) spokenParts.push("0, תפריט ראשי");
  const shown = spokenParts.slice(0, 9);
  activeChoices = { map, spoken: shown.join(". ") + (spokenParts.length > 9 ? `. ויש עוד ${spokenParts.length - 9} אפשרויות במסך` : "") };
  return wrap;
}

const NUM_WORDS = { "אפס": 0, "אחת": 1, "אחד": 1, "שתיים": 2, "שתים": 2, "שניים": 2, "שלוש": 3, "שלושה": 3, "ארבע": 4, "ארבעה": 4,
  "חמש": 5, "חמישה": 5, "שש": 6, "שישה": 6, "שבע": 7, "שבעה": 7, "שמונה": 8, "תשע": 9, "תשעה": 9, "עשר": 10, "עשרה": 10 };
function choiceNumber(t) {
  const m = (t || "").trim().replace(/[.,!?]+$/, "").match(/^(?:מספר|אפשרות|לחץ|הקש|הקשתי|בחירה)?\s*(\d{1,2}|[֐-׿]+)$/);
  if (!m) return null;
  if (/^\d+$/.test(m[1])) return +m[1];
  return m[1] in NUM_WORDS ? NUM_WORDS[m[1]] : null;
}

function say(text, buttons = [], opts = {}) {
  if (opts.keepChoices) {
    addMessage(text, "assistant");
    if (shouldSpeak()) speak(text);
    voiceTurn = false; return;
  }
  addMessage(text, "assistant", { buttons, collapse: opts.collapse, links: opts.links });
  let spoken = opts.speak || text;
  if (callMode() && buttons.length && activeChoices) spoken += ". לבחירה: " + activeChoices.spoken;
  if (shouldSpeak()) speak(spoken);
  voiceTurn = false;
}

/** קריאה מהתפריט המודרך: בשגיאה - מסביר ומחזיר לתפריט */
async function gapi(path, body) {
  setState("thinking");
  const typing = typingBubble();
  try {
    return await api("/guided" + path, body ? { body } : {});
  } catch (e) {
    if (e.data && e.data.auth_required) addMessage(errorText(e), "assistant", { auth_required: true, buttons: NAV() });
    else say(errorText(e), NAV());
    throw e;
  } finally {
    typing.remove();
    if (!document.body.classList.contains("speaking")) setState("idle");
  }
}
// שגיאה כבר הוצגה למשתמש - לא צריך להפיל את הדף
window.addEventListener("unhandledrejection", (e) => { if (e.reason instanceof ApiError) e.preventDefault(); });

function stopLive() {
  if (live && live.timer) clearInterval(live.timer);
  live = null;
}

function guideRoot() {
  stopLive(); pendingInput = null; input.placeholder = DEFAULT_PH;
  if (appMode === "ai") {
    activeChoices = null;
    hideWelcome();
    say("אפשר לדבר איתי חופשי, למשל \"מה חדש במייל?\" או \"תכתוב לדני שאני מאחר\". מעדיפים כפתורים? אפשר לעבור לתפריט המודרך בצד.");
    return;
  }
  hideWelcome();
  say("מה תרצה לעשות? אפשר גם לומר במילים שלך.", [
    { label: "מייל", onClick: mailMenu },
    { label: "צ'אט", onClick: chatMenu },
    { label: "הוספת איש קשר", onClick: addContact },
  ]);
}

function askName(question, service, scope, onPick) {
  say(question, NAV());
  expect("אמור או הקלד שם...", async (q) => {
    const r = await gapi("/people", { q, service, scope });
    if (!r.options.length) { say(r.say, NAV()); return askName(question, service, scope, onPick); }
    say(r.say, [
      ...r.options.map((o) => ({ label: o.label, onClick: () => onPick(o) })),
      { label: "שם אחר", nav: true, onClick: () => askName(question, service, scope, onPick) },
      ...NAV(),
    ]);
  });
}

const YES = /^(כן|נכון|בדיוק|אישור|מאשר|זה הוא|זאת היא|זה נכון|יאללה|סבבה|אוקיי?|ok|yes)\b/i;
const NO = /^(לא|ממש לא|טעות|לא נכון|no)\b/i;
function confirmStep(text, onYes, onNo) {
  say(text, [{ label: "כן", onClick: onYes }, { label: "לא", onClick: onNo }, ...NAV()]);
  expect("כן / לא", (t) => {
    if (YES.test(t.trim())) return onYes();
    if (NO.test(t.trim())) return onNo();
    confirmStep("לא הבנתי. כן או לא?", onYes, onNo);
  });
}
const spell = (email) => email.replace("@", " שטרודל ").replace(/\./g, " נקודה ");

// ---------- אנשי קשר ----------
function addContact() {
  say("מה כתובת המייל? אפשר לומר בקול, למשל: איתמר נקודה כהן שטרודל ג'ימייל נקודה קום.", NAV());
  expect("כתובת המייל...", async (text) => {
    const r = await gapi("/contacts/parse-email", { text });
    if (!r.email) { say(r.say, NAV()); return addContact(); }
    confirmStep(r.say, () => {
      say("איך לקרוא לאיש הקשר?", NAV());
      expect("שם איש הקשר...", async (name) => {
        const a = await gapi("/contacts/add", { email: r.email, name });
        say(a.say, [{ label: "לשלוח לו מייל", onClick: () => mailCompose({ value: r.email, name, label: name }) },
          { label: "איש קשר נוסף", onClick: addContact }, ...NAV()]);
      });
    }, addContact);
  });
}

// ---------- מייל ----------
function mailMenu() {
  stopLive();
  say("מה לעשות במייל?", [
    { label: "שליחת מייל", onClick: mailSend },
    { label: "חיפוש", onClick: mailSearch },
    { label: "מיילים חדשים", onClick: mailInbox },
    { label: "הוספת איש קשר", onClick: addContact },
    ...NAV(),
  ]);
}

function mailSend() {
  askName("למי לשלוח? אמור או הקלד שם, בעברית או באנגלית.", "gmail", null, (o) => {
    const who = o.name || o.label.split(" (")[0];
    confirmStep(`${who}. המייל: ${o.value}, כלומר ${spell(o.value)}. זה מי שהתכוונת?`, () => mailCompose(o), mailSend);
  });
}

function mailCompose(o) {
  const who = o.name || o.label.split(" (")[0];
  say(`מה לכתוב ל${who}?`, NAV());
  expect("מה לכתוב במייל...", async (body) => {
    handleReply(await gapi("/mail/draft", { session_id: sessionId, email: o.value, name: who, body }));
  });
}

function mailSearch() {
  say("מה לחפש? למשל: \"חשבונית\" או \"תחפש חשבונית במיילים מהדר\".", NAV());
  expect("מה לחפש במייל...", (text) => doMailSearch(text, null));
}

async function doMailSearch(text, email) {
  const r = await gapi("/mail/search", { text, email });
  if (r.stage === "pick_person") {
    return say(r.say, [...r.options.map((o) => ({ label: o.label, onClick: () => doMailSearch(text, o.value) })), ...NAV()]);
  }
  showMailResults(r.results, r.say, () => doMailSearch(text, email));
}

function showMailResults(results, text, again) {
  if (!results.length) return say(text, [{ label: "חיפוש אחר", onClick: mailSearch }, ...NAV()]);
  say(text, [
    ...results.map((m) => ({ label: `${m.unread ? "● " : ""}${m.from} · ${m.when} · ${m.subject}`, onClick: () => mailRead(m.id, again) })),
    ...NAV(),
  ], { collapse: results.length > 6 });
}

async function mailRead(id, back) {
  const r = await gapi("/mail/read", { id });
  say(r.say, mailReadButtons(r, id, back));
  if (r.links && r.links.length) offerLinks(r.links, () => say("מה עכשיו?", mailReadButtons(r, id, back)));
}
function mailReadButtons(r, id, back) {
  return [
    ...(back ? [{ label: "חזרה לרשימה", nav: true, onClick: back }] : []),
    { label: "לענות", onClick: () => confirmStep(
      `לענות ל${r.message.from}, למייל ${r.message.email}, כלומר ${spell(r.message.email || "")}. נכון?`,
      () => mailCompose({ value: r.message.email, name: r.message.from, label: r.message.from }),
      () => mailRead(id, back)) },
    ...NAV(),
  ];
}

const CATS = [["general", "הכול"], ["primary", "ראשי"], ["updates", "עדכונים"], ["promotions", "קידומי מכירות"],
  ["social", "רשתות חברתיות"], ["forums", "קהילות"]];
function mailInbox() {
  say("איפה לבדוק?", [...CATS.map(([k, n]) => ({ label: n, onClick: () => mailUnread(k) })), ...NAV()]);
}
async function mailUnread(cat) {
  const r = await gapi(`/mail/unread?category=${cat}`);
  if (!r.results.length) return say(r.say, [{ label: "כרטיסייה אחרת", onClick: mailInbox }, ...NAV()]);
  const bySender = new Map();
  for (const m of r.results) {
    const k = m.from || m.email;
    if (!bySender.has(k)) bySender.set(k, []);
    bySender.get(k).push(m);
  }
  const again = () => mailUnread(cat);
  say(r.say, [
    ...[...bySender.entries()].map(([who, list]) => ({
      label: list.length > 1 ? `${who} (${list.length})` : who,
      onClick: () => (list.length === 1 ? mailRead(list[0].id, again)
        : showMailResults(list, `${list.length} מיילים חדשים מ${who}. איזה לקרוא?`, again)),
    })),
    { label: "כרטיסייה אחרת", nav: true, onClick: mailInbox },
    ...NAV(),
  ], { collapse: bySender.size > 8 });
}

// ---------- צ'אט ----------
function chatMenu() {
  stopLive();
  say("מה לעשות בצ'אט?", [
    { label: "התכתבות", onClick: () => chatScope(chatConverse) },
    { label: "שליחת הודעה", onClick: () => chatScope(chatSend) },
    { label: "קריאה", onClick: () => chatScope(chatRead) },
    { label: "חיפוש", onClick: () => chatScope(chatSearch) },
    ...NAV(),
  ]);
}

function chatScope(next) {
  say("קבוצות או שיחות פרטיות?", [
    { label: "קבוצות", onClick: () => next("groups") },
    { label: "שיחות פרטיות", onClick: () => next("private") },
    ...NAV(),
  ]);
}

async function chooseSpace(scope, question, onPick) {
  const all = await gapi(`/chat/spaces?scope=${scope}`);
  say(question + " " + all.say, [
    { label: `הצגת כל ה${scope === "groups" ? "קבוצות" : "שיחות"} (${all.options.length})`, keep: true, silent: true, onClick: () =>
      say("בחר מהרשימה:", [...all.options.map((o) => ({ label: o.label, onClick: () => onPick(o) })), ...NAV()],
        { collapse: true, speak: "הנה הרשימה." }) },
    ...NAV(),
  ], { speak: question });
  expect("אמור או הקלד שם של שיחה או קבוצה...", async (q) => {
    const r = await gapi(`/chat/spaces?scope=${scope}&q=${encodeURIComponent(q)}`);
    if (!r.options.length) { say(r.say, NAV()); return chooseSpace(scope, question, onPick); }
    say(r.say, [...r.options.map((o) => ({ label: o.label, onClick: () => onPick(o) })),
      { label: "שם אחר", nav: true, onClick: () => chooseSpace(scope, question, onPick) }, ...NAV()]);
  });
}

async function chatConverse(scope) {
  const r = await gapi(`/chat/unread-spaces${scope ? `?scope=${scope}` : ""}`);
  say(r.say, [
    ...r.options.map((o) => ({ label: o.label, onClick: () => openLiveConfirmed(o.value, o.name, () => chatConverse(scope)) })),
    { label: "שיחה אחרת לפי שם", onClick: () => chooseSpace(scope || "private", "איזו שיחה לפתוח?",
      (o) => openLiveConfirmed(o.value, o.label, () => chatConverse(scope))) },
    ...NAV(),
  ]);
}

async function confirmSpace(space, name, onYes, onNo) {
  const info = await gapi(`/chat/space-info?space=${encodeURIComponent(space)}&name=${encodeURIComponent(name)}`);
  confirmStep(info.say, onYes, onNo);
}
function openLiveConfirmed(space, name, back) { confirmSpace(space, name, () => openLive(space, name), back); }

async function openLive(space, name) {
  stopLive();
  const r = await gapi("/chat/open", { space, name });
  const lines = r.messages.map(chatLine).join("\n");
  say(lines || "אין הודעות בשיחה.", [{ label: "יציאה מהשיחה", nav: true, onClick: chatMenu }, ...NAV()], { speak: r.say });
  live = { space, name, last: r.last_time, timer: setInterval(pollLive, 8000) };
  if (r.messages.some((m) => okLinks(m).length)) return chatLinks(r.messages, armLiveInput);
  armLiveInput();
  setState("idle", `מחובר לשיחה עם ${name}`);
}

function armLiveInput() {
  if (!live) return;
  const { space, name } = live;
  expect(`כתוב הודעה ל${name}...`, async (body) => {
    handleReply(await gapi("/chat/draft", { session_id: sessionId, space, name, body }));
    armLiveInput();
  });
}

async function pollLive() {
  if (!live || busy || document.hidden) return;
  const cur = live;
  try {
    const r = await api(`/guided/chat/poll?space=${encodeURIComponent(cur.space)}&after=${encodeURIComponent(cur.last || "")}`);
    if (live !== cur) return;
    cur.last = r.last_time || cur.last;
    if (r.messages.length) {
      const wl = r.messages.filter((m) => okLinks(m).length);
      addMessage(r.messages.map(chatLine).join("\n"), "assistant", wl.length ? { buttons: wl.map((m) => ({
        label: `להציג ${okLinks(m).length === 1 ? "את הקישור" : okLinks(m).length + " קישורים"} מ${m.sender}`, keep: true,
        onClick: () => addMessage(`הקישורים מההודעה של ${m.sender}:`, "assistant", { links: okLinks(m) }) })) } : {});
      if (r.say && (autoSpeakOn() || callMode())) speak(r.say);
    }
  } catch { /* ננסה שוב בסבב הבא */ }
}

function chatSend(scope) {
  chooseSpace(scope, "למי לשלוח?", (o) => confirmSpace(o.value, o.label, () => {
    say(`מה לשלוח ל${o.label}?`, NAV());
    expect(`ההודעה ל${o.label}...`, async (body) =>
      handleReply(await gapi("/chat/draft", { session_id: sessionId, space: o.value, name: o.label, body })));
  }, () => chatSend(scope)));
}

const NUMS = { ...NUM_WORDS, "עשרים": 20, "שלושים": 30, "ארבעים": 40, "חמישים": 50, "מאה": 100 };
function parseCount(t) {
  const d = t.match(/\d+/); if (d) return Math.min(100, Math.max(1, +d[0]));
  for (const w of t.split(/\s+/)) if (NUMS[w]) return NUMS[w];
  return null;
}

function chatRead(scope) { chooseSpace(scope, "איזו שיחה לקרוא?", (o) => askCount(o)); }
function askCount(o) {
  const go = async (n) => {
    const r = await gapi("/chat/history", { space: o.value, name: o.label, n });
    const btns = () => [{ label: "עוד הודעות", onClick: () => askCount(o) },
      { label: "פתיחה להתכתבות", onClick: () => openLiveConfirmed(o.value, o.label, () => askCount(o)) }, ...NAV()];
    say(r.messages.map(chatLine).join("\n") || "אין הודעות.", btns(), { speak: r.say });
    if (r.messages.some((m) => okLinks(m).length)) chatLinks(r.messages, () => say("מה עכשיו?", btns()));
  };
  say(`כמה הודעות אחורה לקרוא מ${o.label}?`, [5, 10, 20, 50].map((n) => ({ label: String(n), onClick: () => go(n) })).concat(NAV()));
  expect("כמה הודעות? (מספר)", (t) => { const n = parseCount(t); if (n) go(n); else { say("לא הבנתי מספר. כמה הודעות?", NAV()); askCount(o); } }, { numeric: true });
}

function chatSearch(scope) {
  say("מה לחפש? למשל: \"פגישה\" או \"תחפש פגישה בשיחה עם הדר\".", NAV());
  expect("מה לחפש בצ'אט...", (text) => doChatSearch(text, scope, null));
}
async function doChatSearch(text, scope, space) {
  const r = await gapi("/chat/search", { text, scope, space });
  if (r.stage === "pick_space") {
    return say(r.say, [...r.options.map((o) => ({ label: o.label, onClick: () => doChatSearch(text, scope, o.value) })), ...NAV()]);
  }
  if (!r.results.length) return say(r.say, [{ label: "חיפוש אחר", onClick: () => chatSearch(scope) }, ...NAV()]);
  say(r.say, [
    ...r.results.map((m) => ({ label: `${m.sender} · ${m.space_name} · ${m.when}: ${m.text.slice(0, 60)}`, onClick: async () => {
      const c = await gapi("/chat/context", { space: m.space, time: m.time, sender: m.sender, text: m.text, space_name: m.space_name });
      const btns = () => [{ label: "חזרה לתוצאות", nav: true, onClick: () => doChatSearch(text, scope, space) }, ...NAV()];
      say(c.messages.map(chatLine).join("\n"), btns(), { speak: c.say });
      if (c.messages.some((x) => okLinks(x).length)) chatLinks(c.messages, () => say("מה עכשיו?", btns()));
    } })),
    ...NAV(),
  ], { collapse: r.results.length > 6 });
}

// =====================================================================
// הגדרות
// =====================================================================
async function loadVoices() {
  let data = { voices: [], speeds: [{ id: "slow", name: "איטי" }, { id: "normal", name: "רגיל" }, { id: "fast", name: "מהיר" }, { id: "faster", name: "מהיר מאוד" }] };
  try { data = await api("/tts/voices"); } catch { /* נשארים עם קולות הדפדפן */ }
  const vs = $("voiceSel"), ss = $("speedSel");
  vs.textContent = ""; ss.textContent = "";
  const bv = ("speechSynthesis" in window ? speechSynthesis.getVoices() : []).filter((v) => /^he/i.test(v.lang || ""));
  const natural = bv.filter((v) => /online|natural/i.test(v.name));
  const extra = natural.map((v) => ({ id: "browser:" + v.name, name: `${v.name.replace(/Microsoft|Online|\(Natural\)|- Hebrew \(Israel\)/g, "").trim()} (של הדפדפן, מתחיל מיד)` }));
  extra.push({ id: "browser", name: "קול הדפדפן הרגיל (מיידי, פחות טבעי)" });
  for (const v of data.voices.concat(extra)) vs.add(new Option(v.name, v.id));
  for (const sp of data.speeds) ss.add(new Option(sp.name, sp.id));
  vs.value = store.get("nexus.voice") || data.default || (data.voices[0] || extra[0]).id;
  ss.value = store.get("nexus.speed") || "normal";
}

async function loadContacts() {
  const box = $("contactsList");
  box.replaceChildren(el("div", { class: "muted small", text: "טוען..." }));
  try {
    const { contacts } = await api("/guided/contacts");
    if (!contacts.length) { box.replaceChildren(el("div", { class: "muted small", text: "עוד לא שמרת אנשי קשר. אפשר להוסיף מ\"פעולות מהירות\"." })); return; }
    box.replaceChildren(...contacts.map((c) => el("div", { class: "contact-row" },
      el("span", { class: "avatar sm", text: initials(c.name, c.email) }),
      el("div", { class: "grow" }, el("b", { text: c.name || c.email }), el("span", { class: "muted small", dir: "ltr", text: c.email })),
      el("button", { class: "btn ghost small", type: "button", "aria-label": `מחיקת ${c.name}`, onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { await api("/guided/contacts/remove", { body: { email: c.email } }); loadContacts(); toast("איש הקשר נמחק."); }
        catch (ex) { toast(errorText(ex), "error"); }
      } }, icon("x")))));
  } catch (e) { box.replaceChildren(el("div", { class: "error", text: errorText(e) })); }
}

function openSettings() {
  loadVoices();
  $("callSel").value = store.get("nexus.callMode") || "auto";
  $("sttSel").value = store.get("nexus.stt") || "ai";
  $("setGoogle").textContent = (me.googleConnected ? `Google מחובר: ${me.googleEmail || ""}` : "Google לא מחובר")
    + " · " + (hasGemini() ? "מפתח Gemini מוגדר" : "חסר מפתח Gemini");
  $("setDisconnect").hidden = !me.googleConnected;
  $("pwCurrent").value = ""; $("pwNew").value = "";
  loadContacts();
  $("settingsDialog").showModal();
}
$("voiceSel").addEventListener("change", (e) => { store.set("nexus.voice", e.target.value); speak("שלום, ככה אני נשמע."); });
$("speedSel").addEventListener("change", (e) => { store.set("nexus.speed", e.target.value); speak("זו מהירות הדיבור החדשה."); });
$("voiceTest").addEventListener("click", () => speak("שלום, אני NEXUS. במה אפשר לעזור?"));
$("sttSel").addEventListener("change", (e) => { store.set("nexus.stt", e.target.value); sttFallback = false; });
$("callSel").addEventListener("change", (e) => { store.set("nexus.callMode", e.target.value); if (callMode()) callArmed = true; refreshCallUi(); });
$("setKeys").addEventListener("click", () => { $("settingsDialog").close(); showSetup(); });
$("pwSave").addEventListener("click", async (e) => {
  const cur = $("pwCurrent").value, nxt = $("pwNew").value;
  if (nxt.length < 8) { toast("הסיסמה החדשה צריכה להיות באורך 8 תווים לפחות.", "error"); return; }
  const btn = e.currentTarget;
  btn.disabled = true;
  try { await changePassword(cur, nxt); toast("הסיסמה הוחלפה"); $("pwCurrent").value = ""; $("pwNew").value = ""; }
  catch (ex) { toast(ex.userText || "החלפת הסיסמה נכשלה", "error"); }
  finally { btn.disabled = false; }
});
$("setDisconnect").addEventListener("click", async () => {
  if (!(await confirmDialog("ניתוק חשבון Google", "NEXUS לא יוכל לקרוא או לשלוח מיילים והודעות עד שתחבר שוב.", { ok: "ניתוק", danger: true }))) return;
  try {
    await api("/auth/google/disconnect", { body: {} });
    me.googleConnected = false; me.googleEmail = "";
    $("settingsDialog").close();
    toast("החשבון נותק.");
    refreshStatus();
  } catch (e) { toast(errorText(e), "error"); }
});
