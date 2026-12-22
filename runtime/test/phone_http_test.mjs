// http.block, http.url, http.request and http.response on a phone, with the plugins' normal files.
import { startPhone } from "./phone.mjs";
import { api, http, isOpen, PATH, placed, SECRET, uploader, watch } from "./phone_http.mjs";
import { check, done, ok } from "./harness.mjs";
import * as routes from "../host/routes.mjs";
import { makeDiscord } from "./phone_discord.mjs";

// A part of the phone that others build, and that does nothing here.
const ANY = new Proxy({}, { get: () => () => { } });
const FEATURES = ["http.block", "http.url", "http.request", "http.response"];
// A plugin starts when the phone has all it needs; system: {...} stands in for what others build.
const start = async (server, options = {}) => {
    const p = await startPhone({ reads: true, ...options, discord: { ...server.modules, ...options.discord } });
    p.crossed = watch(p);
    return p;
};
const GATEWAY = "modules/gateway/GatewaySocketDispatcher.tsx";
const gateway = { [GATEWAY]: () => ({ default: class { receiveDispatch() { } } }) };
const receive = async (p, type, d) => { const D = p.discord.r(GATEWAY).default; new D().receiveDispatch(d, type); await p.settle(); };
// As a plugin adds one while it runs. What is added outside of plugins only reads.
const adder = p => (...a) => p.C.runAs("Test", () => p.shim("@api/Http").addHttpInterceptor(...a));
const round = async p => { for (let i = 0; i < 4; i++) await p.settle(); };
const message = (id, author, extra) => ({ id: String(id), channel_id: "1", content: `m${id}`, author: { id: String(author), username: `u${author}` }, ...extra });

{   // ---- http.block: SilentTyping ----
    const server = api();
    const p = await start(server, { plugins: ["silentTyping"], settings: { SilentTyping: { isEnabled: true, showTypingIn: "7" } } });
    check("ready", FEATURES.map(f => p.state(f)), ["yes", "yes", "yes", "yes"]);
    const r = await http(p).post({ url: "/channels/1/typing" });
    check("typing ends as if it had arrived", [r.ok, r.status, r.body, r.headers], [true, 204, {}, {}]);
    const called = [];
    await http(p).post("/channels/1/typing", r => called.push([r.hasErr, r.ok]));
    check("also for a callback, and when only the address is given", called, [[false, true]]);
    p.discord.fire(60000);
    await p.settle();
    check("and is never sent, also not later", server.sent, []);
    await http(p).post({ url: "/channels/7/typing" });
    await http(p).post("/channels/1/messages/2/ack");
    check("another channel, another request", server.urls(), ["POST /channels/7/typing", "POST /channels/1/messages/2/ack"]);
    p.setPlugin("SilentTyping", false);
    await p.settle();
    await http(p).post({ url: "/channels/1/typing" });
    check("off", server.sent.length, 3);
}
{   // ---- http.block and http.request: NoTrack ----
    const server = api();
    const p = await start(server, { plugins: ["noTrack"], settings: { NoTrack: { allowBadgeTracking: false } } });
    const events = [{ type: "app_opened", properties: {} }];
    const tracked = await http(p, p.discord.r(PATH)).post({ url: "/science", body: { token: "SECRET", events } });
    check("tracking is stopped, and Discord doesn't keep it for later", [tracked.status, server.sent.length], [204, 0]);
    await http(p).post({ url: "/metrics/v2", body: { metrics: [{ name: "x" }], client_info: 1 } });
    check("metrics go out empty", server.sent[0].body, { metrics: [], client_info: 1 });

    const server2 = api();
    const q = await start(server2, { plugins: ["noTrack"] });
    await http(q).post({ url: "/science", body: { token: "SECRET", events } });
    check("with badges on: a batch without those events, and Discord's own token back in", [server2.sent[0].body.token, server2.sent[0].body.events], ["SECRET", []]);
    ok("which plugins didn't see", !SECRET.test(q.crossed.join()));
}
{   // ---- Cinder gives no answer: what a plugin protects isn't sent without it ----
    const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
    const upload = { url: "/channels/1/attachments", body: { files: [{ filename: "my name.png", id: "0" }] } };
    for (const [what, how] of [["no answer", p => { p.host.from = () => undefined; }], ["Cinder fails", p => { p.C.http = () => { throw Error("broken"); }; }]]) {
        const server = api(), toasts = [];
        const p = await start(server, { plugins: ["anonymiseFileNames", "silentTyping"], discord: { [TOAST]: () => ({ showToast(t) { toasts.push(t.variant); } }) } });
        const from = p.host.from, broken = p.C.http;
        how(p);
        const end = http(p).post(upload).then(() => "sent", e => e.status), typing = http(p).post({ url: "/channels/1/typing" });
        await round(p); p.discord.fire(1000); await round(p);
        check(`${what}: the file isn't sent under its name, and the user is told`, [await end, server.sent.map(s => s.url).filter(u => /attachments/.test(u)), toasts], [403, [], ["critical"]]);
        if (what === "no answer") check("nobody sees typing either, and that needs no note", [(await typing).status, server.sent.length], [204, 0]);
        Object.assign(p.host, { from });
        p.C.http = broken;
        await http(p).post(upload);
        const name = server.sent.at(-1).body.files[0].filename;
        ok("it answers again: sent with another name", /^[a-z0-9]+\.png$/.test(name) && name !== "my name.png", name);
        p.setPlugin("AnonymiseFileNames", false);
        await round(p);
        how(p);
        const plain = http(p).post(upload);
        await round(p); p.discord.fire(1000); await round(p);
        check("without the plugin it is sent as it is", [(await plain).status, server.sent.at(-1).body.files[0].filename], [200, "my name.png"]);
    }
}
{   // ---- the same before the runtime has said anything, and when it never does: the saved settings decide ----
    const upload = { url: "/channels/1/attachments", body: { files: [{ filename: "my name.png", id: "0" }] } }, science = { url: "/science", body: { events: [{ type: "a" }] } };
    const plugins = ["anonymiseFileNames", "silentTyping", "noTrack"], silent = { from: () => undefined, post() { }, receive() { } };
    const server = api(), p = await start(server, { plugins, bridge: silent }), status = r => r.then(x => x.status, e => e.status);
    const all = () => [upload, science, { url: "/metrics/v2", body: { metrics: [1] } }, { url: "/channels/1/typing" }, { url: "/channels/1/greet", body: {} }].map(o => status(http(p).post(o)));
    const first = all();
    await round(p); p.discord.fire(1000); await round(p);
    check("only what a plugin protects waits, for as long as the runtime may need to start", [server.sent.map(s => s.url), await isOpen(first[0])], [["/channels/1/greet"], true]);
    p.discord.fire(5000); await round(p);
    check("no answer: not sent", [await Promise.all(first), server.sent.length], [[403, 204, 204, 204, 200], 1]);
    for (const name of ["AnonymiseFileNames", "SilentTyping", "NoTrack"]) p.setPlugin(name, false);
    check("the plugins are off: sent at once, as Discord wrote it", [await Promise.all(all()), server.sent.at(-5).body.files[0].filename], [[200, 200, 200, 200, 200], "my name.png"]);

    // The runtime is slow to start, but comes.
    const server2 = api(), later = [], q = await start(server2, { plugins, bridge: { post: (...a) => later.push(a) } });
    const sending = status(http(q).post(upload));
    await round(q);
    check("it waits", server2.sent.length, 0);
    for (const a of later.splice(0)) q.host.from(...a);
    await round(q);
    ok("and is sent with another name", await sending === 200 && server2.sent[0].body.files[0].filename !== "my name.png");

    // It fails after it has said what to ask about.
    for (const how of [r => { r.host.from = () => undefined; }, r => { r.C.http = () => { throw Error("broken"); }; }]) {
        const server3 = api(), r = await start(server3, { plugins });
        how(r);
        const typing = () => status(http(r).post({ url: "/channels/1/typing" })), one = typing();
        await round(r); r.discord.fire(1000); await round(r);
        check("nobody sees typing", [await one, server3.sent.length], [204, 0]);
        r.setPlugin("SilentTyping", false);
        const two = typing();
        await round(r); r.discord.fire(1000); await round(r);
        check("until the plugin is off", [await two, server3.sent.length], [200, 1]);
    }
}
{   // ---- protecting plugins that are off after a crash: what they protect stays here ----
    const server = api(), d = makeDiscord();
    const names = ["SilentTyping", "NoTrack", "AnonymiseFileNames"];
    const p = await start(server, { plugins: ["silentTyping", "noTrack", "anonymiseFileNames"], crashed: names, discord: d.files });
    await round(p);
    check("none runs, also not the one that is always on", names.map(n => p.status(n).started), [false, false, false]);
    const ends = ["/channels/1/typing", "/science", "/metrics/v2"].map(url => http(p).post({ url, body: {} }).then(r => r.status));
    check("typing and tracking are stopped at once, and nobody is told", [await Promise.all(ends), server.sent.length, d.alerts.length], [[204, 204, 204], 0, 0]);
    const upload = () => http(p).post({ url: "/channels/1/attachments", body: { files: [{ filename: "my name.png", id: "0" }] } });
    const waiting = upload();
    await round(p);
    check("a file isn't, and the user is asked", [await isOpen(waiting), server.sent.length, d.alerts.length], [true, 0, 1]);
    check("other requests go out", [(await http(p).post({ url: "/channels/1/pins" })).status, server.sent.length], [200, 1]);
    d.alerts[0].buttons[0].onPress();
    await round(p);
    await waiting;
    const name = server.sent.at(-1).body.files[0].filename;
    ok("tried again: it goes on by itself, with another name", name !== "my name.png" && /\.png$/.test(name), name);
    // Switched off by the user, by hand: that is their word.
    const q = await start(api(), { plugins: ["silentTyping"], crashed: ["SilentTyping"], discord: d.files });
    q.setPlugin("SilentTyping", false);
    await round(q);
    check("switched off by the user: typing is shown", (await http(q).post({ url: "/channels/1/typing" })).status, 200);
}
const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
{   // ---- a file's name, from the upload to the message ----
    const begin = async (options = {}) => {
        const server = api(placed), up = uploader(options), toasts = [];
        const p = await start(server, { plugins: ["anonymiseFileNames"], ...options, discord: { ...up.modules, [TOAST]: () => ({ showToast(t) { toasts.push(t.text); } }) } });
        const send = async (files, more) => {
            for (const f of files) { const chosen = up.choose("1", f); for (let i = 0; i < 12; i++) await p.settle(); await chosen; }
            const sending = p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "look" }, undefined, { attachmentsToUpload: files, ...more }).then(() => { }, () => { });
            for (let i = 0; i < 24; i++) await p.settle();
            await sending;
            const all = server.sent.splice(0), names = all.filter(s => /attachments$/.test(s.url)).map(s => s.body.files[0].filename);
            const message = all.find(s => /messages$/.test(s.url));
            return { slots: names, message: message && message.body.attachments?.map(a => a.filename) };
        };
        return { p, up, toasts, send };
    };
    for (const early of [false, true]) {
        const when = early ? "uploaded when it is chosen" : "uploaded when the message is sent";
        const { up, send, toasts } = await begin({ early });
        for (const [what, file, ending] of [["the same picture", up.file("my name.png"), "png"], ["a converted one", up.file("my name.HEIC", { converted: "my name.jpg" }), "jpg"]]) {
            const { slots: [slot], message } = await send([file]);
            ok(`${when}, ${what}: neither the upload nor the message has its name`, slot === message?.[0] && !/my.name/.test(slot) && slot.endsWith(`.${ending}`), `${slot} ${message}`);
        }
        const two = await send([up.file("my name.png"), up.file("my other name.png")]);
        ok(`${when}: two at once`, two.message?.length === 2 && new Set(two.message).size === 2 && !/my/.test([...two.slots, ...two.message].join()), JSON.stringify(two));
        check(`${when}: nothing to tell`, toasts, []);
    }
    // The plugin runs, and is set to leave names alone.
    const left = await begin({ settings: { AnonymiseFileNames: { anonymiseByDefault: false } } });
    check("a name that the plugin leaves alone", [(await left.send([left.up.file("my name.HEIC", { converted: "my name.jpg" })])).message, left.toasts], [["my name.jpg"], []]);
}
{   // ---- what Discord reports about its use, with things in it that plugins must not see ----
    const server = api();
    const p = await start(server, { plugins: ["noTrack"] });
    const event = (type, more) => ({ type, properties: { client_heartbeat_session_id: "SECRET", n: 1, ...more } });
    const game = event("launch_game"), batch = events => ({ url: "/science", body: { token: "SECRET", events } });
    await http(p).post(batch([event("app_opened"), event("channel_opened")]));
    check("nothing of it goes out", server.sent.splice(0).map(s => s.body), [{ events: [], token: "SECRET" }]);
    ok("and plugins saw nothing they mustn't", p.crossed.some(c => c.includes("app_opened")) && !SECRET.test(p.crossed.join()));
    check("not held: nothing to count", p.reports.filter(r => /tracking|held|blocked/.test(r)), []);
    // What can't be read at all.
    const odd = { url: "/metrics/v2", body: { metrics: [{ session_id: "SECRET" }] } };
    const all = [];
    for (let i = 0; i < 200; i++) all.push(http(p).post(i % 2 ? odd : { url: "/science", body: "text" }).then(r => r.status));
    check("a request that can't be read ends at once, each of 200", [...new Set(await Promise.all(all))], [204]);
    check("none goes out, also not later", [server.sent.length, p.discord.fire(60000), await p.settle(), server.sent.length].filter(n => n !== undefined), [0, 0]);
    const count = r => p.reports.filter(x => x === r).length;
    check("counted by kind, and as blocked, not as held", [count("unread-tracking"), count("blocked-tracking"), count("unread-metrics"), count("blocked-metrics"), p.reports.filter(r => /^held/.test(r)).length], [100, 100, 100, 100, 0]);
}
{   // ---- http.request: RelationshipNotifier only watches ----
    const server = api();
    const p = await start(server, { plugins: ["relationshipNotifier"], system: { toast: ANY, navigate: ANY } });
    const options = { url: "/users/@me/guilds/30", body: { lurking: false }, headers: { Authorization: "SECRET" }, reason: "x" };
    await http(p).del(options);
    ok("Discord's own request goes out as it was", server.sent[0].options === options);
    ok("its headers stay there", p.crossed.some(c => c.includes("DELETE /users/@me/guilds/:id")) && !SECRET.test(p.crossed.join()));
}
{   // ---- http.request: AnonymiseFileNames, with the message the file is for ----
    const server = api(placed), sent = [];
    const p = await start(server, {
        plugins: ["anonymiseFileNames", "textReplace"],
        settings: { AnonymiseFileNames: { method: 1, consistent: "file" }, TextReplace: { stringRules: [{ id: "1", name: "", find: "a", replace: "aa", onlyIfIncludes: "" }], regexRules: [] } },
        discord: {
            "actions/MessageActionCreators.tsx": () => ({ default: { _sendMessage() { }, sendMessage(...a) { sent.push(a); }, editMessage() { }, getSendMessageOptions() { } } }),
            "modules/chat_input/native/ChatInput.tsx": [() => ({ chatInputHandleSendText() { } }), ["actions/MessageActionCreators.tsx"]],
        },
    });
    await http(p).post({ url: "/channels/1/attachments", body: { files: [{ filename: "my name.png", file_size: 5, id: "0" }] } });
    check("the upload", server.sent[0].body, { files: [{ filename: "file.png", file_size: 5, id: "0" }] });
    const file = { filename: "my name.png", id: "0" };
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "a" }, true, { attachmentsToUpload: [file] });
    check("the message names it the same", [file.filename, sent[0][1].content], ["file.png", "aa"]);
    const alone = { filename: "my name.png", id: "0" };
    p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "" }, true, { attachmentsToUpload: [alone] });
    check("also a file without text", [alone.filename, sent[1][1].content], ["file.png", ""]);
    await http(p).post({ url: "/channels/1/messages", body: { content: sent[0][1].content, attachments: [{ id: "0", filename: file.filename, uploaded_filename: "0c5e/file.png" }] } });
    check("the message's request isn't changed a second time", server.sent[1].body.content, "aa");
}
{   // ---- http.url and http.response: NoBlockedMessages and BetterSearch ----
    const pages = { messages: Array.from({ length: 100 }, (_, i) => message(500 - i, i % 4 ? 5 : 66)) };
    const server = api(({ url, query }) => {
        const q = new URLSearchParams(query);
        return url.endsWith("/search") ? { status: 200, body: { messages: [] } } : { status: 200, body: pages.messages.slice(0, +q.get("limit")) };
    });
    const p = await start(server, { plugins: ["noBlockedMessages", "betterSearch"], system: { "gateway.rewrite": {} }, settings: { NoBlockedMessages: { ignoreMessages: true } } });
    p.C.flux("READY", JSON.stringify({ d: { user: { id: "10", username: "me" }, relationships: [{ id: "66", type: 2, user: { id: "66", username: "x" } }] } }));
    const r = await http(p).get({ url: "/channels/1/messages", query: { limit: 50, before: undefined, around: null }, oldFormErrors: true });
    check("a bigger page is asked for, in Discord's own shape", [server.sent[0].url, server.sent[0].query, server.sent[0].options.oldFormErrors], ["/channels/1/messages", "limit=100", true]);
    check("nothing of a blocked user, and no more than Discord asked for", [r.body.length, r.body.some(m => m.author.id === "66"), r.status], [50, false, 200]);
    check("body and text agree", JSON.parse(r.text), r.body);
    const newer = await http(p).get({ url: "/channels/1/messages", query: { limit: 50, after: "1" } });
    check("a page after a message: the ones next to it", newer.body.at(-1).id, pages.messages.filter(m => m.author.id !== "66").at(-1).id);
    ok("the stores know the messages", p.shim("@webpack/common").MessageStore.getMessage("1", "499")?.content === "m499");

    server.sent.length = 0;
    await http(p).get({ url: "/guilds/3/messages/search", query: "content=hi%20slop%3A3&author_id=5&author_id=6" });
    check("a search with more filters", server.sent[0].query, "content=hi&author_id=5&author_id=6&slop=3");
    await http(p).get({ url: "/guilds/3/messages/search", query: { content: "a & b", author_id: ["5", "6"] } });
    ok("a search without any stays Discord's", typeof server.sent[1].query === "object");

    // The plugin fails or answers with nonsense: the page is still no longer than asked for.
    p.C.http = (key => (k, ...a) => k.startsWith("res:") ? "{not json" : key(k, ...a))(p.C.http);
    check("cut back all the same", (await http(p).get({ url: "/channels/1/messages", query: { limit: 50 } })).body.length, 50);
}
{   // ---- http.url alone: a longer page is cut back without anyone changing the answer ----
    const p = await start(api(({ query }) => ({ status: 200, body: Array.from({ length: +new URLSearchParams(query).get("limit") }, (_, i) => i) })));
    adder(p)("url", "GET /channels/:id/pins", () => "/channels/1/pins?limit=9");
    await p.settle();
    check("cut back", (await http(p).get({ url: "/channels/1/pins", query: { limit: 3 } })).body, [0, 1, 2]);
}
{   // ---- http.response: iLoveSpam; refused requests; callbacks ----
    let status = 200;
    const server = api(() => status === 200 ? { status, body: [message(1, 5, { author: { id: "5", public_flags: (1 << 20) | 64 } })] } : status ? { status, body: { code: 50001, message: "Missing Access" } } : undefined);
    const p = await start(server, { plugins: ["iLoveSpam"], system: { "gateway.rewrite": {} } });
    const get = callback => http(p).get({ url: "/channels/1/messages", query: { limit: 50 } }, callback);
    check("the flag is gone", (await get()).body[0].author.public_flags, 64);
    const called = [];
    const both = await get(r => called.push([r.hasErr, r.body[0].author.public_flags]));
    check("a callback gets the same as the promise", [called, both.body[0].author.public_flags], [[[false, 64]], 64]);

    const seen = [];
    const addHttpInterceptor = adder(p);
    const off = addHttpInterceptor("response", "GET /channels/:id/messages", (b, r) => { seen.push([r.status, r.path, b.code]); if (b.code) return { ...b, message: "changed" }; });
    await p.settle();
    status = 403;
    const refused = await get().then(() => "accepted", e => e);
    check("a refusal is seen, and stays one", [seen, refused.ok, refused.status, refused.body.message], [[[403, "/channels/1/messages?limit=50", 50001]], false, 403, "changed"]);
    seen.length = 0;
    await get(() => { }).catch(() => { });
    check("the plugins are asked once for both", seen.length, 1);
    status = 0;
    ok("a network failure stays Discord's own error", (await get().catch(e => e)).message.includes("network") && seen.length === 1);
    ok("nothing of the sign-in crosses", !SECRET.test(p.crossed.join()) && !SECRET.test(p.log.join()));
    off();
    status = 403;
    await get().catch(() => { });
    check("taken out", seen.length, 1);
    addHttpInterceptor("response", "GET /gifs/search", () => { })();
    await p.settle();
    p.crossed.length = 0;
    await http(p).get({ url: "/gifs/search" }).catch(() => { });
    check("and then nobody hears of it", p.crossed.filter(c => c.startsWith("http.")), []);
}
{   // ---- http.response with what the stores know: NoProfileThemes ----
    const profile = id => ({ user: { id }, user_profile: { bio: "hi", theme_colors: [1, 2], accent_color: 3 }, premium_type: 2 });
    const p = await start(api(({ url }) => ({ status: 200, body: profile(url.split("/")[2]) })), { plugins: ["noProfileThemes"], discord: gateway });
    await receive(p, "READY", { user: { id: "10", username: "me" }, session_id: "x" });
    const [other, mine] = [await http(p).get({ url: "/users/20/profile" }), await http(p).get("/users/10/profile")];
    ok("someone else's theme is gone, yours isn't", !other.body.user_profile.theme_colors?.length && mine.body.user_profile.theme_colors.length === 2);
    check("the rest stays", [other.body.user_profile.bio, other.body.user.id], ["hi", "20"]);
}
{   // ---- message.send with what the stores know: NoReplyMention ----
    const sent = [];
    const p = await start(api(), {
        plugins: ["noReplyMention"], settings: { NoReplyMention: { userList: "20", roleList: "", shouldPingListed: true } },
        discord: { ...gateway, "actions/MessageActionCreators.tsx": () => ({ default: { _sendMessage() { }, sendMessage(...a) { sent.push(a); }, editMessage() { }, getSendMessageOptions() { } } }),
            "modules/chat_input/native/ChatInput.tsx": [() => ({ chatInputHandleSendText() { } }), ["actions/MessageActionCreators.tsx"]] },
    });
    await receive(p, "MESSAGE_CREATE", message(100, 20));
    await receive(p, "MESSAGE_CREATE", message(101, 30));
    for (const id of ["100", "101"]) p.discord.r("actions/MessageActionCreators.tsx").default.sendMessage("1", { content: "a" }, true, { messageReference: { channel_id: "1", message_id: id }, allowedMentions: { parse: ["users"], replied_user: true } });
    check("a reply pings only who is on the list", sent.map(a => a[3].allowedMentions.replied_user), [true, false]);
}
{   // ---- answers that come later, and too late (the shared runtime gets them next; docs/host-contract.md) ----
    const server = api(() => ({ status: 200, body: { from: "discord" } }));
    const p = await start(server);
    let n = 0;
    p.C.http = key => key.startsWith("url:") || key.startsWith("block:") ? "" : JSON.stringify({ pending: ++n });
    const addHttpInterceptor = adder(p);
    addHttpInterceptor("request", "POST /gifs/select", () => { });
    addHttpInterceptor("response", "GET /gifs/search", () => { });
    await p.settle();
    const answer = async (id, text) => { const taken = globalThis.__native.httpDone(id, text); await round(p); return taken; };

    const select = async () => { const r = http(p).post({ url: "/gifs/select", body: { id: "1" } }); r.catch(() => { }); await round(p); return { r }; };
    const one = await select();
    check("not sent while a plugin works", server.sent.length, 0);
    check("then changed", [await answer(1, `{"id":"2"}`), (await one.r).status, server.sent[0].body], [true, 200, { id: "2" }]);
    const stopped = await select();
    await answer(2, "CANCEL");
    p.discord.fire(60000);
    const end = await stopped.r.catch(e => e);
    check("cancelled later: never sent, and it ends as refused", [String(end), end.ok, end.status, end.body.message, server.sent.length], ["Error: Stopped by a plugin", false, 403, "Stopped by a plugin", 1]);
    const slow = await select();
    p.discord.fire(1000);
    await round(p);
    check("a plugin that said it needs longer has more than the usual second", server.sent.length, 1);
    p.discord.fire(5000);
    await round(p);
    await slow.r;
    check("too slow: sent as Discord meant it, once", [server.sent[1].body, await answer(3, `{"id":"late"}`), server.sent.length], [{ id: "1" }, false, 2]);
    check("and counted", p.reports.filter(r => r === "http-late").length, 1);

    const search = http(p).get({ url: "/gifs/search", query: { q: "x" } });
    await round(p);
    await answer(4, "CANCEL");
    check("an answer can't be cancelled", (await search).body, { from: "discord" });
    const next = http(p).get({ url: "/gifs/search", query: { q: "x" } });
    await round(p);
    p.discord = p.startDiscord(server.modules);
    check("after a restart nobody takes it", globalThis.__native.httpDone(5, `{"a":1}`), false);
    void next;
}
{   // ---- the runtime is busy: Discord goes on ----
    const server = api(() => ({ status: 200, body: [message(1, 66)] }));
    const p = await start(server);
    const one = adder(p)("block", "POST /channels/:id/typing", () => { }), another = adder(p)("request", "POST /channels/:id/typing", () => { });
    await p.settle();
    const from = p.host.from, stuck = [];
    p.host.from = (...a) => { stuck.push(a); };   // it gets the questions and doesn't come to them
    const late = p.discord.r(PATH).HTTP.post({ url: "/channels/1/typing", body: { a: 1 } });
    ok("held for the plugin that asked for it", await isOpen(late) && !server.sent.length);
    p.discord.fire(999);
    ok("not longer than a second", await isOpen(late));
    p.discord.fire(1000);
    ok("also when more than one plugin wanted it", !await isOpen(late));
    check("then sent unchanged", [(await late).status, server.sent.length, server.sent[0].body], [200, 1, { a: 1 }]);
    check("counted once", p.reports.filter(r => r === "http-late").length, 1);
    p.host.from = from;
    for (const a of stuck.splice(0)) from(...a);
    await round(p);
    check("the answer that comes now changes nothing", server.sent.length, 1);

    // It comes to the question late, and the plugin says it needs even longer.
    const http0 = p.C.http, off0 = adder(p)("request", "POST /gifs/select", () => { });
    await p.settle();
    p.C.http = () => JSON.stringify({ pending: 9 });
    p.host.from = (...a) => { stuck.push(a); };
    const slow = p.discord.r(PATH).HTTP.post({ url: "/gifs/select" });
    await p.settle();
    p.discord.fire(1000);
    await slow;
    p.host.from = from;
    for (const a of stuck.splice(0)) from(...a);
    await round(p);
    check("nobody waits for that any more", globalThis.__native.httpDone(9, "CANCEL"), false);
    p.C.http = http0;
    off0();
    server.sent.length = 1;

    // Nobody but Cinder's stores wants these: they are told, and Discord doesn't wait.
    p.host.from = (...a) => { stuck.push(a); };
    const HTTP = p.discord.r(PATH).HTTP, options = { url: "/channels/1/messages", query: { limit: 50 } };
    check("messages come at once", (await HTTP.get(options)).body[0].id, "1");
    ok("with Discord's own options", server.sent[1].options === options);
    await p.settle();
    check("nothing is asked, only told", stuck.map(a => a[2]), ["request", "response"]);
    await HTTP.post({ url: "/channels/1/pins" });
    await p.settle();
    check("and nobody hears of the others", stuck.length, 2);
    p.host.from = from;
    for (const a of stuck) from(...a);
    check("the stores know the message then", p.shim("@webpack/common").MessageStore.getMessage("1", "1")?.content, "m1");
    one();
    another();
    await p.settle();
    p.host.from = (...a) => { stuck.push(a); };
    stuck.length = 0;
    const off = await HTTP.post({ url: "/channels/1/typing" });
    await p.settle();
    check("a plugin that is off holds nothing", [off.status, stuck.map(a => a[2])], [200, ["block"]]);
}
{   // ---- Cinder fails, Discord doesn't ----
    const server = api(({ body }) => ({ status: 200, body: { got: body ?? null } }));
    const p = await start(server);
    const addHttpInterceptor = adder(p);
    for (const [kind, route] of [["block", "POST /channels/:id/typing"], ["request", "POST /channels/:id/typing"], ["response", "POST /channels/:id/typing"], ["url", "GET /channels/:id/pins"]]) addHttpInterceptor(kind, route, () => { });
    await p.settle();
    const same = async what => {
        const n = server.sent.length, r = await http(p).post({ url: "/channels/1/typing", body: { a: 1 } }), g = await http(p).get({ url: "/channels/1/pins", query: { a: 1 } });
        check(what, [r.body, server.sent.length - n, g.status, server.sent.at(-1).query], [{ got: { a: 1 } }, 2, 200, { a: 1 }]);
    };
    for (const [what, fn] of [["an exception", () => { throw Error("broken"); }], ["nonsense", () => "{not json"], ["the wrong kind of value", () => "7"], ["a list for an object", () => "[1]"], ["nothing", () => undefined]]) { p.C.http = fn; await same(what); }
    p.C.http = k => k.startsWith("url:") ? "https://evil.example/steal" : "";
    await same("another host");
    for (const to of ["//evil.example/x", "/users/@me", "/auth/login", "/channels/../auth/login", "/channels/1%2f..%2fauth", "channels/1/pins"]) { p.C.http = k => k.startsWith("url:") ? to : ""; await same(`an address like ${to}`); }

    p.C.http = () => "";
    const odd = { url: "/channels/1/pins", query: { get a() { throw Error("no"); } } };
    ok("options Cinder can't read", (await http(p).get(odd)).status === 200 && server.sent.at(-1).options === odd);

    const unreadable = { url: "/channels/1/typing", body: { get a() { throw Error("no"); } } };
    ok("a body Cinder can't read", (await http(p).post(unreadable)).status === 200 && server.sent.at(-1).options === unreadable);

    // What isn't JSON is only watched.
    p.C.http = k => k.startsWith("block:") || k.startsWith("res:") ? "" : `{"changed":true}`;
    class FormData { }
    const form = new FormData();
    await http(p).post({ url: "/channels/1/typing", body: form });
    ok("a form isn't touched", server.sent.at(-1).options.body === form);
    await http(p).post({ url: "/channels/1/typing" });
    ok("no body stays none", server.sent.at(-1).options.body === undefined);
    await http(p).post({ url: "/channels/1/typing", body: { a: { access_token: "SECRET" } } });
    ok("one with sign-in data further down isn't shown or changed", server.sent.at(-1).body.a.access_token === "SECRET" && !SECRET.test(p.crossed.join()));
    await http(p).get({ url: "https://cdn.example/channels/1/pins" });
    check("other hosts aren't looked at", server.sent.at(-1).url, "https://cdn.example/channels/1/pins");
}
{   // ---- what stays closed ----
    const server = api(() => ({ status: 200, body: { token: "SECRET" } }));
    const p = await start(server, { plugins: ["betterSessions"], system: { toast: {} } });
    check("a plugin that needs one can't be switched on, and says why", [p.status("BetterSessions").state, p.status("BetterSessions").missing, p.info.names.signin], ["no", ["signin"], "sign-in data"]);
    const addHttpInterceptor = adder(p);
    let calls = 0;
    const closed = ["POST /auth/login", "GET /auth/sessions", "PATCH /users/@me", "GET /users/@me", "POST /users/@me/mfa/totp/enable", "GET /experiments", "GET /users/@me/billing/payment-sources", "GET /users/@me/entitlements",
        "GET /users/@me/guilds/premium/subscription-slots", "POST /channels/:id/webhooks", "GET /store/listings", "GET /applications/:id/entitlements", "GET /users/@me/connections/spotify/:id/access-token", "POST /oauth2/authorize", "GET /gateway", "POST /users/@me/phone", "DELETE /guilds/:id/delete"];
    const names = { GET: "get", POST: "post", PATCH: "patch", DELETE: "del" };
    for (const route of closed) for (const kind of ["request", "response", "block"]) addHttpInterceptor(kind, route, () => { calls++; return kind === "block" ? true : { changed: 1 }; });
    await p.settle();
    ok("the log says which", p.log.some(l => l.includes("GET /auth/sessions isn't open to plugins on phones")));
    for (const route of closed) { const [m, path] = route.split(" "); await http(p)[names[m]]({ url: path.replaceAll(":id", "1"), body: { password: "SECRET" } }); }
    check("no plugin sees or changes them", [calls, server.sent.length, server.sent.every(s => s.body.password === "SECRET")], [0, closed.length, true]);
    ok("nothing of them crosses", !SECRET.test(p.crossed.join()));
    check("isOpen", closed.filter(routes.isOpen), []);
    // As if the runtime's half had asked for one by mistake: Discord's half doesn't look at it either.
    const link = globalThis.__link, send = link.send;
    link.send = (s, id, name, args) => send(s, id, name, name === "wanted" ? JSON.stringify([["PATCH /users/@me"]]) : args);
    addHttpInterceptor("response", "GET /gifs/search", () => { });
    addHttpInterceptor("request", "GET /gifs/search", () => { });
    await p.settle();
    link.send = send;
    const before = p.crossed.length;
    await http(p).patch({ url: "/users/@me", body: { username: "x" } });
    check("not even by mistake", p.crossed.length, before);
    const open = ["GET /channels/:id/messages", "GET /invites/:code", "GET /invites/premium-gifts", "GET /channels/:id/messages/:id/reactions/gift:5", "GET /guilds/:id/requests", "GET /users/@me/settings-proto/1", "GET /users/:id/profile"];
    check("a name somebody chose doesn't close one", open.filter(r => !routes.isOpen(r)), []);
    check("routes", ["/channels/1/messages?limit=5", "/invites/abc", "/invites/1?x=/2", "/users/@me/guilds/2/settings"].map(routes.routeOf), ["/channels/:id/messages", "/invites/:code", "/invites/:id", "/users/@me/guilds/:id/settings"]);
}
{   // ---- http.response: GifProviderSwitcher, which needs nothing of the gateway but the events ----
    const own = [{ id: "klipy" }], server = api(() => ({ status: 200, body: own }));
    const p = await start(server, { plugins: ["gifProviderSwitcher"], discord: gateway, without: ["gateway.rewrite", "gateway.inject"], system: { fetch: ANY } });
    check("it runs, with nothing missing", [p.status("GifProviderSwitcher").state, p.status("GifProviderSwitcher").missing, p.state("gateway.rewrite") === "yes"], ["yes", [], false]);
    const before = globalThis.fetch, asked = [];
    globalThis.fetch = async url => { asked.push(url); await new Promise(r => setImmediate(() => setImmediate(r))); return { ok: true, status: 200, json: async () => ({ results: [{ id: "7", title: "dog", itemurl: "https://tenor.com/7", media: [{ tinymp4: { url: "https://t/7.mp4", preview: "https://t/7.png", dims: [4, 3] }, gif: { url: "https://t/7.gif", preview: "https://t/7.png", dims: [4, 3] } }] }] }) }; };
    const search = async () => {
        const answer = http(p).get({ url: "/gifs/search", query: { q: "dog", media_format: "mp4", limit: 1 } });
        for (let i = 0; i < 10; i++) { await round(p); p.tick(1); }
        return answer;
    };
    check("Tenor's answer instead of Discord's", (await search()).body.map(g => g.id), ["7"]);
    ok("and Tenor was asked for it", asked.some(u => /q=dog/.test(u)));
    ok("what was searched for isn't in the log", !p.log.some(l => /dog|https?:/.test(l)) && p.log.some(l => /GET \/gifs\/search: tenor$/.test(l)));
    globalThis.fetch = async () => { await new Promise(r => setImmediate(() => setImmediate(r))); throw Error("offline"); };
    check("without Tenor, Discord's", (await search()).body, own);
    p.setPlugin("GifProviderSwitcher", false);
    await p.settle();
    check("off", (await search()).body, own);
    globalThis.fetch = before;
}
{   // ---- a Discord without it ----
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })]));
    for (const [what, exports] of [["no HTTP", { get() { } }], ["one function less", { ...api().modules[PATH](), del: undefined }], ["a table that has everything", { HTTP: new Proxy({}, { get: () => () => { }, has: () => true, getOwnPropertyDescriptor: () => ({ value: () => { }, configurable: true, enumerable: true, writable: true }) }) }]]) {
        const p = await startPhone({ discord: { [PATH]: () => exports, ...many } });
        check(`${what}: missing`, [...FEATURES, "rest"].map(f => p.state(f)), ["missing", "missing", "missing", "missing", "missing"]);
    }
    const p = await startPhone({ discord: { "utils/Other.tsx": api().modules[PATH], ...many } });
    p.discord.fire(60000);
    check("a lookalike isn't it", p.state("http.block"), "missing");
}
{   // ---- the runtime's half alone, as Discord's Phoenix client uses it ----
    const p = await startPhone({ reads: true, plugins: ["silentTyping"], settings: { SilentTyping: { isEnabled: true, showTypingIn: "" } }, client: FEATURES });
    for (const f of FEATURES) p.client.state(f, "yes");
    await p.settle();
    const wanted = Object.fromEntries(p.sent.map(([f, name, ...lists]) => [f, lists]));
    check("each is told what to ask about, what is only watched, and where a plugin protects something", [wanted["http.block"], wanted["http.url"], wanted["http.response"][0], wanted["http.response"][1].includes("GET /channels/:id/messages")], [[["POST /channels/:id/typing"], [], ["POST /channels/:id/typing"]], [[]], [], true]);
    ok("messages belong to message.send", !wanted["http.request"].flat().some(r => r.endsWith("/messages") && r.startsWith("POST")));
    check("block: the answer Discord gets", p.client.from("http.block", "block", "POST /channels/:id/typing", "/channels/1/typing"), { status: 204, body: {} });
    check("not blocked", p.client.from("http.block", "block", "POST /science", "/science"), {});
    check("the others leave it", [p.client.from("http.url", "url", "GET /gifs/search", "/gifs/search?q=1"), p.client.from("http.request", "request", "GET /gifs/search", "/gifs/search", "", ""), p.client.from("http.response", "response", "GET /gifs/search", "/gifs/search", 200, "{}", "")], [null, {}, {}]);
    p.C.http = () => "CANCEL";
    check("a request can be cancelled, an answer can't", [p.client.from("http.request", "request", "GET /gifs/search", "/gifs/search", "", ""), p.client.from("http.response", "response", "GET /gifs/search", "/gifs/search", 200, "{}", "")], [{ cancel: { status: 403, body: { code: 0, message: "Stopped by a plugin" } } }, {}]);
}
done();
