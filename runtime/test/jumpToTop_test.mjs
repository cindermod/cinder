// Node test: JumpToTop through the real cinder.js, with the native side faked. Run:
// node runtime/test/jumpToTop_test.mjs, or all tests: node runtime/test/run_all.mjs
// (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

// The native side: settings in a Map, REST answered from `rest` (url -> [status, body]), and the
// links __native.navigate was asked to open.
const stored = new Map(), held = [];
let hold = false, uncertain = false;
const rest = new Map(), navigated = [], restUrls = [];
const C = bootCinder({
    changesHeld: () => uncertain, now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        restUrls.push(`${method} ${url}`);
        if (hold && url.startsWith("/channels/200/messages?")) {
            held.push(message => globalThis.__cinderRestDone(id, 200, JSON.stringify([{ id: message }]), ""));
            return true;
        }
        const [st, body] = rest.get(url) ?? [404, "{}"];
        queueMicrotask(() => globalThis.__cinderRestDone(id, st, body, st >= 400 ? "http " + st : ""));
        return true;
    },
    navigate: path => { navigated.push(path); return true; },
});
// The plugin bundled after the modules Cinder loads at startup (core/js.cpp's boot list): they wire
// up plugin fields such as onBeforeMessageSend.
const M = await bundle("plugins/jumpToTop/index.tsx", { imports: BOOT_IMPORTS });
C.sync();   // starts enabled plugins

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [{ id: "100", owner_id: "1", roles: [{ id: "100", permissions: "3072" }], channels: [
        { id: "200", type: 0 }, { id: "300", type: 15 }, { id: "301", type: 11, parent_id: "300" }, { id: "201", type: 11, parent_id: "200" },
    ] }],
    private_channels: [{ id: "500", type: 1, recipient_ids: ["8"] }],
} }));

rest.set("/channels/200/messages?after=0&limit=1", [200, JSON.stringify([{ id: "777", channel_id: "200" }])]);
C.paneChannel("200");
await M.jumpToTop("200");
check("asks Discord for the channel's first message", restUrls.at(-1), "GET /channels/200/messages?after=0&limit=1");
check("server channel: opens it at that message", navigated.at(-1), "/channels/100/200/777");

rest.set("/channels/500/messages?after=0&limit=1", [200, JSON.stringify([{ id: "901" }])]);
C.paneChannel("500");
await M.jumpToTop("500");
check("DM: under @me", navigated.at(-1), "/channels/@me/500/901");

C.paneChannel("201");
await M.jumpToTop("201");
check("lookup fails: the channel's own id, as Vencord jumps", navigated.at(-1), "/channels/100/201/201");

rest.set("/channels/200/messages?after=0&limit=1", [200, "[]"]);
C.paneChannel("200");
await M.jumpToTop("200");
check("empty channel: the channel's own id", navigated.at(-1), "/channels/100/200/200");

rest.set("/channels/200/messages?after=0&limit=1", [200, JSON.stringify([{ id: "../x" }])]);
C.paneChannel("200");
await M.jumpToTop("200");
check("an odd id from the response is not used", navigated.at(-1), "/channels/100/200/200");

check("forum post: is one", !!C.channelById("301")?.isForumPost(), true);
check("thread in a text channel: not a forum post", !!C.channelById("201")?.isForumPost(), false);
check("text channel: not a forum post", !!C.channelById("200")?.isForumPost(), false);

rest.set("/channels/200/messages?after=0&limit=1", [200, JSON.stringify([{ id: "888", channel_id: "500" }])]);
await M.jumpToTop("200");
check("a result from another chat is ignored", navigated.at(-1), "/channels/100/200/200");

const before = navigated.length;
hold = true;
const switched = M.jumpToTop("200");
C.paneChannel("500");
C.paneChannel("200");
held.shift()("601");
await switched;
check("a trip to another chat cancels the jump", navigated.length, before);

const changing = M.jumpToTop("200");
uncertain = true;
C.accountsChanged();
uncertain = false;
C.accountsChanged();
held.shift()("602");
await changing;
check("no jump after losing account certainty", navigated.length, before);

const older = M.jumpToTop("200"), newer = M.jumpToTop("200");
held.pop()("604");
await newer;
held.shift()("603");
await older;
check("only the newest click navigates", [navigated.length, navigated.at(-1)], [before + 1, "/channels/100/200/604"]);

// Linux reports the selection separately. Adjacent panes can alternate as they draw.
C.openChannel("200");
const beside = M.jumpToTop("200");
C.paneChannel("201");
held.shift()("606");
await beside;
check("the thread now has the chat bar", navigated.length, before + 1);
C.paneChannel("200");
const moved = M.jumpToTop("200");
C.openChannel("500");
C.openChannel("200");
held.shift()("607");
await moved;
check("a selection change also cancels with the same pane", navigated.length, before + 1);

const ending = M.jumpToTop("200");
C.http("req:POST /auth/logout", "/auth/logout", 0, "");
held.shift()("605");
await ending;
check("signing out cancels the jump", navigated.length, before + 1);

done();
