// The phone host (runtime/host): how the runtime, the features and a client of Discord's work together.
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";

const REPLACE = { TextReplace: { stringRules: [{ id: "1", name: "", find: "/hi", replace: "hello", onlyIfIncludes: "" }], regexRules: [] } };
// The parts of Discord the message hook needs. sent: what Discord would send.
const chat = sent => ({
    "actions/MessageActionCreators.tsx": () => ({
        default: {
            _sendMessage(...args) { sent.push(["inner", ...args]); },
            sendMessage(...args) { sent.push(["send", ...args]); return Promise.resolve("sent"); },
            editMessage(...args) { sent.push(["edit", ...args]); return Promise.resolve("edited"); },
            getSendMessageOptions() { },
        },
    }),
    "modules/chat_input/native/ChatInput.tsx": [() => ({ chatInputHandleSendText() { } }), ["actions/MessageActionCreators.tsx"]],
});
const actions = p => p.discord.r("actions/MessageActionCreators.tsx").default;
const texts = sent => sent.map(([kind, ...a]) => [kind, a[kind === "edit" ? 2 : 1].content]);

{   // ---- one feature through both halves (the example in docs/host-contract.md) ----
    const shown = [];
    const p = await startPhone({ discord: { "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx": () => ({ showToast(toast) { shown.push([toast.text, toast.variant]); } }) } });
    const { showToast } = p.shim("@webpack/common");
    check("toast: ready", p.state("toast"), "yes");
    showToast("one"); showToast("two", "failure");
    await p.settle();
    check("toast: Discord shows both", shown, [["one", "default"], ["two", "critical"]]);
    check("nothing failed", p.failed, []);
}
{   // ---- a feature that isn't there ----
    const p = await startPhone({ client: ["toast"] });
    const N = globalThis.__native;
    check("starting until the client has found it", p.state("toast"), "starting");
    check("answers false meanwhile", N.toast("x"), false);
    p.client.state("toast", "yes");
    check("then true", N.toast("x"), true);
    check("not in this client", [p.state("menu.message"), N.contextMenuOpen("x"), N.draftText(), N.iconMarker("a")], ["no", false, "", ""]);
    p.C.runAs("Someone", () => { N.appendDraftText("secret"); N.appendDraftText("secret"); });
    check("logged once per plugin, without the text", p.log.filter(l => l.includes("Someone")), ["info [host] Someone used composer.text: no here"]);
    const info = JSON.parse(N.hostInfo());
    check("hostInfo", [info.contract, info.platform, info.client, info.features.core], [1, "test", "test", "yes"]);
    ok("a plugin's own hook is a feature too", info.features["hook.linkTrust"] === "no");
}
{   // ---- the system side ----
    const copied = [];
    const p = await startPhone({ system: { clipboard: { copy(t) { copied.push(t); return true; } } } });
    check("works without a client", [p.state("clipboard"), globalThis.__native.copy("a")], ["yes", true]);
    check("copied", copied, ["a"]);
}
{   // ---- messages, from the plugin's normal file ----
    const sent = [];
    const p = await startPhone({ plugins: ["textReplace"], settings: REPLACE, discord: chat(sent) });
    check("message.send: ready", p.state("message.send"), "yes");
    const reply = { messageReference: { channel_id: "1", message_id: "2" }, location: "chat_input" };
    check("returns what Discord returns", await actions(p).sendMessage("1", { content: "/hi jjj", tts: false, extra: 1 }, true, reply), "sent");
    actions(p).editMessage("1", "2", { content: "/hi" });
    check("changed once; TextReplace leaves edits alone, as on desktop", sent, [["send", "1", { content: "hello jjj", tts: false, extra: 1 }, true, reply], ["edit", "1", "2", { content: "/hi" }]]);
    sent.length = 0;
    const again = { content: "/hi" };
    actions(p).sendMessage("1", again, true, { location: "explicit_retry" });
    actions(p).sendMessage("1", { content: "plain" });
    check("a retry and a text without a match stay", texts(sent), [["send", "/hi"], ["send", "plain"]]);
    p.setPlugin("TextReplace", false);
    sent.length = 0;
    actions(p).sendMessage("1", { content: "/hi" });
    check("off", texts(sent), [["send", "/hi"]]);
}

// The runtime's side of cancel and of async answers comes with the shared runtime (docs/host-contract.md);
// until then these tests stand in for it. What is tested here is the host: what is sent, and when.
const answering = async (answer, sent) => {
    const p = await startPhone({ reads: "sending", discord: chat(sent) });
    p.C.http = () => typeof answer === "function" ? answer() : answer;
    return p;
};
const state = async promise => Promise.race([promise.then(() => "done"), new Promise(r => setImmediate(() => r("open")))]);
{   // ---- cancelled stays cancelled ----
    const sent = [];
    const p = await answering("CANCEL", sent);
    const message = { content: "no" };
    const result = actions(p).sendMessage("1", message);
    actions(p).editMessage("1", "2", { content: "no" });
    p.discord.fire(60000);
    await p.settle();
    check("nothing is sent", sent, []);
    check("the sender's promise stays open", await state(result), "open");
    ok("it is counted", p.reports.filter(r => r === "cancelled").length === 2);
}
{   // ---- a cancel that comes later ----
    const sent = [];
    const p = await answering(JSON.stringify({ pending: 7 }), sent);
    actions(p).sendMessage("1", { content: "wait" });
    check("not sent while a plugin works", sent, []);
    check("the answer is taken once", [globalThis.__native.httpDone(7, "CANCEL"), globalThis.__native.httpDone(7, "")], [true, false]);
    await p.settle();
    p.discord.fire(60000);
    await p.settle();
    check("cancelled later: nothing is sent, not even after the time is up", sent, []);
}
{   // ---- failures of Cinder's own ----
    const sent = [];
    const p = await answering(() => { throw Error("broken"); }, sent);
    actions(p).sendMessage("1", { content: "typed" });
    check("an exception: the original", texts(sent), [["send", "typed"]]);
    p.C.http = () => "{not json";
    actions(p).sendMessage("1", { content: "typed 2" });
    check("nonsense: the original", texts(sent)[1], ["send", "typed 2"]);
}
{   // ---- what Discord wouldn't take is sent as it was typed ----
    const p = await startPhone({ client: ["message.send"] });
    p.client.state("message.send", "yes");
    const ask = (before, after, client = p.client) => {
        p.C.http = () => JSON.stringify({ content: after });
        const out = client.from("message.send", "message", { kind: "send", channelId: "1", body: { content: before } });
        return [out.body?.content.length ?? null, p.outcomes.at(-1)];
    };
    const a = n => "a".repeat(n);
    check("empty", ask("/x", " \n"), [null, "empty"]);
    check("nothing changed", ask("/x", "/x"), [null, "same"]);
    check("2000 at most", [ask("/x", a(2000)), ask("/x", a(2001))], [[2000, "changed"], [null, "too-long"]]);
    check("4000 for an account that can", [ask(a(2001), a(4000)), ask(a(2001), a(4001))], [[4000, "changed"], [null, "too-long"]]);
    // Discord's other client sends the same message on.
    ask("/hi", "hi hello");
    const other = p.startClient(["message.send"]);
    check("changed once in all", other.from("message.send", "message", { kind: "send", channelId: "1", body: { content: "hi hello" } }), {});
    check("another channel is another message", ask("hi hello", "x", { from: (f, n, m) => other.from(f, n, { ...m, channelId: "2" }) }), [1, "changed"]);
}
{   // ---- too late ----
    const sent = [];
    const p = await answering(JSON.stringify({ pending: 1 }), sent);
    actions(p).sendMessage("1", { content: "slow" });
    p.discord.fire(5000);
    await p.settle();
    check("after the time is up: the original, once", texts(sent), [["send", "slow"]]);
    check("a late answer is refused", globalThis.__native.httpDone(1, JSON.stringify({ content: "late" })), false);
    await p.settle();
    check("and sends nothing more", sent.length, 1);

    // Discord starts its engine again; the runtime uses the same number again.
    const old = actions(p);
    old.sendMessage("1", { content: "from the old engine" });
    const sent2 = [];
    p.discord = p.startDiscord(chat(sent2));
    check("an answer for an engine that is over is refused", globalThis.__native.httpDone(1, JSON.stringify({ content: "x" })), false);
    actions(p).sendMessage("1", { content: "new" });
    check("the same number again", globalThis.__native.httpDone(1, JSON.stringify({ content: "new, changed" })), true);
    await p.settle();
    check("goes to the new engine only", [texts(sent2), sent.length], [[["send", "new, changed"]], 1]);
}
{   // ---- a client comes and goes ----
    const p = await startPhone({ plugins: ["textReplace"], settings: REPLACE, client: ["toast", "message.send"] });
    let changes = 0;
    p.C.hostChanged = (then => () => { changes++; then(); })(p.C.hostChanged);
    p.client.state("toast", "yes");
    p.client.state("toast", "yes");
    check("a change is told once", changes, 1);
    const before = JSON.stringify([...p.saved]);
    const next = p.startClient(["toast"]);
    check("a new client starts over", [p.state("toast"), p.state("message.send")], ["starting", "no"]);
    p.client.state("toast", "yes");
    check("the old one no longer counts", [p.state("toast"), p.client.from("message.send", "message", { kind: "send", channelId: "1", body: { content: "/hi" } })], ["starting", undefined]);
    next.state("toast", "yes");
    globalThis.__native.toast("x");
    await p.settle();
    check("one toast", p.sent, [["toast", "show", "x", 0]]);
    check("a plugin stops while the client lacks what it needs", p.status("TextReplace"), { state: "no", missing: ["message.send"], without: [], started: false, notes: [] });
    p.host.disconnect(next.session);
    check("gone", p.state("toast"), "starting");
    check("the saved settings are untouched", JSON.stringify([...p.saved]), before);
    const third = p.startClient(["message.send"]);
    third.state("message.send", "yes");
    check("and it runs again, once", [p.status("TextReplace").started, third.from("message.send", "message", { kind: "send", channelId: "1", body: { content: "/hi" } })], [true, { body: { content: "hello", tts: false } }]);
}
{   // ---- not in this version of Discord ----
    const p = await startPhone({ discord: { "a.tsx": () => ({}), ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })])) } });
    ok("the engine runs", p.reports.includes("running"));
    check("still looking", p.state("toast"), "starting");
    p.discord.fire(60000);
    check("missing", p.state("toast"), "missing");
    check("what loads with its first use isn't", [p.state("message.send"), p.state("settings.open")], ["starting", "starting"]);
}
{   // ---- there, and still looking for its other places ----
    const p = await startPhone({ discord: { "modules/routing/router_utils.tsx": () => ({ transitionTo() { } }), ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })])) } });
    p.discord.fire(60000);
    check("stays", p.state("navigate"), "yes");
}
{   // ---- a module that can't be looked at ----
    const odd = () => ({ works: true, default: new Proxy({}, { getOwnPropertyDescriptor() { throw Error("no looking"); } }) });
    const TOAST = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
    const p = await startPhone({ discord: { "odd.tsx": odd, ...chat([]), [TOAST]: () => ({ showToast() { } }) } });
    check("it still loads", p.discord.r("odd.tsx").works, true);
    check("and is reported", [...new Set(p.failed)], ["message.send: no looking"]);
    check("the features go on looking", [p.state("message.send"), p.state("toast")], ["yes", "yes"]);
}
{   // ---- the row in Discord's settings; Discord's odd modules ----
    const any = () => () => [];
    const translations = new Proxy({}, { get: any, has: () => true, getOwnPropertyDescriptor: () => ({ value: any(), writable: true, enumerable: true, configurable: true }) });
    let opened = 0;
    const p = await startPhone({
        without: ["message.send"],
        discord: {
            "intl.tsx": () => ({ default: translations }),
            "lazy.tsx": () => Object.defineProperty({}, "default", { get() { throw Error("must not be read"); }, enumerable: true }),
            "null.tsx": () => null,
            "config.tsx": () => ({ SETTING_RENDERER_CONFIG: Object.freeze({ ACCOUNT: {}, ADVANCED: { IconComponent: "icon" } }) }),
            "lists.tsx": () => ({ createPressable: x => x, createList: x => x }),
            ...chat([]),
        },
    });
    p.host.from = (from => (s, id, name, args) => id === "settings.open" ? void opened++ : from(s, id, name, args))(p.host.from);
    check("nothing failed", p.failed, []);
    const list = p.discord.r("lists.tsx").createList({ sections: [{ settings: ["ACCOUNT"] }, { settings: ["LOGOUT"] }] });
    check("a Cinder section on top", list.sections.map(s => s.settings), [["CINDER"], ["ACCOUNT"], ["LOGOUT"]]);
    p.discord.r("config.tsx").SETTING_RENDERER_CONFIG.CINDER.onPress();
    await p.settle();
    check("opens", opened, 1);
    check("switched off: messages are left out", p.state("message.send"), "no");
}
{   // ---- what plugins see of the gateway ----
    const { makeFilter } = await import("../host/gateway.mjs");
    const shapes = { user: ["id", "avatar"], embed: ["title", "author:maker", "access_token"], maker: ["name"], session: ["session_id", "status"], message: ["id", "author:user", "mentions", "mentions:user", "embeds:embed", "referenced_message:message"] };
    const pick = makeFilter({ shapes, events: { READY: ["session_id", "user:user", "sessions:session"], VOICE_STATE_UPDATE: ["user_id", "channel_id", "session_id"], MESSAGE_CREATE: "message", SESSIONS_REPLACE: "session" } });
    check("only the named fields", pick("MESSAGE_CREATE", { id: "1", content: "private", mentions: [{ id: "2", email: "x" }, "3"], embeds: [{ title: "t", access_token: "s", author: { name: "n", email: "x" } }] }),
        { id: "1", mentions: [{ id: "2" }, "3"], embeds: [{ title: "t", author: { name: "n" } }] });
    check("an author isn't sign-in data", pick("MESSAGE_CREATE", { author: { id: "1" } }), { author: { id: "1" } });
    check("a value that became an object", pick("MESSAGE_CREATE", { id: { new_secret: "s" }, author: "s", mentions: [["s2", { new_secret: "s" }]] }), { mentions: [["s2", {}]] });
    check("a shape in itself", pick("MESSAGE_CREATE", { id: "1", referenced_message: { id: "2", content: "x", referenced_message: null } }), { id: "1", referenced_message: { id: "2", referenced_message: null } });
    check("a list as the event", pick("SESSIONS_REPLACE", [{ session_id: "all", x: 1 }, { session_id: "pc", status: "idle" }]), [{ session_id: "all" }, { session_id: "other-device-1", status: "idle" }]);
    check("other events aren't passed on", [pick("VOICE_SERVER_UPDATE", { token: "s", endpoint: "e" }), pick("constructor", {})], [undefined, undefined]);
    check("sign-in data never", pick("READY", { session_id: "mine", resume_gateway_url: "wss", analytics_token: "s", auth_session_id_hash: "h", user: { id: "1", token: "s", phone: "p" }, sessions: [{ session_id: "mine" }, { session_id: "pc" }] }),
        { session_id: "this-device", user: { id: "1" }, sessions: [{ session_id: "this-device" }, { session_id: "other-device-1" }] });
    check("this device's voice state is the only one of its kind", ["mine", "pc"].map(session_id => pick("VOICE_STATE_UPDATE", { user_id: "1", channel_id: "2", session_id }).session_id), ["this-device", "other-device-1"]);
    check("a new session", [pick("READY", { session_id: "next" }).session_id, pick("VOICE_STATE_UPDATE", { session_id: "mine" }).session_id], ["this-device", "other-device-2"]);
    check("the others are numbered, and keep their number", ["pc", "tablet", "mine", "pc", "next"].map(session_id => pick("VOICE_STATE_UPDATE", { session_id }).session_id),
        ["other-device-1", "other-device-3", "other-device-2", "other-device-1", "this-device"]);
    // The second lock: a list that names these by mistake, at every level, still doesn't get them.
    const keys = ["auth_token", "authorization", "Authorization", "auth", "auth_ticket", "token", "analytics_token", "qos_token", "access_token", "auth_session_id_hash", "session_id_hash",
        "static_client_session_id", "resume_gateway_url", "resume_url", "endpoint", "password", "client_secret", "mfa_enabled"];
    const open = makeFilter({ shapes: { any: [...keys, ...keys.map(k => `${k}:any`), "id", "author:any", "in:any"] }, events: { READY: "any", VOICE_SERVER_UPDATE: "any", STREAM_SERVER_UPDATE: "any" } });
    const bad = inside => ({ id: "1", ...Object.fromEntries(keys.map((k, i) => [k, i % 2 ? "SECRET" : { id: "SECRET" }])), ...inside });
    const nested = bad({ author: bad(), in: [bad({ in: bad({ in: [[bad()]] }) })] });
    for (const type of ["READY", "VOICE_SERVER_UPDATE", "STREAM_SERVER_UPDATE"])
        check(`${type}: refused at every level, even when named`, open(type, nested), { id: "1", author: { id: "1" }, in: [{ id: "1", in: { id: "1", in: [[{ id: "1" }]] } }] });
    // The real list, with an event as Discord sends it and secrets in it.
    const list = JSON.parse((await import("node:fs")).readFileSync(new URL("../host/gateway.json", import.meta.url), "utf8"));
    const real = makeFilter(list);
    const user = { id: "1", username: "u", email: "SECRET", phone: "SECRET", mfa_enabled: "SECRET", premium_type: "SECRET" };
    const out = real("READY", { session_id: "SECRET", auth_token: "SECRET", analytics_token: "SECRET", qos_token: "SECRET", resume_gateway_url: "SECRET", auth_session_id_hash: "SECRET", static_client_session_id: "SECRET",
        experiments: "SECRET", guild_experiments: "SECRET", apex_experiments: "SECRET", feature_flags: "SECRET", country_code: "SECRET", user_settings_proto: "SECRET", connected_accounts: ["SECRET"], user, users: [user],
        guilds: [{ id: "2", properties: { name: "g", premium_tier: "SECRET" }, channels: [{ id: "3", type: 0, permission_overwrites: [{ id: "2", type: 0, allow: "0", deny: "1024" }] }], brand_new: "SECRET" }],
        merged_members: [[{ user_id: "1", roles: ["4"] }]], sessions: [{ session_id: "SECRET", activities: [{ name: "a", secrets: { join: "SECRET" }, session_id: "SECRET" }] }] });
    check("READY through the real list", [JSON.stringify(out).includes("SECRET"), out.session_id, out.user, out.guilds[0].channels[0].permission_overwrites[0].deny, out.merged_members[0][0].roles, out.sessions[0].activities[0].name],
        [false, "this-device", { id: "1", username: "u" }, "1024", ["4"], "a"]);
    check("voice and stream servers through the real list", ["VOICE_SERVER_UPDATE", "STREAM_SERVER_UPDATE"].map(t => real(t, { token: "SECRET", endpoint: "SECRET", guild_id: "1" })), [undefined, undefined]);
    check("no event that carries a key", ["VOICE_SERVER_UPDATE", "STREAM_SERVER_UPDATE", "AUTH_SESSION_CHANGE", "ENTITLEMENT_CREATE"].filter(t => t in list.events), []);
    const { NEVER } = await import("../host/gateway.mjs");
    check("the second lock knows them", keys.filter(k => !NEVER.test(k)), []);
    check("and lets these through", ["id", "author", "authors", "author_id", "message_author_id", "session_id"].filter(k => NEVER.test(k)), []);
    check("the list names no sign-in field", [...Object.values(list.shapes), ...Object.values(list.events)].flat().filter(n => NEVER.test(n.split(":")[0])), []);
}
{   // ---- a plugin's own settings, and its requests ----
    const trees = new Map(), requests = [];
    const p = await startPhone({
        plugins: ["textReplace"], settings: REPLACE,
        system: {
            "settings.component": { set(slot, tree) { trees.set(slot, tree); } },
            fetch: { start(...a) { requests.push(a); return true; } },
        },
    });
    const ui = (name, ...args) => p.host.from(0, "settings.component", name, JSON.stringify(args));
    check("nothing is made while the page is closed", trees.size, 0);
    ui("expanded", "TextReplace", true); p.tick(300);
    const inputs = [];
    const walk = n => { if (n.t === "input") inputs.push(n); (n.c ?? []).forEach(walk); };
    const slot = "setting:TextReplace:replace";
    walk(JSON.parse(trees.get(slot)));
    ok("the rule editor is a tree with fields", inputs.some(i => i.v === "/hi") || inputs.length > 0, JSON.stringify(inputs));
    ui("expanded", "TextReplace", false); p.tick(300);
    check("and gone when it is closed", trees.get(slot), "");

    let text;
    fetch("https://example.invalid/a", { method: "POST", body: "é", headers: { "X-A": "1" } }).then(r => r.text()).then(t => text = t);
    check("a request", requests, [["1", "POST", "https://example.invalid/a", { "x-a": "1" }, "w6k=", false]]);
    p.host.from(0, "fetch", "done", JSON.stringify(["1", 200, "", "HTTP/1.1 200\r\nContent-Type: text/plain\r\n", "w7w="]));
    await p.settle();
    check("its answer", text, "ü");
}
done();
