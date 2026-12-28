// Chat buttons follow the visible composer's posting permissions. Translate uses both mouse buttons.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000;
const slots = new Map(), prefs = new Map();
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : prefs.get(p + "." + k),
    settingSet: (p, k, v) => prefs.set(p + "." + k, v),
    uiSet: (name, json) => { slots.set(name, json); }, modalOpen: () => true,
});
const [{ default: plugin }, { PermissionsBits: P }] = await bundle(["plugins/translate/index.tsx", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();
ok("Translate started", plugin.started);
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const channel = (id, deny = 0n) => ({
    id, type: 0, guild_id: "10", permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(deny) }],
});
flux("READY", {
    user: { id: "1" },
    private_channels: [{ id: "70", type: 1, recipient_ids: ["2"] }, { id: "71", type: 3, recipient_ids: ["2", "3"] }],
    guilds: [{
        id: "10", owner_id: "9", roles: [{ id: "10", permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) }],
        channels: [channel("100"), channel("101", P.SEND_MESSAGES), channel("102", P.SEND_MESSAGES_IN_THREADS), channel("103", P.VIEW_CHANNEL)],
        threads: ["100", "101", "102", "103"].map(parent_id => ({ parent_id, id: parent_id + "1", type: 11 })),
    }],
});
const settle = async () => { for (let i = 0; i < 4; i++) { now += 300; C.tick(); await Promise.resolve(); } };
const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const button = () => nodes(JSON.parse(slots.get("chatbar-buttons") || "null")).find(n => n.al === "Open Translate Modal");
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
done();
