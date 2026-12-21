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
    const p = await startPhone({ discord: chat(sent) });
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
    p.C.hostChanged = () => changes++;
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
    p.host.disconnect(next.session);
    check("gone", p.state("toast"), "starting");
    check("the saved settings are untouched", JSON.stringify([...p.saved]), before);
    ok("and the plugin is still on", p.C.plugins.find(x => x.name === "TextReplace").started);
}
{   // ---- not in this version of Discord ----
    const p = await startPhone({ discord: { "a.tsx": () => ({}), ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })])) } });
    ok("the engine runs", p.reports.includes("running"));
    check("still looking", p.state("toast"), "starting");
    p.discord.fire(60000);
    check("missing", p.state("toast"), "missing");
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
    const pick = makeFilter({ READY: ["session_id", "user.id", "sessions"], VOICE_STATE_UPDATE: ["user_id", "channel_id", "session_id"], MESSAGE_CREATE: ["id", "mentions.id", "embeds"] });
    check("only the named fields", pick("MESSAGE_CREATE", { id: "1", content: "private", mentions: [{ id: "2", email: "x" }], embeds: [{ title: "t", access_token: "s" }] }),
        { id: "1", mentions: [{ id: "2" }], embeds: [{ title: "t" }] });
    check("other events aren't passed on", [pick("VOICE_SERVER_UPDATE", { token: "s", endpoint: "e" }), pick("constructor", {})], [undefined, undefined]);
    check("sign-in data never", pick("READY", { session_id: "mine", resume_gateway_url: "wss", analytics_token: "s", auth_session_id_hash: "h", user: { id: "1", token: "s", phone: "p" }, sessions: [{ session_id: "mine" }, { session_id: "pc" }] }),
        { session_id: "this-device", user: { id: "1" }, sessions: [{ session_id: "this-device" }, { session_id: "other-device" }] });
    check("this device's voice state is the only one of its kind", ["mine", "pc"].map(session_id => pick("VOICE_STATE_UPDATE", { user_id: "1", channel_id: "2", session_id }).session_id), ["this-device", "other-device"]);
    check("a new session", [pick("READY", { session_id: "next" }).session_id, pick("VOICE_STATE_UPDATE", { session_id: "mine" }).session_id], ["this-device", "other-device"]);
}
done();
