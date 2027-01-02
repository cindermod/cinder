// A thread open beside its channel: each chat's bar shows its own chat's state (SilentMessageToggle, Preview Message).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000;
Date.now = () => now;
const slots = new Map(), prefs = new Map(), drafts = new Map([["100", "one"], ["1001", ""]]);
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    draftText: id => drafts.get(id) ?? "",
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : prefs.get(p + "." + k),
    settingSet: (p, k, v) => prefs.set(p + "." + k, v),
    uiSet: (name, json) => { json ? slots.set(name, json) : slots.delete(name); }, modalOpen: () => true,
});
const [, , { PermissionsBits: P }, { default: translate }] = await bundle(["plugins/silentMessageToggle/index.tsx", "plugins/previewMessage/index.tsx", "@webpack/common", "plugins/translate/index.tsx"],
    { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1" }, session_id: "chat", private_channels: [],
    guilds: [{
        id: "10", name: "place", owner_id: "9",
        roles: [{ id: "10", permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) }],
        channels: [{ id: "100", type: 0, name: "room", guild_id: "10" }, { id: "200", type: 0, name: "other", guild_id: "10" }],
        threads: [{ id: "1001", parent_id: "100", type: 11, name: "thread", guild_id: "10" }],
    }],
} }));
const settle = async () => { for (let i = 0; i < 4; i++) { now += 300; C.tick(); await Promise.resolve(); } };
const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const own = () => [...slots.keys()].filter(k => k.startsWith("chatbar-buttons:")).sort();
const labels = id => nodes(JSON.parse(slots.get("chatbar-buttons:" + id) ?? "null")).filter(n => n.al).map(n => n.al);
const button = (id, label) => nodes(JSON.parse(slots.get("chatbar-buttons:" + id))).find(n => n.al === label);
// As the native side does it: the chat becomes the one in use, then the click comes.
const click = async (id, label) => { const b = button(id, label).click; C.paneChannel(id); C.uiClick(b, 0); await settle(); };

C.pageTitle("#room | place - Discord");
C.paneChannel("100");
await settle();
check("one chat: one bar", own(), []);
C.paneChannel("1001");
await settle();
check("two chats: a bar each", own(), ["chatbar-buttons:100", "chatbar-buttons:1001"]);
check("Preview Message only where there is text", [labels("100"), labels("1001")].map(l => l.includes("Preview Message")), [true, false]);
const on = () => ["100", "1001"].map(id => labels(id).includes("Disable Silent Message"));
check("silent is off in both", on(), [false, false]);
for (const [id, want] of [["1001", [false, true]], ["100", [true, false]], ["100", [false, false]], ["1001", [false, true]]]) {
    await click(id, want[id === "100" ? 0 : 1] ? "Enable Silent Message" : "Disable Silent Message");
    check("a click in " + id, on(), want);
}
for (const id of ["100", "1001", "100"]) {
    C.paneChannel(id, "1");
    await settle();
    check("pointing at " + id + " changes neither", on(), [false, true]);
}
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ sourceLanguage: "en", translation: "salut" }) });
translate.settings.store.autoTranslate = true;
await settle();
for (const id of ["100", "1001"]) {
    await translate.onBeforeMessageSend(id, { content: "hello" });
    now += 300; C.tick(); await Promise.resolve();
    check("translated in " + id + ": the tooltip is there", ["100", "1001"].filter(i => slots.get("chatbar-buttons:" + i).includes("Auto Translate Enabled")), [id]);
    for (let i = 0; i < 3; i++) await settle();
}
translate.settings.store.autoTranslate = false;
await settle();
const late = button("1001", "Disable Silent Message").click;
C.pageTitle("#other | place - Discord");
C.paneChannel("200");
await settle();
check("another channel: one bar again", own(), []);
C.uiClick(late, 0);
C.paneChannel("1001");
C.pageTitle('"thread" | place - Discord');
await settle();
ok("a click on a bar that is gone does nothing", slots.get("chatbar-buttons").includes("Disable Silent Message"));
done();
