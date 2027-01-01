// Node test: HideMedia. Hiding a message hands Phoenix a MESSAGE_UPDATE without its attachments,
// embeds, stickers and components; new, edited and fetched copies come without them while it is
// hidden; Show Media (or turning the plugin off) gives them back; the hidden ids are kept in the
// DataStore under Vencord's key. Run: node runtime/test/hidemedia_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const injected = [];
let data = JSON.stringify({});
let now = 1000;
let enabled = true;
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    dataLoad: () => data, dataSave: v => { data = v; },
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
});
const [{ default: Plugin }, { get }] = await bundle(["plugins/hideMedia/index.tsx", "@api/DataStore"]);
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
const media = { attachments: [{ id: "a1", filename: "cat.png", url: "https://cdn.discordapp.com/a/cat.png" }], embeds: [{ type: "image", url: "https://x.test/i.png" }], sticker_items: [{ id: "s1", name: "wave", format_type: 1 }], components: [{ type: 1, components: [] }] };
const msg = (id, extra = {}) => ({ id, channel_id: "c1", content: "look", author: { id: "8", username: "u" }, timestamp: "2026-12-18T09:00:00Z", attachments: [], embeds: [], sticker_items: [], components: [], ...extra });
const items = m => (JSON.parse(C.messageMenu("HideMedia", JSON.stringify(m)) ?? "null")?.add ?? []).filter(i => i.label === "Hide Media" || i.label === "Show Media");
const label = m => items(m).map(i => i.label);
const click = async m => { C.menuAction("HideMedia", items(m)[0].id); await settle(); };
const mediaFields = m => ({ attachments: m.attachments, embeds: m.embeds, sticker_items: m.sticker_items, components: m.components });
const NONE = { attachments: [], embeds: [], sticker_items: [], components: [] };

const hooked = () => (C.gatewayInterceptors.get("MESSAGE_CREATE")?.size ?? 0) + (C.gatewayInterceptors.get("MESSAGE_UPDATE")?.size ?? 0);
check("nothing hidden: no gateway hook (no cost per message)", hooked(), 0);
const m1 = gw("MESSAGE_CREATE", msg("1", media));
check("not hidden: passes untouched", mediaFields(m1), media);
check("menu: Hide Media on a message with media", label(m1), ["Hide Media"]);
check("menu: nothing on a message without media", label(msg("2")), []);
check("menu: a forwarded message with media counts", label(msg("3", { message_snapshots: [{ message: { content: "", attachments: media.attachments, embeds: [] } }] })), ["Hide Media"]);

// A pair of clicks can arrive before either has saved, and stop can overtake a pending start.
const left = gw("MESSAGE_CREATE", msg("61", media)), right = gw("MESSAGE_CREATE", msg("62", media));
const choose = m => C.menuAction("HideMedia", items(m)[0].id);
const saved = async () => [...(await get("HideAttachments_HiddenIds") ?? [])].sort();
const enable = on => { enabled = on; C.sync(); };
choose(left); choose(right);
await settle();
check("two quick hides save both choices", [await saved(), label(left), label(right)], [["61", "62"], ["Show Media"], ["Show Media"]]);
injected.length = 0;
enable(false);
await settle();
check("stop restores both", injected.map(f => f.d.id).sort(), ["61", "62"]);
injected.length = 0;
enable(true); enable(false);
await settle();
check("a late start cannot hide anything while off", [hooked(), injected.length, Plugin.shouldHide("62")], [0, 0, false]);
enable(true);
await settle();
check("a settled start restores both choices", [hooked(), label(left), label(right)], [2, ["Show Media"], ["Show Media"]]);
choose(left); enable(false);
await settle();
check("a click from an old run cannot reattach hooks", [hooked(), Plugin.shouldHide("62")], [0, false]);
enable(true);
await settle();
for (const m of [left, right]) if (Plugin.shouldHide(m.id)) await click(m);
check("showing everything releases the hooks", [hooked(), await saved()], [0, []]);
injected.length = 0;

// ---- hide
await click(m1);
const upd = injected.at(-1);
check("hide: Phoenix gets a MESSAGE_UPDATE without the media", [upd?.t, upd && mediaFields(upd.d), upd?.d.content, upd?.d.id], ["MESSAGE_UPDATE", NONE, "look", "1"]);
check("hide: hooks new and edited messages", hooked(), 2);
check("hide: kept under Vencord's DataStore key", [...(await get("HideAttachments_HiddenIds") ?? [])], ["1"]);
const shown = { ...m1, ...NONE };   // what Phoenix now has
check("menu: Show Media once hidden", label(shown), ["Show Media"]);
check("accessory: Media Hidden", JSON.stringify(Plugin.renderMessageAccessory({ message: shown })).includes("Media Hidden"), true);
check("accessory: nothing on other messages", Plugin.renderMessageAccessory({ message: msg("2") }), null);

// ---- while hidden
check("edit: comes without media", mediaFields(gw("MESSAGE_UPDATE", msg("1", { content: "look!", embeds: [{ type: "link", url: "https://late.test" }] }))).embeds, []);
// (a fetch returns the message as it is now: with the link preview the edit brought)
const history = JSON.parse(C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify([msg("1", { ...media, embeds: [{ type: "link", url: "https://late.test" }] }), msg("4", media)])));
check("history: the hidden one without media, others untouched", history.map(m => m.attachments.length), [0, 1]);

// ---- show
await click(shown);
const back = injected.at(-1);
check("show: the media back, with the late link preview", [back.t, back.d.attachments, back.d.embeds, back.d.sticker_items, back.d.components],
    ["MESSAGE_UPDATE", media.attachments, [{ type: "link", url: "https://late.test" }], media.sticker_items, media.components]);
check("show: last one shown, hooks gone", hooked(), 0);
check("show: dropped from the DataStore", [...(await get("HideAttachments_HiddenIds") ?? [])], []);
check("shown: new copies keep their media", gw("MESSAGE_UPDATE", msg("1", media)).attachments.length, 1);

// ---- forwarded messages: the snapshot's media goes too
const fwd = gw("MESSAGE_CREATE", msg("5", { message_snapshots: [{ message: { content: "orig", attachments: media.attachments, embeds: media.embeds } }] }));
await click(fwd);
check("forward: snapshot media hidden", injected.at(-1).d.message_snapshots[0].message.attachments, []);

// ---- turning the plugin off shows everything again; a saved id applies after a restart
injected.length = 0;
Plugin.stop();
check("stop: hooks gone", hooked(), 0);
check("stop: hidden media handed back", injected.map(f => [f.d.id, f.d.message_snapshots?.[0]?.message.attachments.length]), [["5", 1]]);
await Plugin.start();
check("restart: the saved id is hidden again", mediaFields(gw("MESSAGE_CREATE", msg("5", media))), NONE);

// ---- after a restart: only the history copy (without media) is known, in the stores and in the
// native message cache the message menu reads (which a MESSAGE_UPDATE Cinder hands Phoenix doesn't reach)
Plugin.stop();
await Plugin.start();
const page = JSON.parse(C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify([msg("5", media)])) || "null");
check("restart path: hidden id fetched in history comes without media", page && mediaFields(page[0]), NONE);
await click(msg("5", { ...NONE }));
check("restart path: Show Media gives the media back", [injected.at(-1).d.id, mediaFields(injected.at(-1).d)], ["5", media]);
check("restart path: menu still offers Hide Media (native cache still without media)", label(msg("5", { ...NONE })), ["Hide Media"]);
await click(msg("5", { ...NONE }));
check("restart path: Hide again hands Phoenix the message without media", [injected.at(-1).d.id, mediaFields(injected.at(-1).d)], ["5", NONE]);
await click(msg("5", { ...NONE }));
check("restart path: and Show again brings it back", mediaFields(injected.at(-1).d), media);
injected.length = 0;
Plugin.stop();
check("stop: shown messages are not sent again", injected.map(f => f.d.id), []);

// ---- off and on again in the same session, the menu's copy without media
await Plugin.start();
const nm = gw("MESSAGE_CREATE", msg("7", media));
await click(nm);
injected.length = 0;
Plugin.stop();
check("off: hidden media handed back", injected.map(f => [f.d.id, mediaFields(f.d)]), [["7", media]]);
injected.length = 0;
await Plugin.start();
await settle();
check("on again: hidden again, as Vencord's patch does", injected.map(f => [f.d.id, mediaFields(f.d)]), [["7", NONE]]);
check("on again: menu offers Show Media (menu copy without media)", label(msg("7", { ...NONE })), ["Show Media"]);
await click(msg("7", { ...NONE }));
check("on again: Show Media gives the media back", mediaFields(injected.at(-1).d), media);
check("on again: then Hide Media", label(msg("7", { ...NONE })), ["Hide Media"]);

// Empty fields on wire edits mean removal. Omitted fields keep their last value.
// A locally stripped copy must not look like a subsequent removal.
const hideEdit = async id => { await click(gw("MESSAGE_CREATE", msg(id, media))); };
await hideEdit("8");
const change = { id: "8", channel_id: "c1", attachments: [] };
check("removal edit needs no rewrite", gw("MESSAGE_UPDATE", change), change);
gw("MESSAGE_UPDATE", { id: "8", channel_id: "c1", content: "changed" });
await click(msg("8"));
check("show cannot restore a removed attachment or lose omitted fields",
    mediaFields(injected.at(-1).d), { ...media, attachments: [] });

await hideEdit("9");
gw("MESSAGE_UPDATE", { id: "9", channel_id: "c1", ...NONE });
injected.length = 0;
Plugin.stop();
check("stop cannot restore removed media", injected.map(f => mediaFields(f.d)), [NONE]);
await Plugin.start();
await click(msg("9"));
check("show after restart still has no media", mediaFields(injected.at(-1).d), NONE);

const nested = { message_snapshots: [{ message: { content: "forward", attachments: media.attachments } }] };
const plain = { message_snapshots: [{ message: { content: "forward", attachments: [] } }] };
await click(gw("MESSAGE_CREATE", msg("10", nested)));
gw("MESSAGE_UPDATE", { id: "10", channel_id: "c1", ...plain });
await click(msg("10", plain));
check("cleared forwarded attachment stays gone", injected.at(-1).d.message_snapshots, plain.message_snapshots);

await hideEdit("11");
const emptyPage = [msg("11")];
const unchanged = C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify(emptyPage));
check("empty history needs no rewrite", unchanged ? JSON.parse(unchanged) : emptyPage, emptyPage);
await click(msg("11"));
check("a new empty history cannot bring old originals back", mediaFields(injected.at(-1).d), NONE);

await hideEdit("12");
C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify([msg("12")]));
check("an empty history leaves no hidden media indicator", Plugin.renderMessageAccessory({ message: msg("12") }), null);
Plugin.stop();
await Plugin.start();
await click(msg("12"));
check("a restart after an empty history cannot restore stale media", mediaFields(injected.at(-1).d), NONE);

await hideEdit("13");
await click(msg("13"));
gw("MESSAGE_UPDATE", { id: "13", channel_id: "c1", ...NONE });
check("newly empty message has no hide command", label(msg("13")), []);

await hideEdit("14");
Plugin.stop();
gw("MESSAGE_UPDATE", { id: "14", channel_id: "c1", ...NONE });
await Plugin.start();
await click(msg("14"));
check("a removal while disabled survives re-enabling and showing", mediaFields(injected.at(-1).d), NONE);

// Pinned messages and search results are fetched on their own.
gw("MESSAGE_CREATE", msg("15", media));
await click(msg("15", media));
const got = (route, path, body) => { const r = C.http(`res:GET ${route}`, path, 200, JSON.stringify(body)); return r ? JSON.parse(r) : body; };
const pair = () => [msg("15", media), msg("16", media)];
const count = l => l.map(m => m.attachments.length);
check("pins: the hidden one without media", [
    count(got("/channels/:id/messages/pins", "/channels/c1/messages/pins", { items: pair().map(message => ({ message })) }).items.map(i => i.message)),
    count(got("/channels/:id/pins", "/channels/c1/pins", pair())),
], [[0, 1], [0, 1]]);
check("search: the hidden one without media", ["guilds", "channels"].map(k =>
    count(got(`/${k}/:id/messages/search`, `/${k}/c1/messages/search`, { messages: pair().map(m => [m]) }).messages.flat())), [[0, 1], [0, 1]]);
await click(msg("15"));
check("show after a search: the media back", mediaFields(injected.at(-1).d), media);

done();
