// Node test: ClearURLs through the real cinder.js: links are cleaned, and the rules are loaded again after a
// failed start. Run: node runtime/test/clearurls_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000, hold = false;
const fetched = [], waiting = [], slots = new Map(), log = [];
const RULES = JSON.stringify({ providers: {
    broken: { urlPattern: "(" },
    twitter: { urlPattern: "^https?:\\/\\/(?:[a-z0-9-]+\\.)*?twitter\\.com", completeProvider: false, rules: ["s", "t"], exceptions: ["^https:\\/\\/twitter\\.com\\/keep"] },
    globalRules: { urlPattern: ".*", rules: ["utm_[a-z]+"], rawRules: ["\\/ref=[^/?]*"] },
} });
let answer = () => ["200", "", RULES];
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, log: (level, text) => log.push(`${level} ${text}`),
    uiSet: (slot, json) => { if (json) slots.set(slot, json); else slots.delete(slot); },
    fetch: (id, method, url) => {
        fetched.push(url);
        const [status, error, body] = answer();
        waiting.push(() => globalThis.__cinderFetchDone(id, status, error, "HTTP/1.1\r\n", new TextEncoder().encode(body).buffer));
        if (!hold) setImmediate(waiting.pop());
        return true;
    },
});
const { default: Plugin } = await bundle("plugins/clearURLs/index.ts", { imports: BOOT_IMPORTS });
const wait = async ms => { now += ms; C.tick(); for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const seconds = async n => { for (let i = 0; i < n; i++) await wait(1000); };
const send = content => { const m = { content }; Plugin.onBeforeMessageSend("1", m); return m.content; };
const DIRTY = "look https://twitter.com/a/status/1?s=20&utm_source=x&id=5.", CLEAN = "look https://twitter.com/a/status/1?id=5.";
const status = async () => {
    C.settingsExpanded("ClearURLs", true);
    await wait(300);
    const text = [...slots].filter(([k]) => k.startsWith("setting:ClearURLs")).map(([, v]) => v).join();
    C.settingsExpanded("ClearURLs", false);
    return text;
};
const line = async () => (await status()).includes("The rules aren't loaded yet");
const offline = () => ["0", "no internet", ""], good = answer;

// ---- as always ----
C.sync();
await wait(0);
check("loaded once", fetched, ["https://raw.githubusercontent.com/ClearURLs/Rules/master/data.min.json"]);
check("... which the log says, once", log.filter(l => /rules loaded, [1-9]\d* providers/.test(l)).length, 1);
check("a link is cleaned, the rest stays", send(DIRTY), CLEAN);
// A short rule like "s" must not also match "status", "offset" or "tags".
const mixed = "https://twitter.com/a?status=7&s=x&offset=2&T=x&tags=js&ref_utm_id=ok&utm_id=gone&s=y";
const kept = "https://twitter.com/a?status=7&offset=2&tags=js&ref_utm_id=ok";
check("match whole parameter names on send", send(mixed), kept);
const edited = { content: mixed };
Plugin.onBeforeMessageEdit("1", "2", edited);
check("match whole parameter names on edit", edited.content, kept);
check("an overlapping name alone keeps the original spelling", send("https://TWITTER.com/a?status=7"), "https://TWITTER.com/a?status=7");
check("raw rules, exceptions, no link", [send("https://a.example/x/ref=abc?utm_source=1&b=2"), send("https://twitter.com/keep?s=1"), send("s=1 utm_source=2")], ["https://a.example/x?b=2", "https://twitter.com/keep?s=1", "s=1 utm_source=2"]);
check("rules that can't be read are left out, with their name in the log", log.filter(l => l.includes("left out the rules for broken")).length, 1);
check("settings show a successful load without the warning", [(await status()).includes("Rules loaded."), await line()], [true, false]);
check("the panel names GitHub only once and keeps both disclosures",
    [Plugin.privacy.map(p => p.text).join(" ").includes("GitHub"), Plugin.security.map(p => p.text).join(" ").includes("GitHub"),
     Plugin.security.some(p => p.text.includes("send or edit"))], [true, false, true]);
await seconds(3600);
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [], users: [], private_channels: [] } }));
await seconds(10);
check("and never loaded again", fetched.length, 1);
check("a link with nothing to remove stays as it was typed", send("https://EXAMPLE.test:443?x=5"), "https://EXAMPLE.test:443?x=5");

// ---- started without internet ----
const edit = content => { const m = { content }; Plugin.onBeforeMessageEdit("1", "2", m); return m.content; };
const ODD = "https://EXAMPLE.test:443?x=5 and https://twitter.com?s=1";
const start = async () => { Plugin.stop(); await seconds(10); fetched.length = 0; Plugin.start(); await wait(0); };
answer = offline;
await start();
check("no internet: links stay as they are, and the settings say so", [send(DIRTY), await line(), fetched.length], [DIRTY, true, 1]);
check("no other form of a link either, sent or edited", [send(ODD), edit(ODD)], [ODD, ODD]);
await seconds(600);
const ten = fetched.length;
await seconds(3600);
check("it goes on trying, with growing pauses", [ten >= 6 && ten <= 9, fetched.length - ten >= 11 && fetched.length - ten <= 13], [true, true]);
answer = good;
await seconds(301);
check("the internet is back: loaded without a restart", [send(DIRTY), await line()], [CLEAN, false]);
check("recovering replaces the waiting message", (await status()).includes("Rules loaded."), true);
for (const [name, bad] of [["an error of the server, whatever is in it", () => ["500", "", RULES.replace("utm_", "nothing_")]], ["something else than rules", () => ["200", "", "<html>"]], ["an empty list", () => ["200", "", '{"providers":{}}']], ["no list", () => ["200", "", "null"]],
    ["an empty provider", () => ["200", "", '{"providers":{"empty":{}}}']], ["rules without a pattern", () => ["200", "", '{"providers":{"a":{"rules":["^id$"]},"b":{"urlPattern":" ","rules":["^id$"]},"c":{"urlPattern":5,"rules":["^id$"]}}}']],
    ["a pattern without usable rules", () => ["200", "", '{"providers":{"a":{"urlPattern":".*","rules":["", " ", null, 5, "("],"rawRules":[""]}}}']], ["rules that aren't a list", () => ["200", "", '{"providers":{"a":{"urlPattern":".*","rules":"id"}}}']]]) {
    answer = bad;
    await start();
    const before = [send(DIRTY), await line()];
    answer = good;
    await seconds(6);
    check(`${name}: tried again`, [before, send(DIRTY)], [[DIRTY, true], CLEAN]);
}

// ---- some rules can be used, others not ----
answer = () => ["200", "", JSON.stringify({ providers: {
    everywhere: { rules: ["^page$"] }, blank: { urlPattern: ".*", rules: ["", "^gone$"] },
    exception: { urlPattern: ".*", rules: ["^keep$"], exceptions: ["https://fine.example", "("] },
} })];
await start(); await wait(0);
check("only those with a pattern, without blank rules, and none without its exceptions", [send("https://example.test/?page=2&gone=1&keep=3"), await line()], ["https://example.test/?page=2&keep=3", false]);

// ---- a cleaned link goes to the same site ----
answer = () => ["200", "", JSON.stringify({ providers: {
    host: { urlPattern: "shop\\.example", rawRules: ["\\.example(?=\\.)", "/r(?=/)"] }, port: { urlPattern: "port\\.test", rawRules: [":8080"] },
    scheme: { urlPattern: "secure\\.test", rawRules: ["(?<=^http)s"] }, all: { urlPattern: "nothing\\.test", rawRules: ["https?://"] }, rest: { urlPattern: ".*", rules: ["utm_[a-z]+"] },
} })];
await start(); await wait(0);
const SAME = ["https://shop.example.test/a?b=1&utm_x=2", "https://port.test:8080/?b=1&utm_x=2", "https://secure.test/?b=1&utm_x=2", "https://nothing.test/?b=1&utm_x=2"];
check("a rule that would change where a link goes: the link stays as it was typed", SAME.map(send), SAME);
check("... and in the path it is used", send("https://www.shop.example/r/a?b=1&utm_x=2"), "https://www.shop.example/a?b=1");

// ---- when Discord is connected again, and when a link is sent ----
for (const [name, does] of [["RESUMED", () => C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} }))], ["READY", () => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [], users: [], private_channels: [] } }))], ["a link is sent", () => send(DIRTY)]]) {
    answer = offline;
    await start();
    await seconds(1000);   // the pause is long by now
    answer = good;
    const before = fetched.length;
    does();
    await wait(0); await wait(0);
    check(`${name}: tried at once`, [fetched.length - before <= 1, send(DIRTY)], [true, CLEAN]);
}
answer = offline;
await start();
await seconds(1000);
const flapping = fetched.length;
for (let i = 0; i < 50; i++) { C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} })); send(DIRTY); await wait(100); }
check("a connection that comes and goes: not more than one in five seconds", fetched.length - flapping <= 2, true);

answer = offline;
await start();
for (let i = 0; i < 20; i++) { Plugin.stop(); await wait(10); Plugin.start(); await wait(15); }
check("off and on again and again after a failure: no more than one in five seconds", fetched.length, 1);
await seconds(5);
check("and then it is tried", fetched.length, 2);

// ---- switched off ----
hold = true; answer = good;
await start();
Plugin.stop();
let drawn = 0;
const { uiSchedule } = C;
C.uiSchedule = () => { drawn++; };
waiting.shift()();
await wait(0);
C.uiSchedule = uiSchedule;
check("rules that arrive after switching off change nothing", [Plugin.rules.length, send(DIRTY), drawn, await line()], [0, DIRTY, 0, false]);
await seconds(1000);
check("and nothing more is loaded", fetched.length, 1);
Plugin.start(); await wait(0);
check("on again: loaded again", fetched.length, 2);
Plugin.stop(); await wait(100); Plugin.start(); await wait(100); Plugin.stop(); Plugin.start(); await wait(0);
check("off and on while it loads: no second one", fetched.length, 2);
await seconds(20);
send(DIRTY); C.flux("RESUMED", JSON.stringify({ op: 0, t: "RESUMED", d: {} })); Plugin.stop(); Plugin.start(); await seconds(10);
check("a slow answer: still no second one, whatever happens", fetched.length, 2);
waiting.shift()();
await wait(0);
check("and its rules are used", send(DIRTY), CLEAN);
hold = true; answer = good;
await start();
await wait(100); Plugin.stop(); await wait(100); Plugin.start(); await wait(100);
waiting.shift()();
await wait(0);
const cleaned = send(DIRTY);
hold = false;
await seconds(600);
check("off and on during a load that then succeeds: no timer is left, nothing more is loaded", [cleaned, fetched.length], [CLEAN, 1]);
hold = true; answer = offline;
await start();
await wait(100); Plugin.stop(); await wait(100); Plugin.start(); await wait(100);
waiting.shift()();
hold = false;
await wait(0);
await seconds(4);
const early = fetched.length;
await seconds(2);
check("and that then fails: tried again once, after the pause", [early, fetched.length], [1, 2]);
await start();
Plugin.stop();
await seconds(1000);
check("off between two tries: no more", fetched.length, 1);
const stopped = await status();
check("off has its own status and makes no request", [stopped.includes("ClearURLs is off."), stopped.includes("Rules loaded."), fetched.length], [true, false, 1]);
done();
