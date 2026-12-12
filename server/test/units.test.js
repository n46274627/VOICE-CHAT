"use strict";
/** בדיקות יחידה: שמות, כללים, פקודות, ניסוח, קישורים, זמנים, ימות. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { skeleton, score, rankCandidates, isAmbiguous, seqRatio } = require("../src/names");
const rules = require("../src/conversation/rules");
const commands = require("../src/conversation/commands");
const speak = require("../src/conversation/speak");
const links = require("../src/services/links");
const gmail = require("../src/services/gmail");
const { isoShift } = require("../src/util");
const { ttsText } = require("../src/routes/yemot");

test("difflib ratio matches python", () => {
  assert.equal(seqRatio("abcd", "bcde"), 0.75);
  assert.equal(Math.round(seqRatio("hadar", "hadas") * 1000) / 1000, 0.8);
  assert.equal(seqRatio("", ""), 1);
});

test("hebrew/english phonetic", () => {
  assert.equal(skeleton("הדר"), "hdr");
  assert.equal(skeleton("Hadar"), "hdr");
  assert.ok(score("הדר", "Hadar Cohen", "hadar@x.com") >= 0.9);
  assert.ok(score("יוסי", "Yossi") >= 0.78);
  assert.ok(score("הדר", "Michael Brown", "mb@x.com") < 0.78);
});

test("ambiguous names; exact beats soundalike", () => {
  const r = rankCandidates("יוסי", [{ name: "Yossi Levi", email: "a@x" }, { name: "Yossi Mizrahi", email: "b@x" }]);
  assert.ok(r.length === 2 && isAmbiguous(r));
  const r2 = rankCandidates("אשר", [{ name: "אשר נוישטט", email: "a@x.com" }, { name: "אישור על קבלת תשובה", email: "b@x.com" }]);
  assert.ok(r2[0].email === "a@x.com" && !isAmbiguous(r2));
});

test("classify reply", () => {
  const c = rules.classifyReply;
  assert.equal(c("כן שלח"), "confirm");
  assert.equal(c("כן"), "confirm");
  assert.equal(c("לא משנה"), "cancel");
  assert.equal(c("אל תשלח"), "cancel");
  assert.equal(c("תבטל"), "cancel");
  assert.equal(c("לא"), "cancel");
  assert.equal(c("תשנה לעשרים דקות"), "edit");
  assert.equal(c("לא, תכתוב עשרים דקות"), "edit");
  assert.equal(c("מה השעה"), "other");
});

test("parse choice", () => {
  const opts = [{ name: "Yossi Levi", email: "a@x" }, { name: "Yossi Mizrahi", email: "b@x" }];
  assert.equal(rules.parseChoice("השני", opts), 1);
  assert.equal(rules.parseChoice("1", opts), 0);
  assert.equal(rules.parseChoice("מזרחי", opts), 1);
});

test("quick intent", () => {
  assert.equal(rules.quickIntent("תקרא אותו").intent, "read_current");
  assert.equal(rules.quickIntent("עכשיו תביא את הקודם").intent, "previous");
  assert.equal(rules.quickIntent("הבא").intent, "next");
  assert.equal(rules.quickIntent("תחזור על זה").intent, "repeat");
  assert.equal(rules.quickIntent("לא משנה").intent, "cancel");
  assert.equal(rules.quickIntent("תביא לי את המייל האחרון מהדר"), null);
});

test("automated addresses", () => {
  assert.ok(gmail.isAutomated("forms-receipts-noreply@google.com"));
  assert.ok(gmail.isAutomated("no-reply@x.com"));
  assert.ok(!gmail.isAutomated("an3152616@gmail.com"));
});

const p = commands.parse;
test("commands: from person", () => {
  let r = p("תביא לי את המייל האחרון מהדר");
  assert.deepEqual([r.intent, r.person, r.count], ["from_person", "הדר", 1]);
  r = p("מה קיבלתי מיוסי?");
  assert.deepEqual([r.intent, r.person], ["from_person", "יוסי"]);
  r = p("יש הודעות מדני בצאט");
  assert.deepEqual([r.intent, r.service, r.person], ["from_person", "chat", "דני"]);
});

test("commands: unread and recent", () => {
  assert.equal(p("יש לי מיילים חדשים?").intent, "unread");
  const r = p("יש לי הודעות חדשות בגוגל צ'אט?");
  assert.deepEqual([r.intent, r.service], ["unread", "chat"]);
  const r2 = p("תביא לי את חמשת המיילים האחרונים");
  assert.deepEqual([r2.intent, r2.count], ["list_recent", 5]);
});

test("commands: topic and search", () => {
  const r = p("תחפש מיילים בנושא חשבונית");
  assert.deepEqual([r.intent, r.topic], ["search_topic", "חשבונית"]);
  const r2 = p("תחפש הודעה שמדברת על הפגישה");
  assert.ok(r2.intent === "search_body" && r2.query.includes("פגישה"));
});

test("commands: send and reply", () => {
  let r = p("שלח להדר מייל שאני מגיע בעוד עשר דקות");
  assert.deepEqual([r.intent, r.person, r.body, r.service], ["send_message", "הדר", "אני מגיע בעוד עשר דקות", "gmail"]);
  r = p("שלח ליוסי הודעה בצאט שאני בדרך");
  assert.deepEqual([r.service, r.person, r.body], ["chat", "יוסי", "אני בדרך"]);
  assert.equal(p("שלח להדר מייל שלום מה שלומך").body, "שלום מה שלומך");
  assert.equal(p("תשלח מייל לרינה").intent, "send_message");
  r = p("תענה לה שאני מסכים");
  assert.deepEqual([r.intent, r.body], ["reply", "אני מסכים"]);
  r = p("תשלח לו תשובה שאני אחזור אליו מחר");
  assert.deepEqual([r.intent, r.body], ["reply", "אני אחזור אליו מחר"]);
  assert.equal(p("שלום, מה נשמע?"), null);
});

test("speak: when, clean body, list reply", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  assert.ok(speak.when("2026-12-10T08:00:00+00:00", now).startsWith("היום"));
  assert.ok(speak.when("2026-12-09T08:00:00+00:00", now).startsWith("אתמול"));
  const c = speak.cleanBody("שלום\nראה https://x.com/a\n\nOn Mon, Dec 1 2026 Hadar wrote:\n> old");
  assert.ok(c.includes("(קישור)") && !c.includes("old"));
  const out = speak.listReply([{ from: "Hadar Cohen", subject: "פגישה", date: "2026-12-10T08:00:00+00:00", snippet: "נתראה" }], 1, "gmail");
  assert.ok(out.includes("Hadar Cohen") && out.includes("פגישה") && out.includes("נתראה"));
});

test("body strips connecting she only", () => {
  assert.equal(commands.body("שקיבלתי, תודה"), "קיבלתי, תודה");
  assert.equal(commands.body("שלום מה שלומך"), "שלום מה שלומך");
  assert.equal(commands.body("שבת שלום"), "שבת שלום");
});

test("anchor body keeps user's full words", () => {
  const t = "תשלח לאשר שאני מגיע בעוד חצי שעה, ותגיד לו שיביא את המפתחות";
  assert.equal(commands.anchorBody("אני מגיע בעוד חצי שעה", t), "אני מגיע בעוד חצי שעה, ותגיד לו שיביא את המפתחות");
  assert.equal(commands.anchorBody("הכל מסודר", "תשלח לאשר מייל שהכל מסודר"), "הכל מסודר");
  assert.equal(commands.anchorBody("אני בדרך", "תכתוב לדני שאני בדרך בצאט"), "אני בדרך");
  assert.equal(commands.anchorBody("שלום מה שלומך", "שלח לרינה שלום מה שלומך"), "שלום מה שלומך");
  assert.equal(commands.anchorBody("משהו אחר", "שלח לרינה שלום"), null);
});

test("spoken email", () => {
  assert.equal(commands.findEmail("itamar שטרודל ג'ימייל נקודה קום"), "itamar@gmail.com");
  assert.equal(commands.findEmail("ITAMAR at gmail dot com"), "itamar@gmail.com");
  assert.equal(commands.findEmail("dani.k@walla.co.il"), "dani.k@walla.co.il");
  assert.equal(commands.findEmail("שלום מה שלומך"), null);
});

test("guess my chat name", () => {
  // הפונקציה פנימית - בודקים דרך הלוגיקה של שמות השיחות
  const chat = require("../src/services/chat");
  assert.equal(typeof chat.myNames, "function");
});

test("links extract plain + html, dedup, safe", () => {
  const out = links.extract("תראה https://www.example.com/a/b?x=1. וגם javascript:alert(1)",
    '<a href="https://www.example.com/a/b?x=1">x</a> <a href="https://docs.google.com/d/1">d</a>');
  assert.deepEqual(out.map((l) => l.url), ["https://www.example.com/a/b?x=1", "https://docs.google.com/d/1"]);
  assert.equal(out[0].label, "example.com/a/b");
});

test("gmail address parsing", () => {
  assert.deepEqual(gmail.parseAddr('"Hadar Cohen" <Hadar@X.com>'), ["Hadar Cohen", "Hadar@X.com"]);
  assert.deepEqual(gmail.parseAddr("a@b.com"), ["", "a@b.com"]);
  assert.equal(gmail.getAddresses('"Cohen, Hadar" <h@x.com>, Yossi <y@x.com>').length, 2);
});

test("microsecond time shift", () => {
  assert.equal(isoShift("2026-12-09T10:00:00.123456Z", -1), "2026-12-09T10:00:00.123455Z");
  assert.equal(isoShift("2026-12-09T10:00:00Z", -1), "2026-12-09T09:59:59.999999Z");
  assert.equal(isoShift("2026-12-09T10:00:00.5Z", -1000000), "2026-12-09T09:59:59.500000Z");
});

test("yemot tts cleaning", () => {
  const t = ttsText("שלום. זה-טסט=1&2 https://a.com/x");
  for (const ch of [".", "-", "=", "&"]) assert.ok(!t.includes(ch), t);
  assert.ok(t.includes("קישור"));
});
