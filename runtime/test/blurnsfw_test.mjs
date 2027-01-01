// Node test: BlurNSFW. In NSFW channels (and their threads) attachments reach Phoenix marked as
// spoilers (the IS_SPOILER flag; names unchanged), in new, edited and forwarded messages, history, pins
// and search; other channels, ignored channels and Blur Amount 0 are left alone; loaded messages
// follow setting changes, stop and start; no message hook without an NSFW channel.
// Run: node runtime/test/blurnsfw_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const injected = [];
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    dataLoad: () => "{}", dataSave: () => { },
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
});
const [{ default: Plugin }, { MessageStore }] = await bundle(["plugins/blurNsfw/index.ts", "cinder/stores"]);
C.sync();

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); now += 1000; C.tick?.(); };
await settle();

// A gateway event as Phoenix gets it: plugins first, then Cinder's stores get what Phoenix got.
const gw = (t, d) => {
    const frame = JSON.stringify({ op: 0, t, d });
    const r = C.intercept(t, frame);
    const out = r && r !== "DROP" ? r : frame;
    C.flux(t, out);
    return JSON.parse(out).d;
};
const http = (route, p, body) => { const r = C.http("res:GET " + route, p, 200, JSON.stringify(body)); return r ? JSON.parse(r) : body; };
const att = (id, extra = {}) => ({ id, filename: `${id}.png`, url: `https://cdn.discordapp.com/attachments/x/${id}.png`, content_type: "image/png", ...extra });
const msg = (id, channel_id, extra = {}) => ({ id, channel_id, content: "look", author: { id: "8", username: "u" }, timestamp: "2026-12-18T09:00:00Z", attachments: [att("a" + id)], embeds: [], ...extra });
const names = list => list.map(a => [a.filename, a.flags ?? null]);
const hooked = () => (C.gatewayInterceptors.get("MESSAGE_CREATE")?.size ?? 0) + (C.gatewayInterceptors.get("MESSAGE_UPDATE")?.size ?? 0);
const channels = [
    { id: "100", type: 0, name: "general", nsfw: false },
    { id: "200", type: 0, name: "after-dark", nsfw: true },
];

check("before login: no message hook", hooked(), 0);
gw("READY", { user: { id: "8", username: "u" }, guilds: [{ id: "1", name: "g", channels, threads: [{ id: "210", type: 11, parent_id: "200", name: "t" }] }] });
check("an NSFW channel: hooks new and edited messages", hooked(), 2);

// ---- new and edited messages
check("NSFW channel: attachment marked as a spoiler", names(gw("MESSAGE_CREATE", msg("1", "200")).attachments), [["a1.png", 8]]);
check("other channel: untouched", names(gw("MESSAGE_CREATE", msg("2", "100")).attachments), [["a2.png", null]]);
check("thread in an NSFW channel: marked", names(gw("MESSAGE_CREATE", msg("3", "210")).attachments), [["a3.png", 8]]);
check("already a spoiler: left as sent", names(gw("MESSAGE_CREATE", msg("4", "200", { attachments: [att("a4", { filename: "SPOILER_a4.png" }), att("a4b", { flags: 8 })] })).attachments),
    [["SPOILER_a4.png", null], ["a4b.png", 8]]);
check("other flags kept", names(gw("MESSAGE_CREATE", msg("5", "200", { attachments: [att("a5", { flags: 32 })] })).attachments), [["a5.png", 40]]);
check("forwarded message: snapshot attachments marked",
    names(gw("MESSAGE_CREATE", msg("6", "200", { attachments: [], message_snapshots: [{ message: { content: "", attachments: [att("a6")] } }] })).message_snapshots[0].message.attachments),
    [["a6.png", 8]]);
check("edit: marked", names(gw("MESSAGE_UPDATE", msg("1", "200", { content: "look!" })).attachments), [["a1.png", 8]]);
check("embeds untouched", gw("MESSAGE_CREATE", msg("7", "200", { attachments: [], embeds: [{ type: "image", url: "https://x.test/i.png" }] })).embeds, [{ type: "image", url: "https://x.test/i.png" }]);

// ---- history, pins, search
check("history: NSFW channel marked, names unchanged", http("/channels/:id/messages", "/channels/200/messages", [msg("8", "200"), msg("9", "200")]).map(m => names(m.attachments)[0]), [["a8.png", 8], ["a9.png", 8]]);
check("history: other channel unchanged (body kept)", C.http("res:GET /channels/:id/messages", "/channels/100/messages", 200, JSON.stringify([msg("10", "100")])), "");
check("pins: marked", http("/channels/:id/messages/pins", "/channels/200/messages/pins", { items: [{ pinned_at: "2026-12-18T09:00:00Z", message: msg("11", "200") }], has_more: false }).items[0].message.attachments[0].flags, 8);
check("search: only the NSFW channel's hits marked", http("/guilds/:id/messages/search", "/guilds/1/messages/search", { total_results: 2, messages: [[msg("12", "200")], [msg("13", "100")]] }).messages.map(g => g[0].attachments[0].flags ?? null), [8, null]);

// ---- settings: loaded messages follow
injected.length = 0;
Plugin.settings.store.ignoredChannels = "200";
await settle();
const back = new Map(injected.filter(f => f.t === "MESSAGE_UPDATE").map(f => [f.d.id, f.d]));
check("ignored: loaded messages there get their attachments back", ["1", "3", "5", "6"].map(id => back.get(id) && names(back.get(id).attachments.length ? back.get(id).attachments : back.get(id).message_snapshots[0].message.attachments)),
    [[["a1.png", null]], [["a3.png", null]], [["a5.png", 32]], [["a6.png", null]]]);
check("ignored: no NSFW channel left to blur, no hook", hooked(), 0);
check("ignored: new messages there untouched", names(gw("MESSAGE_CREATE", msg("14", "200")).attachments), [["a14.png", null]]);
injected.length = 0;
Plugin.settings.store.ignoredChannels = "";
await settle();
check("unignored: loaded messages marked again", ["1", "14"].map(id => names(injected.find(f => f.t === "MESSAGE_UPDATE" && f.d.id === id)?.d.attachments ?? [])), [[["a1.png", 8]], [["a14.png", 8]]]);
check("unignored: hooked again", hooked(), 2);
Plugin.settings.store.blurAmount = 0;
check("Blur Amount 0: no blur, no hook", [names(gw("MESSAGE_CREATE", msg("15", "200")).attachments), hooked()], [[["a15.png", null]], 0]);
Plugin.settings.store.blurAmount = 10;
await settle();

// ---- a channel the plugin's own list missed (only Cinder's stores saw it), as after a restart live
C.storeFeed("GUILD_CREATE", { id: "2", name: "g2", channels: [{ id: "300", type: 0, name: "nsfw-test", nsfw: true }] });
C.storeFeed("MESSAGE_CREATE", msg("30", "300"));   // loaded, never seen by the plugin
injected.length = 0;
Plugin.settings.store.ignoredChannels = "999";
await settle();
check("missed channel: a settings change finds it in the stores and marks its loaded messages", names(injected.find(f => f.d.id === "30")?.d.attachments ?? []), [["a30.png", 8]]);
http("/channels/:id/messages", "/channels/300/messages", [msg("31", "300")]);
injected.length = 0;
Plugin.settings.store.ignoredChannels = "999 300";
await settle();
check("ignore after a history load: unblurred", ["30", "31"].map(id => names(injected.find(f => f.d.id === id)?.d.attachments ?? [])), [[["a30.png", null]], [["a31.png", null]]]);
injected.length = 0;
Plugin.settings.store.ignoredChannels = "";
await settle();
check("unignore: blurred again", ["30", "31"].map(id => names(injected.find(f => f.d.id === id)?.d.attachments ?? [])), [[["a30.png", 8]], [["a31.png", 8]]]);

// ---- stop and start
injected.length = 0;
Plugin.stop();
check("stop: hook gone", hooked(), 0);
const restored = new Map(injected.filter(f => f.t === "MESSAGE_UPDATE").map(f => [f.d.id, f.d]));
check("stop: marked loaded messages handed back as sent", ["1", "5", "14"].map(id => restored.get(id) && names(restored.get(id).attachments)), [[["a1.png", null]], [["a5.png", 32]], [["a14.png", null]]]);
check("stop: nothing handed back still marked", [...restored.values()].filter(d => d.attachments?.some(a => a.flags & 8)).map(d => d.id), []);
check("stop: new messages untouched", names(gw("MESSAGE_CREATE", msg("16", "200")).attachments), [["a16.png", null]]);
injected.length = 0;
Plugin.start();
check("start after login: NSFW channels found in the stores, hooked", hooked(), 2);
check("start: loaded messages in NSFW channels marked", injected.some(f => f.d.id === "16" && f.d.attachments[0].flags === 8), true);
check("start: other channels left", injected.some(f => f.d.channel_id === "100"), false);

// Edits can make a spoiler the author's own. Only undo the marks we still own.
{
    const send = (id, attachments, type = "MESSAGE_UPDATE") => gw(type, msg(id, "200", { attachments }));
    const saved = id => MessageStore.getRawMessage("200", id);
    const flags = id => saved(id).attachments.map(a => a.flags ?? null);
    const file = (id, flags) => att(id, { flags });
    const forward = (type, attachments) => gw(type, msg("45", "200", {
        attachments: [], message_snapshots: [{ message: { content: "", attachments } }]
    }));

    for (const id of ["40", "41", "42", "43", "44", "46"]) send(id, [file(id, 32)], "MESSAGE_CREATE");
    send("40", [file("40", 40)]);
    send("41", [att("41", { filename: "SPOILER_41.png", flags: 64 })]);
    gw("MESSAGE_UPDATE", { id: "42", channel_id: "200", content: "text only" });
    send("43", [file("43", 40)]);
    send("43", [file("43", 64)]);
    check("removing a spoiler gets the blur again", flags("43"), [72]);
    send("44", [file("44", 32), att("other")]);
    // A forward can still carry the same attachment after the original is edited.
    forward("MESSAGE_CREATE", [file("44", 32), att("forwarded")]);
    send("44", [file("44", 40), att("other")]);
    forward("MESSAGE_UPDATE", [file("44", 32), file("forwarded", 8)]);
    http("/channels/:id/messages", "/channels/200/messages", [msg("46", "200", { attachments: [file("46", 40)] })]);

    Plugin.settings.store.blurAmount = 0;
    await settle();
    check("an edit added a spoiler flag", flags("40"), [40]);
    check("an edit added a spoiler prefix and changed other flags", names(saved("41").attachments), [["SPOILER_41.png", 64]]);
    check("text-only edits keep the original flags to restore", flags("42"), [32]);
    check("an edit removed the spoiler: restore the newest flags", flags("43"), [64]);
    check("only the first file became a spoiler", flags("44"), [40, null]);
    check("only the second file in the forward became a spoiler",
        names(saved("45").message_snapshots[0].message.attachments), [["44.png", 32], ["forwarded.png", 8]]);
    check("a history refresh can also add a spoiler", flags("46"), [40]);

    Plugin.settings.store.blurAmount = 20;
    await settle();
    check("reapply to loaded attachments", flags("44"), [40, 8]);
    send("47", [file("47", 32)], "MESSAGE_CREATE");
    send("47", [file("47", 40)]);
    Plugin.stop();
    check("stop keeps an edited spoiler", flags("47"), [40]);
    check("stop restores our own marks after reapplying", [flags("42"), flags("43"), flags("44")], [[32], [64], [40, null]]);
    Plugin.settings.store.blurAmount = 10;
    Plugin.start();
    await settle();
}

// ---- no NSFW channels: nothing to do
gw("READY", { user: { id: "8", username: "u" }, guilds: [{ id: "1", name: "g", channels: [{ ...channels[0] }, { ...channels[1], nsfw: false }] }, { id: "2", name: "g2", channels: [{ id: "300", type: 0, name: "nsfw-test", nsfw: false }] }] });
check("channel no longer NSFW: hook gone", hooked(), 0);
gw("CHANNEL_UPDATE", { ...channels[1], guild_id: "1" });
check("CHANNEL_UPDATE marks it NSFW: hooked", hooked(), 2);
gw("CHANNEL_UPDATE", { id: "200", guild_id: "1", type: 0, name: "after-dark", position: 3 });   // no nsfw field
check("CHANNEL_UPDATE without the nsfw field: still hooked", hooked(), 2);
injected.length = 0;
Plugin.settings.store.ignoredChannels = "200";
await settle();
Plugin.settings.store.ignoredChannels = "";
await settle();
gw("CHANNEL_UPDATE", { id: "200", guild_id: "1", type: 0, name: "after-dark" });
injected.length = 0;
Plugin.settings.store.ignoredChannels = "200";
await settle();
Plugin.settings.store.ignoredChannels = "";
await settle();
check("…and unignoring after it still blurs loaded messages again", injected.filter(f => f.d.channel_id === "200" && f.d.attachments?.[0]?.flags === 8).length > 0, true);

// 2.0.101989: the guild being viewed comes as INITIAL_GUILD (where it was a GUILD_CREATE), and
// READY leaves its channels out: with no other NSFW channel known, that one still hooks messages.
gw("CHANNEL_DELETE", { id: "200", guild_id: "1", type: 0 });
check("no NSFW channel left: no message hook", hooked(), 0);
gw("INITIAL_GUILD", { id: "9", name: "viewed", channels: [{ id: "910", type: 0, name: "late-night", nsfw: true }] });
check("an NSFW channel of the guild sent as INITIAL_GUILD: hooked again", hooked(), 2);
check("...and blurred", names(gw("MESSAGE_CREATE", msg("90", "910")).attachments), [["a90.png", 8]]);

// ---- threads and a changed age restriction, for messages that are loaded
const blurredNow = async (channel, change) => {
    injected.length = 0;
    change();
    await settle();
    return injected.filter(f => f.d.channel_id === channel && f.d.attachments).map(f => [f.d.id, f.d.attachments[0].flags ?? null]);
};
gw("CHANNEL_CREATE", { id: "700", guild_id: "1", type: 0, name: "late", nsfw: true });
gw("THREAD_CREATE", { id: "710", guild_id: "1", type: 11, parent_id: "700", name: "t" });
gw("MESSAGE_CREATE", msg("731", "710"));
check("ignoring the channel: its thread's messages as sent", await blurredNow("710", () => { Plugin.settings.store.ignoredChannels = "700"; }), [["731", null]]);
check("no longer ignored: blurred again in the thread", await blurredNow("710", () => { Plugin.settings.store.ignoredChannels = ""; }), [["731", 8]]);
const restrict = nsfw => () => gw("CHANNEL_UPDATE", { id: "700", guild_id: "1", type: 0, name: "late", nsfw });
gw("MESSAGE_CREATE", msg("732", "700"));
check("no longer age-restricted: as sent at once", await blurredNow("700", restrict(false)), [["732", null]]);
check("age-restricted: blurred at once", await blurredNow("700", restrict(true)), [["732", 8]]);
restrict(false)(); await settle();
check("and in its thread", await blurredNow("710", restrict(true)), [["731", 8]]);
check("an update that changes nothing of it: nothing sent", await blurredNow("700", restrict(true)), []);

done();
