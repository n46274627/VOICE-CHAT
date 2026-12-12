"use strict";
/** בדיקות השיחה - הועברו מהבדיקות המקוריות בפייתון (tests/test_conversation.py, test_links.py). */
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, ask, UID, MAILS, CHAT_MSGS, patch } = require("./fake");
const manager = require("../src/conversation/manager");
const planner = require("../src/conversation/planner");
const gmail = require("../src/services/gmail");
const gchat = require("../src/services/chat");

const last = (arr) => arr[arr.length - 1];

test("latest from person, then yes reads full, then previous", async () => {
  const f = setup();
  f.plans["מה הדר כתבה לי?"] = { action: "list", person: "הדר", count: 1 };
  const r = await ask(null, "מה הדר כתבה לי?");
  assert.ok(r.reply.includes("פגישה מחר") && !r.reply.includes("חשבונית"));
  assert.ok(last(f.queries).includes("from:hadar@example.com"));
  const r2 = await ask(r.session_id, "כן");
  assert.ok(r2.reply.includes("גוף ההודעה המלא"));
  const r3 = await ask(r.session_id, "הקודם");
  assert.ok(r3.reply.includes("חשבונית"));
});

test("read directly by person", async () => {
  const f = setup();
  f.plans["תקריא לי מה הדר כתבה"] = { action: "read", person: "הדר" };
  const r = await ask(null, "תקריא לי מה הדר כתבה");
  assert.ok(r.reply.includes("גוף ההודעה המלא") && r.reply.includes("פגישה מחר"));
});

test("today builds date query", async () => {
  const f = setup();
  f.plans["מי שלח לי מייל היום?"] = { action: "list", service: "gmail", when: "today" };
  await ask(null, "מי שלח לי מייל היום?");
  assert.ok(last(f.queries).includes("after:") && last(f.queries).includes("in:inbox"));
});

test("count two lists two, oldest first; open by index", async () => {
  const f = setup();
  f.plans["תביא מיילים"] = { action: "list", service: "gmail", count: 2 };
  f.plans["תפתח את השני"] = { action: "read", index: 2 };
  const r = await ask(null, "תביא מיילים");
  assert.ok(r.reply.indexOf("חשבונית") < r.reply.indexOf("פגישה מחר"));
  const r2 = await ask(r.session_id, "תפתח את השני");
  assert.ok(r2.reply.includes("פגישה מחר") && r2.reply.includes("גוף ההודעה המלא"));
});

test("question about current uses real data", async () => {
  const f = setup();
  f.plans["מה הדר כתבה לי?"] = { action: "list", person: "הדר", count: 1 };
  f.plans["מה הנושא של המייל הזה?"] = { action: "ask_about_current" };
  const r = await ask(null, "מה הדר כתבה לי?");
  await ask(r.session_id, "מה הנושא של המייל הזה?");
  assert.ok(last(last(f.calls)).content.includes("פגישה מחר"));
});

test("send requires confirmation", async () => {
  const f = setup();
  f.plans["שלח להדר מייל שאני מגיע"] = { action: "send", person: "הדר", body: "אני מגיע" };
  const r = await ask(null, "שלח להדר מייל שאני מגיע");
  assert.equal(r.pending_action.address, "hadar@example.com");
  assert.deepEqual(f.sent, []);
  const r2 = await ask(r.session_id, "כן");
  assert.ok(r2.sent);
  assert.deepEqual(f.sent, [["hadar@example.com", "אני מגיע", "אני מגיע"]]);
});

test("cancel does not send", async () => {
  const f = setup();
  f.plans["שלח להדר מייל שלום"] = { action: "send", person: "הדר", body: "שלום" };
  const r = await ask(null, "שלח להדר מייל שלום");
  const r2 = await ask(r.session_id, "תבטל");
  assert.ok(r2.reply.includes("בוטל"));
  assert.deepEqual(f.sent, []);
});

test("edit requires new confirmation", async () => {
  const f = setup();
  f.plans["שלח להדר מייל שאני מגיע בעוד עשר דקות"] = { action: "send", person: "הדר", body: "אני מגיע בעוד עשר דקות" };
  const r = await ask(null, "שלח להדר מייל שאני מגיע בעוד עשר דקות");
  const oldId = r.pending_action.id;
  const r2 = await ask(r.session_id, "תשנה לעשרים דקות");
  assert.notEqual(r2.pending_action.id, oldId);
  assert.ok(r2.pending_action.body.includes("עשרים"));
  assert.ok(!(await manager.confirm(UID, r.session_id, oldId)).sent);
  assert.deepEqual(f.sent, []);
  assert.ok((await manager.confirm(UID, r.session_id, r2.pending_action.id)).sent);
});

test("ambiguous person asks and remembers choice", async () => {
  const f = setup();
  f.plans["מה יוסי שלח במייל"] = { action: "list", service: "gmail", person: "יוסי" };
  const r = await ask(null, "מה יוסי שלח במייל");
  assert.equal(r.choices.length, 2);
  const r2 = await ask(r.session_id, "השני");
  assert.ok(!("choices" in r2));
  assert.ok(last(f.queries).includes("from:ym@example.com"));
});

test("auto service prefers chat when found", async () => {
  const f = setup();
  f.plans["תכתוב לדני שאני בדרך"] = { action: "send", person: "דני", body: "אני בדרך" };
  const r = await ask(null, "תכתוב לדני שאני בדרך");
  assert.equal(r.pending_action.kind, "chat");
  await manager.confirm(UID, r.session_id, r.pending_action.id);
  assert.deepEqual(f.sent, [["spaces/A", "אני בדרך"]]);
});

test("chat person shows only their messages", async () => {
  const f = setup();
  f.plans["מה דני כתב בצאט?"] = { action: "list", service: "chat", person: "דני", count: 3 };
  const r = await ask(null, "מה דני כתב בצאט?");
  assert.ok(r.reply.includes("מה קורה") && !r.reply.includes("הכל טוב"));
});

test("reply to him forces reply", async () => {
  const f = setup();
  f.plans["מה הדר כתבה לי?"] = { action: "list", person: "הדר", count: 1 };
  f.plans["תחזיר לו תשובה שתודה רבה"] = { action: "chat" };
  const r = await ask(null, "מה הדר כתבה לי?");
  const p = (await ask(r.session_id, "תחזיר לו תשובה שתודה רבה")).pending_action;
  assert.equal(p.address, "hadar@example.com");
  assert.equal(p.body, "תודה רבה");
  assert.ok(p.subject.startsWith("Re:"));
});

test("invented name is dropped", async () => {
  const f = setup();
  f.plans["תביא מיילים חדשים"] = { action: "list", service: "gmail", person: "משה", unread: true };
  await ask(null, "תביא מיילים חדשים");
  assert.ok(!last(f.queries).includes("from:") && last(f.queries).includes("is:unread"));
});

test("new command replaces pending", async () => {
  const f = setup();
  f.plans["שלח להדר מייל שלום"] = { action: "send", person: "הדר", body: "שלום" };
  f.plans["שלח להדר מייל שאני מאחר"] = { action: "send", person: "הדר", body: "אני מאחר" };
  const r = await ask(null, "שלח להדר מייל שלום");
  const r2 = await ask(r.session_id, "שלח להדר מייל שאני מאחר");
  assert.equal(r2.pending_action.body, "אני מאחר");
  assert.deepEqual(f.sent, []);
});

test("never email automated address", async () => {
  const f = setup();
  patch(gmail, "searchPeople", async () => [{ name: "א המחסלת (via Google Chat)", email: "chat-noreply@google.com" }]);
  f.plans["שלח לא המחסלת מייל שזה עובד"] = { action: "send", service: "gmail", person: "א המחסלת", body: "זה עובד" };
  const r = await ask(null, "שלח לא המחסלת מייל שזה עובד");
  assert.ok(!("pending_action" in r));
  assert.deepEqual(f.sent, []);
});

test("missing body is asked", async () => {
  const f = setup();
  f.plans["תשלח הודעה לדני"] = { action: "send", person: "דני" };
  const r = await ask(null, "תשלח הודעה לדני");
  assert.ok(r.reply.includes("מה לכתוב"));
  const r2 = await ask(r.session_id, "שאני מאחר");
  assert.equal(r2.pending_action.body, "אני מאחר");
});

test("AI down falls back to rules", async () => {
  const f = setup();
  f.aiDown = true;
  const r = await ask(null, "יש לי מיילים חדשים?");
  assert.ok(r.reply.includes("Hadar Cohen"), r.reply);
});

test("repeat", async () => {
  setup();
  const r = await ask(null, "שלום");
  const r2 = await ask(r.session_id, "תחזור על זה");
  assert.equal(r2.reply, r.reply);
});

test("normalize plan: service from words, not model", () => {
  assert.equal(planner.normalizePlan({ action: "list", service: "chat" }, "יש לי מיילים חדשים?").service, "gmail");
  assert.equal(planner.normalizePlan({ action: "list", service: "gmail", person: "המחסלת" }, "מה המחסלת כתבה לי?").service, "auto");
});

test("full sentence after who-question is a new request", async () => {
  const f = setup();
  f.plans["תשלח הודעה"] = { action: "send" };
  f.plans["מה הדר כתבה לי?"] = { action: "list", person: "הדר", count: 1 };
  const r = await ask(null, "תשלח הודעה");
  assert.ok(r.reply.includes("למי"));
  const r2 = await ask(r.session_id, "מה הדר כתבה לי?");
  assert.ok(r2.reply.includes("פגישה מחר"));
});

test("person question while other message shown", async () => {
  const f = setup();
  f.plans["מה דני כתב בצאט?"] = { action: "list", service: "chat", person: "דני" };
  f.plans["מה הדר רוצה ממני?"] = { action: "ask_about_current" };
  const r = await ask(null, "מה דני כתב בצאט?");
  const r2 = await ask(r.session_id, "מה הדר רוצה ממני?");
  assert.ok(r2.reply.includes("פגישה מחר"), r2.reply);
});

test("person from question", () => {
  assert.equal(planner.personFromQuestion("מה אשר רוצה ממני?"), "אשר");
  assert.equal(planner.personFromQuestion("מה הוא רוצה?"), null);
  assert.equal(planner.personFromQuestion("מה אשר כתב לי?"), "אשר");
});

test("AI-shortened body is restored from user's words", async () => {
  const f = setup();
  const text = "תשלח להדר מייל שאני מגיע בעוד חצי שעה, ותגיד לה להביא את המסמכים";
  f.plans[text] = { action: "send", person: "הדר", body: "אני מגיע בעוד חצי שעה" };
  const r = await ask(null, text);
  assert.equal(r.pending_action.body, "אני מגיע בעוד חצי שעה, ותגיד לה להביא את המסמכים");
});

test("unknown recipient keeps body and accepts spoken email", async () => {
  const f = setup();
  f.plans["ITAMARNOISHTAT תשלח לו הודעה שאני בא"] = { action: "send", person: "ITAMARNOISHTAT", body: "אני בא" };
  const r = await ask(null, "ITAMARNOISHTAT תשלח לו הודעה שאני בא");
  assert.ok(r.reply.includes("כתובת מייל"), r.reply);
  const r2 = await ask(r.session_id, "זה המייל שלו ושטרודל ג'ימייל נקודה כום");
  assert.ok(r2.pending_action, r2.reply);
  assert.equal(r2.pending_action.address, "itamarnoishtat@gmail.com");
  assert.equal(r2.pending_action.body, "אני בא");
  assert.deepEqual(f.sent, []);
});

test("subject is short and whole", () => {
  assert.equal(manager.makeSubject("אני מגיע בעוד חצי שעה, ותגיד לו שיביא את המפתחות"), "אני מגיע בעוד חצי שעה");
  assert.equal(manager.makeSubject("שלום אשר רציתי לעדכן שהפרויקט מוכן לגמרי היום"), "שלום אשר רציתי לעדכן שהפרויקט מוכן...");
});

test("unread read starts from oldest and continues", async () => {
  const f = setup();
  f.plans["תקריא לי את המיילים החדשים"] = { action: "read", service: "gmail", unread: true };
  const r = await ask(null, "תקריא לי את המיילים החדשים");
  assert.ok(r.reply.includes("מתחיל מהישן") && r.reply.includes("חשבונית") && r.reply.endsWith("לעבור להבא?"), r.reply);
  const r2 = await ask(r.session_id, "כן");
  assert.ok(r2.reply.includes("פגישה מחר") && !r2.reply.includes("לעבור להבא"));
});

test("list then yes reads from first shown", async () => {
  const f = setup();
  f.plans["תביא מיילים"] = { action: "list", service: "gmail", count: 2 };
  const r = await ask(null, "תביא מיילים");
  assert.ok(r.reply.endsWith("להתחיל להקריא מהראשון?"));
  const r2 = await ask(r.session_id, "כן");
  assert.ok(r2.reply.includes("חשבונית") && r2.reply.endsWith("לעבור להבא?"));
  const r3 = await ask(r.session_id, "הבא");
  assert.ok(r3.reply.includes("פגישה מחר") && r3.reply.includes("גוף ההודעה המלא"));
});

test("chat unread is marked read until last heard", async () => {
  const f = setup();
  const marked = [];
  patch(gchat, "unreadMessages", async () => CHAT_MSGS.map((m) => ({ ...m })));
  patch(gchat, "markReadUntil", async (uid, space, t) => { marked.push([space, t]); });
  f.plans["יש הודעות חדשות בצאט?"] = { action: "list", service: "chat", unread: true, count: 5 };
  const r = await ask(null, "יש הודעות חדשות בצאט?");
  assert.ok(r.reply.includes("מה קורה") && !r.reply.includes("הכל טוב"));
  assert.deepEqual(marked, [["spaces/A", "2026-12-09T10:00:00Z"]]);
});

test("recent chat list excludes my own messages", async () => {
  const f = setup();
  patch(gchat, "searchMessages", async () => CHAT_MSGS.map((m) => ({ ...m })));
  f.plans["מה חדש בצאט?"] = { action: "list", service: "chat", count: 5 };
  const r = await ask(null, "מה חדש בצאט?");
  assert.ok(r.reply.includes("מה קורה") && !r.reply.includes("הכל טוב"));
});

test("read asks then shows links", async () => {
  const f = setup();
  patch(gmail, "getMessage", async (uid, id) => ({ ...MAILS.find((m) => m.id === id), body: "ראה https://example.com/x",
    links: [{ url: "https://example.com/x", label: "example.com/x" }] }));
  f.plans["תקריא לי את המיילים החדשים"] = { action: "read", service: "gmail", unread: true };
  const r = await ask(null, "תקריא לי את המיילים החדשים");
  assert.ok(r.reply.endsWith("קישור אחד. להציג אותם?") && !("links" in r));
  const r2 = await ask(r.session_id, "כן");
  assert.equal(r2.links[0].url, "https://example.com/x");
  assert.ok(r2.reply.endsWith("לעבור להבא?"));
  const r3 = await ask(r.session_id, "כן");
  assert.ok(r3.reply.includes("פגישה מחר"));
});

test("read links declined", async () => {
  const f = setup();
  patch(gmail, "getMessage", async (uid, id) => ({ id, from: "Hadar Cohen", from_email: "hadar@example.com", subject: "ס",
    date: "2026-12-09T10:00:00+00:00", timestamp: 1, unread: true, body: "גוף", links: [{ url: "https://a.com", label: "a.com" }] }));
  f.plans["תקריא לי את המיילים החדשים"] = { action: "read", service: "gmail", unread: true };
  const r = await ask(null, "תקריא לי את המיילים החדשים");
  const r2 = await ask(r.session_id, "לא");
  assert.ok(r2.reply.includes("בלי קישורים") && !r2.links);
});

test("sessions are private to their owner", async () => {
  setup();
  const r = await ask(null, "שלום");
  const other = await manager.handle("someoneelse1", r.session_id, "תחזור על זה");
  assert.notEqual(other.session_id, r.session_id);
});
