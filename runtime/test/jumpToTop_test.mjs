// Node test: JumpToTop through the real cinder.js, with the native side faked. Run:
// node runtime/test/jumpToTop_test.mjs, or all tests: node runtime/test/run_all.mjs
// (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

// The native side: settings in a Map, REST answered from `rest` (url -> [status, body]), and the
// links __native.navigate was asked to open.
const stored = new Map();
const rest = new Map(), navigated = [], restUrls = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => {
        restUrls.push(`${method} ${url}`);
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
await M.jumpToTop("200");
check("asks Discord for the channel's first message", restUrls.at(-1), "GET /channels/200/messages?after=0&limit=1");
check("server channel: opens it at that message", navigated.at(-1), "/channels/100/200/777");

rest.set("/channels/500/messages?after=0&limit=1", [200, JSON.stringify([{ id: "901" }])]);
await M.jumpToTop("500");
check("DM: under @me", navigated.at(-1), "/channels/@me/500/901");

await M.jumpToTop("201");
check("lookup fails: the channel's own id, as Vencord jumps", navigated.at(-1), "/channels/100/201/201");

rest.set("/channels/200/messages?after=0&limit=1", [200, "[]"]);
await M.jumpToTop("200");
check("empty channel: the channel's own id", navigated.at(-1), "/channels/100/200/200");

rest.set("/channels/200/messages?after=0&limit=1", [200, JSON.stringify([{ id: "../x" }])]);
await M.jumpToTop("200");
check("an odd id from the response is not used", navigated.at(-1), "/channels/100/200/200");

check("forum post: is one", !!C.channelById("301")?.isForumPost(), true);
check("thread in a text channel: not a forum post", !!C.channelById("201")?.isForumPost(), false);
check("text channel: not a forum post", !!C.channelById("200")?.isForumPost(), false);

done();
