// Menus that a plugin's own element opens (runtime/host/*/menu.element.js), and what an entry starts in any menu.
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done } from "./harness.mjs";

const start = async (plugins = [], options = {}) => {
    const d = makeDiscord(options), copied = [];
    const p = await startPhone({ plugins, discord: d.files, system: others({ clipboard: { copy(t) { copied.push(t); return true; } }, ...options.system }) });
    return { d, p, copied, h: p.C.h, openModal: p.shim("@utils/modal").openModal, ...p.shim("@webpack/common") };
};
const SVG = h => h("svg", { viewBox: "0 0 24 24" }, h("path", { fill: "currentColor", d: "M1 1" }));

{   // ---- a long press in a window ----
    const { d, p, h, openModal, ContextMenuApi, Menu } = await start();
    const did = [];
    let on = false;
    openModal(() => h("div", {}, h("div", { onContextMenu: e => ContextMenuApi.openContextMenu(e, () => h(Menu.Menu, { navId: "x" },
        h(Menu.MenuItem, { id: "a", label: "Act", icon: SVG(h), action: () => did.push("act") }),
        h(Menu.MenuCheckboxItem, { id: "b", label: "Tick", checked: on, action: () => { on = !on; } }),
        h(Menu.MenuItem, { id: "c", label: "More" }, h(Menu.MenuItem, { id: "d", label: "Inside", action: () => did.push("inside") })))) }, "press me")));
    await p.settle();
    check("ready", p.state("menu.element"), "yes");
    const hold = async () => { d.sheets[0].root.all("Pressable")[0].props.onLongPress(); await p.settle(); return d.sheets.at(-1).root; };
    let menu = await hold();
    check("a sheet over the window, without a title", [d.sheets.map(s => s.key).at(-1), d.labels(menu), menu.all("Title").length], ["CINDER-MENU", [["Act", "Tick", "More"]], 0]);
    d.press(menu, "Act");
    await p.settle();
    check("acts, and only the menu closes", [did, d.sheets.length], [["act"], 1]);
    menu = await hold();
    d.press(menu, "Tick");
    await p.settle();
    check("a switch closes it too, as on desktop", [on, d.sheets.length], [true, 1]);
    menu = await hold();
    check("and shows its new state the next time", menu.all("Switch")[0].props.value, true);
    d.press(menu, "More");
    await p.settle();
    d.press(d.sheets.at(-1).root, "Inside");
    await p.settle();
    check("a submenu", [did, d.sheets.length], [["act", "inside"], 1]);

    ContextMenuApi.openContextMenu(null, () => h(Menu.Menu, { navId: "x" }));
    await p.settle();
    check("an empty menu doesn't open", d.sheets.length, 1);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- PermissionsViewer: hold a role in its window ----
    const { d, p, copied } = await start(["permissionsViewer"]);
    p.C.storeFeed("READY", { user: { id: "7", username: "me" }, session_id: "s", users: [], private_channels: [], relationships: [], guilds: [{ id: "30", name: "Server", owner_id: "7", roles: [{ id: "30", name: "@everyone", permissions: "0", position: 0 }, { id: "40", name: "Mods", color: 1, permissions: "8", position: 1 }],
        channels: [{ id: "20", type: 0, name: "general", permission_overwrites: [{ id: "40", type: 0, allow: "1024", deny: "0" }] }], threads: [], emojis: [], stickers: [], members: [], member_count: 2 }] });
    d.channels = { 20: { id: "20", guild_id: "30", type: 0, name: "general" } };
    d.press(await d.show(p, "modules/channel/native/ChannelLongPressActionSheet.tsx", { channelId: "20", onClose() { } }), "View Permissions");
    await p.settle();
    const root = d.sheets[0].root;
    root.all("Pressable").filter(b => root.text(b.children).includes("Mods")).at(-1).props.onLongPress();
    await p.settle();
    d.press(d.sheets.at(-1).root, "Copy Role ID");
    await p.settle();
    check("copies its id, and the window stays", [copied, d.sheets.length], [["40"], 1]);
}
{   // ---- what an icon starts doesn't outlive its menu, in any of the three ----
    const { d, p, h, ContextMenuApi, Menu } = await start(["quickMention"]);
    const plugin = p.C.plugins.find(x => x.name === "QuickMention"), fired = [], owners = [];
    const entry = () => h(Menu.MenuItem, { id: "a", label: "Mine", icon: () => { owners.push(p.C.currentOwner()); setInterval(() => fired.push("icon"), 100); return SVG(h); }, action: () => fired.push("tap") });
    plugin.contextMenus.message = plugin.contextMenus["guild-context"] = c => c.push(entry());
    const open = {
        message: () => d.show(p, "modules/messages/native/long_press/LongPressMessageActionSheet.tsx", { channel: { id: "2" }, message: { id: "1", channel_id: "2", state: "SENT", content: "x", author: { id: "3" } } }, "message"),
        server: () => d.show(p, "modules/guild_action_sheet/native/components/GuildActionSheet.tsx", { guild: { id: "30" } }, "server"),
        custom: async () => { p.C.runAs("QuickMention", () => ContextMenuApi.openContextMenu(null, () => h(Menu.Menu, {}, entry()))); await p.settle(); return d.sheets.at(-1).root; },
    };
    for (const [name, show] of Object.entries(open)) {
        // What was still waiting to be drawn again (requestRedraw) also asks a menu that opens meanwhile.
        p.tick(110);
        await p.settle();
        fired.length = owners.length = 0;
        const root = await show();
        for (let i = 0; i < 3; i++) p.tick(110);
        check(`${name}: drawn as the plugin's code, and nothing runs on while it is open`, [owners, fired], [["QuickMention"], []]);
        p.setPlugin("QuickMention", false);
        d.press(root, "Mine");
        await p.settle();
        for (let i = 0; i < 3; i++) p.tick(110);
        check(`${name}: switched off while it is open, a tap does nothing`, fired, []);
        p.setPlugin("QuickMention", true);
        for (const s of [...d.sheets]) d.swipe(s.key);
    }
}
done();
