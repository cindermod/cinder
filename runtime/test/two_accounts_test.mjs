// Node test: two accounts connected at once (js/cinder/accounts.js, js/cinder/rest.js): the core refuses every change a
// plugin asks for, and Cinder says it once per plugin, in the notice bar or as a toast. Made-up names and ids.
// Run: node runtime/test/two_accounts_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { bootCinder, bundle, check, done, ok, R } from "./harness.mjs";

const REASON = "two accounts are connected";
let accounts = 2, bar = true, canToast = true;
const notices = [], cleared = [], toasts = [], logs = [], asked = [];
const C = bootCinder({
    pluginEnabled: () => true, log: (level, text) => logs.push(`${level} ${text}`),
    accountsConnected: () => accounts,
    noticeShow: (id, text) => bar && !!notices.push([id, text]), noticeClear: id => cleared.push(id),
    toast: text => canToast && !!toasts.push(text), notify: (title, body) => toasts.push(`notify ${body}`),
    rest: (id, method, url) => {
        asked.push(`${method} ${url}`);
        const refused = method !== "GET" && accounts > 1;
        setImmediate(() => globalThis.__cinderRestDone(id, refused ? "0" : "200", refused ? "" : "{}", refused ? REASON : ""));
        return true;
    },
});
const [{ RestAPI }, { onAccountsChange, twoAccounts }, { showNotice, popNotice }] =
    await bundle(["js/cinder/rest.js", "js/cinder/accounts.js", "js/@api/Notices.js"]);

const as = (plugin, method, more) => C.runAs(plugin, () => RestAPI[method]({ url: "/channels/123456789012345678/messages", body: {}, ...more }).then(() => "sent", e => e));
const texts = () => notices.map(n => n[1]);
const fresh = async () => { accounts = 1; C.accountsChanged(); await popNotice(); accounts = 2; C.accountsChanged(); for (const l of [notices, cleared, toasts, logs]) l.length = 0; };

ok("the core gives the reason that rest.js knows", fs.readFileSync(path.join(R, "core/js.cpp"), "utf8").includes(`call_cinder("restDone", {id, "0", "", "${REASON}"})`));
check("two accounts", twoAccounts(), true);
check("reading goes on, and nothing is said", [await as("A", "get"), notices.length], ["sent", 0]);
const e = await as("A", "post");
check("a change: refused, and the plugin can tell why", [e.twoAccounts, e.ok, e.status], [true, false, 0]);
check("... said with the plugin's name", [notices.length, texts()[0].startsWith("A couldn't make a change: two accounts are connected")], [1, true]);
await as("A", "patch"); await as("A", "del"); await as("A", "put");
check("... once, not per try", [notices.length, toasts.length], [1, 0]);
await as("B", "post");
check("another plugin, while that is in the bar: a toast at once", [toasts.length, toasts[0]?.startsWith("B couldn't")], [1, true]);
await as("B", "post", { refused: "B did not do it." });
check("in the plugin's own words", toasts[1], "B did not do it.");
await as(null, "post");
check("nobody's: said without a name", toasts[2]?.startsWith("A plugin couldn't"), true);
check("the log: no ids", [logs.some(l => l.includes("a change by A was not made")), logs.some(l => /\d{6}/.test(l))], [true, false]);

const heard = [];
const stop = C.runAs("A", () => onAccountsChange(() => heard.push([C.currentOwner(), twoAccounts()])));
accounts = 1; C.accountsChanged(); await popNotice();
check("one is left: the notice goes, and none of those that waited comes", [cleared.length, notices.length], [1, 1]);
check("... plugins hear it, as themselves", heard, [["A", false]]);
check("... and changes go out", await as("A", "post"), "sent");
stop(); accounts = 2; C.accountsChanged();
check("no more after it is taken away", heard.length, 1);
await as("A", "post");
check("the next time: said again", notices.length, 2);

await fresh();
C.runAs("C", () => showNotice("C's own notice"));
await as("A", "post");
check("somebody else's notice is up: a toast, and that one stays", [texts(), toasts.length, cleared.length], [["C's own notice"], 1, 0]);
accounts = 1; C.accountsChanged(); await popNotice();
check("... after it, nothing old comes", texts(), ["C's own notice"]);

bar = false;
await fresh();
await as("A", "post"); await as("A", "post");
check("no notice bar: a toast, once", [toasts.length, toasts[0]?.startsWith("A couldn't")], [1, true]);
canToast = false;
await fresh();
await as("A", "post");
check("neither: a notification", [toasts.length, toasts[0]?.startsWith("notify A couldn't")], [1, true]);

const old = bootCinder({ pluginEnabled: () => true });
const [m] = await bundle(["js/cinder/accounts.js"]);
check("a host that doesn't know: one account, and any may be connected", [!!old, m.twoAccounts(), m.isConnected("1")], [true, false, true]);
done();
