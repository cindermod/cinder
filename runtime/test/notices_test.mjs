// Node test: how long a notice stays (@api/Notices). Until the user closes it, its plugin is switched off, or, when it is
// about an account, somebody else signs in. Made-up names and ids. The bar itself: test/notice_native_test.cpp.
// Run: node runtime/test/notices_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const up = [], cleared = [], on = new Set(["Alpha", "Beta"]);
const settings = new Map([["Cinder.welcomeSeen", "true"]]);
const C = bootCinder({
    pluginEnabled: name => on.has(name), settingGet: (p, k) => settings.get(`${p}.${k}`),
    noticeShow: (id, text, button, colour, account) => !!up.push({ id, text, account }), noticeClear: id => cleared.push(id),
});
const { showNotice, noticesQueue } = await bundle("@api/Notices", { imports: BOOT_IMPORTS });
const wait = () => new Promise(setImmediate);
const texts = () => up.splice(0).map(n => [n.text, n.account]);
const as = (plugin, notice) => C.runAs(plugin, () => showNotice(notice));
const ready = id => C.flux("READY", JSON.stringify({ d: { user: { id, username: "alice" }, session_id: `s${id}` } }));
const close = () => C.noticeEvent(last, "close");
let last = 0;
const seen = () => { last = up.at(-1)?.id ?? last; return texts(); };

as("Alpha", { message: "before a sign-in" });
check("a plugin's, nobody known to be signed in: for one account, not known which", seen(), [["before a sign-in", "0"]]);
ready("100000000000000001");
await wait();
check("the first sign-in: it stays", [cleared.length, noticesQueue.length], [0, 0]);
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
done();
