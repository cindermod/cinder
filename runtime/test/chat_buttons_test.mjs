// Chat buttons follow the visible composer's posting permissions. Translate uses both mouse buttons.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000, draft = "", sampleOn = false, held = false;
const slots = new Map(), prefs = new Map();
const C = bootCinder({
    changesHeld: () => held,
    now: () => now, pluginEnabled: name => name !== "ButtonSample" || sampleOn,
    draftText: () => draft,
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : prefs.get(p + "." + k),
    settingSet: (p, k, v) => prefs.set(p + "." + k, v),
    uiSet: (name, json) => { slots.set(name, json); }, modalOpen: () => true,
});
const [{ default: plugin }, { PermissionsBits: P }, { ChatBarButton }] = await bundle([
    "plugins/translate/index.tsx", "@webpack/common", "@api/ChatButtons", "plugins/previewMessage/index.tsx",
], { imports: BOOT_IMPORTS });
C.sync();
ok("Translate started", plugin.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const channel = (id, deny = 0n) => ({
    id, type: 0, guild_id: "10", permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(deny) }],
});
flux("READY", {
    user: { id: "1" }, session_id: "chat",
    private_channels: [{ id: "70", type: 1, recipient_ids: ["2"] }, { id: "71", type: 3, recipient_ids: ["2", "3"] }],
    guilds: [{
        id: "10", owner_id: "9", roles: [{ id: "10", permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) }],
        channels: [channel("100"), channel("101", P.SEND_MESSAGES), channel("102", P.SEND_MESSAGES_IN_THREADS), channel("103", P.VIEW_CHANNEL)],
        threads: ["100", "101", "102", "103"].map(parent_id => ({ parent_id, id: parent_id + "1", type: 11 })),
    }],
});
const settle = async () => { for (let i = 0; i < 4; i++) { now += 300; C.tick(); await Promise.resolve(); } };
const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const button = (label = "Open Translate Modal") => nodes(JSON.parse(slots.get("chatbar-buttons") || "null")).find(n => n.al === label);
const visible = async id => { C.paneChannel(id); await settle(); return !!button(); };
const compare = async (label, ids, expected) => {
    const actual = [];
    for (const id of ids) actual.push(await visible(id));
    check(label, actual, expected);
};
await compare("DM, group DM and missing channel", ["70", "71", "404"], [true, true, false]);
await compare("threads use the thread posting permission", ["1001", "1011", "1021", "1031"], [true, true, false, false]);
await compare("text needs both view and send", ["100", "101", "102", "103"], [true, false, true, false]);

C.openChannel("101");
for (const type of [10, 11, 12]) {
    flux("THREAD_CREATE", { id: "200", parent_id: "101", guild_id: "10", type });
    ok("visible thread can post even if the open parent cannot " + type, await visible("200"));
}
const old = button().click;
flux("CHANNEL_UPDATE", channel("101", P.SEND_MESSAGES_IN_THREADS));
await settle();
ok("parent overwrite changed without a pane change", !button());
C.uiClick(old, 2);
await settle();
check("retired button cannot toggle translation", plugin.settings.store.autoTranslate, false);
flux("CHANNEL_UPDATE", channel("101"));
await settle();
ok("posting restored", button());
flux("CHANNEL_DELETE", { id: "101" });
await settle();
ok("missing parent", !button());

ok("normal text channel", await visible("100"));
check("a button is as big as Phoenix's own, with room for a 24 px icon", (({ w, h, size }) => [w, h, size])(button().st), [32, 32, 24]);
const auto = () => plugin.settings.store.autoTranslate;
const dialogs = () => [...slots].filter(([key, json]) => key.startsWith("modal:") && json).map(([, json]) => json);
C.uiClick(button().click, 0);
await settle();
check("left click opens settings without toggling translation", [dialogs().some(d => d.includes("Language your messages are translated from")), auto()], [true, false]);
C.uiClick(button().click, 2);
await settle();
check("right click enables translation and explains it", [auto(), dialogs().some(d => d.includes("Cinder Auto-Translate Enabled"))], [true, true]);
C.uiClick(button().click, 2);
await settle();
check("right click again disables translation", auto(), false);
// The keys held come with a press from the native side: 1 ctrl, 2 shift, 4 alt, 8 the Windows key.
C.uiClick(String(button().click), "0", "2");
await settle();
check("Shift-click enables translation", auto(), true);
C.uiClick(String(button().click), "0", "3");
await settle();
check("Shift-click with Ctrl held as well disables it", auto(), false);
C.uiClick(String(button().click), "0", "5");
await settle();
check("a click with only other keys toggles nothing", auto(), false);

// Vencord's tooltip above the button for two seconds after a message was translated.
const tip = () => JSON.stringify(slots.get("chatbar-buttons")).includes("Auto Translate Enabled");
const translated = async () => {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ sourceLanguage: "en", translation: "salut" }) });
    const message = { content: "hello" };
    await plugin.onBeforeMessageSend("100", message);
    now += 300; C.tick(); await Promise.resolve();
    return message.content;
};
check("not translated, no tooltip", [await translated(), tip()], ["hello", false]);
plugin.settings.store.autoTranslate = true;
await settle();
ok("Auto Translate alone shows no tooltip", !tip());
check("translated: the tooltip shows", [await translated(), tip()], ["salut", true]);
ok("the button is still there under it", !!button());
now += 1000; C.tick(); await Promise.resolve();
check("another message a second later starts the two seconds again", [await translated(), tip()], ["salut", true]);
now += 1300; C.tick(); await settle();
ok("2.8 seconds after it at most: gone", !tip() && !!button());
plugin.settings.store.showAutoTranslateTooltip = false;
check("the tooltip turned off", [await translated(), tip()], ["salut", false]);
plugin.settings.store.showAutoTranslateTooltip = true;
plugin.settings.store.autoTranslate = false;
now += 2500; await settle();

// A user plugin button immediately follows Preview Message when there is a draft.
const hits = [];
C.beginUser();
C.definePlugin({
    name: "ButtonSample", authors: [], description: "Test a chat button",
    chatBarButton: {
        render: () => C.h(ChatBarButton, {
            tooltip: "Sample", onClick: () => hits.push("left"), onContextMenu: () => hits.push("right"),
        }),
    },
});
C.endUser();
const toggle = on => { sampleOn = on; C.sync(); };
const sample = () => button("Sample").click;
const click = id => { C.uiClick(id, 0); C.uiClick(id, 2); return hits.splice(0); };
toggle(true);
draft = "test";
C.draftChanged();
await settle();
const preview = button("Preview Message").click;
check("both actions on the user's button", click(sample()), ["left", "right"]);
draft = "";
C.draftChanged();
await settle();
ok("the preview disappeared", !button("Preview Message"));
check("a late preview click cannot reach its neighbour", click(preview), []);

const oldChat = sample();
C.paneChannel("71");
check("a click cannot follow a channel change before redraw", click(oldChat), []);
await settle();
check("a click cannot follow a channel change after redraw", click(oldChat), []);
const current = sample();
await settle();
check("the same button in the same chat keeps its id", sample(), current);
check("a fresh click in a group DM works", click(current), ["left", "right"]);

await visible("1001");
const oldThread = sample();
flux("CHANNEL_UPDATE", channel("100", P.SEND_MESSAGES_IN_THREADS));
check("posting lost before redraw", click(oldThread), []);
await settle();
ok("the old buttons disappeared", !button("Sample") && !button());
await visible("100");
const beforeStop = sample();
toggle(false);
check("switched off before redraw", click(beforeStop), []);
toggle(true);
check("restarting cannot revive the old target", click(beforeStop), []);
await settle();
check("the new start has its own button", click(sample()), ["left", "right"]);

const shown = sample();
prefs.set("Cinder.uiElements", JSON.stringify({ chatBarButtons: { ButtonSample: { enabled: false } } }));
check("hidden in settings before redraw", click(shown), []);
prefs.delete("Cinder.uiElements");

// A second connected account can make the current chat uncertain without a new login.
const hold = value => { held = value; C.accountsChanged(); };
held = true;
check("account uncertain before the notification", click(shown), []);
C.accountsChanged();
hold(false);
check("a short hold retires clicks even before redraw", click(shown), []);
await settle();
const back = sample();
check("a fresh button works after a short hold", click(back), ["left", "right"]);
hold(true);
await settle();
ok("no chat buttons while the account is uncertain", !button() && !button("Sample"));
hold(false);
await settle();
check("a retired click stays retired after the hold", click(back), []);
const restored = sample();
check("the new button works after the hold", click(restored), ["left", "right"]);

C.intercept("send:6", JSON.stringify({ op: 6, d: { session_id: "chat" } }));
check("the old button stops while reconnecting", click(restored), []);
await settle();
ok("waiting for the session", !button("Sample"));
flux("RESUMED", {});
await settle();
check("a resume does not revive old clicks", click(restored), []);
const resumed = sample();
check("buttons return on a confirmed resume", click(resumed), ["left", "right"]);

C.http("req:POST /auth/logout", "/auth/logout", 0, "{}");
check("signed out before redraw", click(resumed), []);
await settle();
ok("a redraw cannot give a signed-out user new buttons", !button() && !button("Sample"));
ok("a cached DM cannot bring back the buttons", !await visible("70") && !button("Sample"));
done();
