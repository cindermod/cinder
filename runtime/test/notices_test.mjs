// Node test: how long a notice stays (@api/Notices). Until the user closes it, its plugin is switched off, or, when it is
// about an account, somebody else signs in. Made-up names and ids. The bar itself: test/notice_native_test.cpp.
// Run: node runtime/test/notices_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const up = [], cleared = [], on = new Set(["Alpha", "Beta"]);
const settings = new Map([["Cinder.welcomeSeen", "true"]]);
const C = bootCinder({
    pluginEnabled: name => on.has(name), settingGet: (p, k) => settings.get(`${p}.${k}`),
    noticeShow: (id, text, button, colour, account) => !!up.push({ id, text, account }), noticeClear: id => cleared.push(id),
}, { allowErrors: /Broken/ });
const { showNotice, noticesQueue } = await bundle("@api/Notices", { imports: BOOT_IMPORTS });
const { definePlugin } = C;
const wait = () => new Promise(setImmediate);
const texts = () => up.splice(0).map(n => [n.text, n.account]);
const as = (plugin, notice) => C.runAs(plugin, () => showNotice(notice));
const ready = id => C.flux("READY", JSON.stringify({ d: { user: { id, username: "alice" }, session_id: `s${id}` } }));
const close = () => C.noticeEvent(last, "close");
let last = 0;
const seen = () => { last = up.at(-1)?.id ?? last; return texts(); };

as("Alpha", { message: "before a sign-in" });
check("a plugin's, nobody known to be signed in: for one account, not known which", seen(), [["before a sign-in", "0"]]);
C.noticeEvent(last, "hidden");
ready("100000000000000001");
await wait();
check("the first sign-in: it stays", [cleared.length, noticesQueue.length], [0, 0]);
check("... asked for again, for that account now, as the bar it was in may be gone", seen(), [["before a sign-in", "100000000000000001"]]);
close();
as("Alpha", { message: "Bob removed you" });
as("Alpha", { message: "Carol removed you" });
as("Beta", { message: "an update", everyAccount: true });
as(null, { message: "the core's" });
check("a plugin's: only for the account it came from", seen(), [["Bob removed you", "100000000000000001"]]);
ready("100000000000000001");
await wait();
check("the same account again (a reconnect): it stays", [cleared.length, noticesQueue.length], [0, 3]);
ready("100000000000000002");
await wait();
check("another account: the plugin's go, the one that is up and the one that waits; the others come", [cleared.length, seen(), noticesQueue.length], [1, [["an update", null]], 1]);
close();
check("... one after the other", seen(), [["the core's", null]]);
close();

cleared.length = 0;
as("Alpha", { message: "Dave removed you" });
as("Alpha", { message: "Erin removed you" });
check("for the new account", seen(), [["Dave removed you", "100000000000000002"]]);
C.runAs(null, () => { for (const fn of C.httpInterceptors.get("req:POST /auth/logout") ?? []) fn({}, {}); });
await wait();
check("a log out: gone, also the one that waited", [cleared.length, seen(), noticesQueue.length], [1, [], 0]);

cleared.length = 0;
let closed = 0;
as("Alpha", { message: "one", onClosed: () => closed++ });
as("Beta", { message: "two" });
as("Alpha", { message: "three" });
seen();
for (const h of C.pluginHooks) h.stop?.({ name: "Alpha" });
await wait();
check("its plugin is switched off: its notices go, another's comes", [cleared.length, seen(), noticesQueue.length, closed], [1, [["two", "100000000000000002"]], 0, 0]);
close();

as("Alpha", { message: "four", onClosed: () => closed++ });
seen();
C.noticeEvent(last, "gone");
as("Alpha", { message: "five", onClosed: () => closed++ });
check("Discord wouldn't keep it: not closed by the user, and the next one comes", [closed, seen().map(t => t[0])], [0, ["five"]]);
close();
check("closed by the user", closed, 1);

// ---- no bar: a toast that nobody can click or close
{
    const show = globalThis.__native.noticeShow, toast = globalThis.__native.toast, how = [];
    globalThis.__native.noticeShow = () => false;
    globalThis.__native.toast = () => true;
    as("Alpha", { message: "toast", toast: true, onClosed: () => how.push("closed"), onToast: () => how.push("toast") });
    check("a toast is not a notice the user closed", how, ["toast"]);
    globalThis.__native.noticeShow = show;
    globalThis.__native.toast = toast;
}

// ---- a notice of an account that isn't up
cleared.length = 0;
let pressed = 0, shut = 0;
as("Alpha", { message: "hidden", buttonText: "OK", callback: ({ dismiss }) => { pressed++; dismiss(); } });
seen();
const away = last;
as("Beta", { message: "update", everyAccount: true });
C.noticeEvent(away, "hidden");
check("its account isn't up: it isn't taken back, and the next one doesn't wait for it", [cleared, seen()], [[], [["update", null]]]);
C.noticeEvent(away, "button");
await wait();
check("its account is back: its button works, and the other one stays", [pressed, cleared, seen()], [1, [away], []]);
close();
as("Alpha", { message: "hidden and closed", onClosed: () => shut++ });
seen();
const back = last;
C.noticeEvent(back, "hidden");
as("Beta", { message: "next", everyAccount: true });
C.noticeEvent(back, "close");
C.noticeEvent(back, "close");
check("closed when its account is back: once, and the other one stays", [shut, seen().map(t => t[0])], [1, ["next"]]);
close();
cleared.length = 0;
as("Alpha", { message: "hidden too" });
seen();
C.noticeEvent(last, "hidden");
ready("100000000000000001");
await wait();
check("somebody else signs in: a hidden one goes too", cleared, [last]);
ready("100000000000000002");
await wait();

// Back to the first account by a resume, without a READY
as("Alpha", { message: "about the second" });
seen();
cleared.length = 0;
C.intercept("send:6", JSON.stringify({ op: 6, d: { token: "x", session_id: "s100000000000000001" } }));
C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }));
await wait();
as("Alpha", { message: "about the first" });
check("another account resumes: the old notice goes, a new one is the resumed account's", [cleared.length, seen()], [1, [["about the first", "100000000000000001"]]]);
close();

// The bar turns out to be one Cinder can't use (another design of Discord's): each notice again as a notification, once
{
    cleared.length = 0;
    const said = [];
    let shown = 0;
    const { noticeShow, notify } = globalThis.__native;
    as("Beta", { message: "in the bar", buttonText: "Open", onShown: () => shown++ });
    as("Beta", { message: "waits" });
    seen();
    globalThis.__native.noticeShow = () => false;
    globalThis.__native.notify = (...a) => { said.push(a.find(x => /bar|waits/.test(String(x)))); return true; };
    C.noticeEvent(last, "off");
    await wait();
    check("... as notifications, in order", [said, shown, noticesQueue.length], [["in the bar (click: Open)", "waits"], 1, 0]);
    // One whose account isn't up and one that is in front: Discord's thread says it of both, each comes once and none is lost
    Object.assign(globalThis.__native, { noticeShow });
    said.length = 0;
    as("Beta", { message: "away from the bar" });
    seen();
    const away = last;
    C.noticeEvent(away, "hidden");
    as("Beta", { message: "in front of the bar", everyAccount: true });
    as("Beta", { message: "waits too" });
    seen();
    globalThis.__native.noticeShow = () => false;
    for (const id of [away, last, away, last]) C.noticeEvent(id, "off");
    await wait();
    check("... also a hidden one beside the one in front", [said, noticesQueue.length], [["away from the bar", "in front of the bar", "waits too"], 0]);
    Object.assign(globalThis.__native, { noticeShow, notify });
}

// A plugin that doesn't run
cleared.length = 0;
const ran = [];
const press = async () => { C.noticeEvent(last, "button"); await wait(); };
on.add("Broken").add("Off");
definePlugin({ name: "Broken", authors: [], start() {
    for (const message of ["b1", "b2"]) showNotice({ message, buttonText: "x", callback: () => ran.push(message) });
    throw new Error("no");
} });
C.sync();
await wait();
check("its start failed: its notices go", [seen().map(t => t[0]), cleared.length, noticesQueue.length], [["b1"], 1, 0]);
await press();
let late;
definePlugin({ name: "Off", authors: [], start() { late = C.claim(() => showNotice({ message: "late", buttonText: "x", callback: () => ran.push("late") })); } });
C.sync();
on.delete("Off");
C.sync();
C.callOwned(late);
as(null, { message: "the core's", buttonText: "x", callback: ({ dismiss }) => { ran.push("core"); dismiss(); } });
check("work it left behind shows one", seen().map(t => t[0]), ["late"]);
cleared.length = 0;
await press();
check("... its button runs nothing and takes it back, the next one comes", [ran, cleared.length, seen().map(t => t[0])], [[], 1, ["the core's"]]);
await press();
check("the core's own has no such owner: its button works", ran, ["core"]);
done();
