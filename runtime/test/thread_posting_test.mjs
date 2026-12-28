// Exercise the plugin paths with real stores, synthetic permissions and no outgoing requests.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map(), drafts = [], requests = [];
const C = bootCinder({
    pluginEnabled: p => p !== "NoReplyMention", now: () => 1000, messageClicksOn: () => true,
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : stored.get(p + "." + k),
    settingSet: (p, k, v) => stored.set(p + "." + k, v),
    appendDraftText: t => drafts.push(t) > 0,
    rest: (id, method, url) => { requests.push([method, url]); return false; },
});
const [{ default: reactions }, { PermissionsBits: P }, ...plugins] = await bundle([
    "plugins/whoReacted/index.tsx", "@webpack/common", "plugins/quickReply/index.ts",
    "plugins/quickMention/index.tsx", "plugins/greetStickerPicker/index.tsx", "plugins/messageClickActions/index.ts",
], { imports: BOOT_IMPORTS });
C.sync();
ok("all five plugins started", reactions.started && plugins.every(p => p.default.started));

const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const channel = (id, deny) => ({
    id, type: 0, guild_id: "10", permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(deny) }],
});
flux("READY", {
    user: { id: "1", username: "me" },
    private_channels: [{ id: "77", type: 1, recipient_ids: ["2"] }],
    guilds: [{
        id: "10", owner_id: "9", roles: [{ id: "10", permissions: String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) }],
        channels: [channel("100", P.SEND_MESSAGES), channel("101", P.SEND_MESSAGES_IN_THREADS)],
        threads: ["100", "101"].map(parent_id => ({ parent_id, id: parent_id + "1", type: 11 })),
    }],
});
const message = (channel_id, id, author) => ({
    id, channel_id, guild_id: channel_id === "77" ? undefined : "10", type: 0, content: "sample",
    author: { id: author, username: "user" + author }, flags: 0,
    reactions: [{ emoji: { id: null, name: "test" }, count: 1 }],
});
const menu = (plugin, m) => JSON.parse(C.messageMenu(plugin, JSON.stringify(m)) || "null")?.add ?? [];
const who = message => {
    const children = [];
    reactions.contextMenus.message(children, { message });
    return !!children[0]?.props.action;
};
const click = m => JSON.parse(C.messageClick(JSON.stringify(m), "2", "{}") || "{}").cmds?.[0]?.cmd;
const key = mods => JSON.parse(C.keyDown("38", mods, "0") || "{}").cmds?.[0]?.cmd;

for (const [id, allowed] of [["100", false], ["1001", true], ["101", true], ["1011", false], ["77", true]]) {
    C.setSelected(id);
    C.paneChannel(id);
    const mine = message(id, id + "2", "1"), other = message(id, id + "3", "2");
    flux("MESSAGE_CREATE", mine);
    flux("MESSAGE_CREATE", other);
    const expected = allowed ? ["reply", "edit"] : [undefined, undefined];
    check("double-click " + id, [click(other), click(mine)], expected);
    check("keyboard " + id, [key("1"), key("3")], expected);
    check("Quick Mention " + id, menu("QuickMention", other).length > 0, allowed);
    if (id === "100" || id === "101")
        check("server join " + id, menu("GreetStickerPicker", { ...other, type: 7 }).length > 0, allowed);
    reactions.settings.store.disableReadOnlyChannels = true;
    check("hide read-only reactions " + id, who(other), allowed);
    reactions.settings.store.disableReadOnlyChannels = false;
    ok("ordinary reaction menu " + id, who(other));
}

C.setSelected("1001");
C.paneChannel("1001");
const input = message("1001", "10013", "2");
const action = () => menu("QuickMention", input)[0]?.id;
C.menuAction("QuickMention", action());
check("mention in a writable thread", drafts, ["<@2> "]);
const stale = action();
ok("second mention action exists before the change", stale != null);
flux("CHANNEL_UPDATE", channel("100", P.SEND_MESSAGES_IN_THREADS));
C.menuAction("QuickMention", stale);
check("parent permissions changed after opening the menu", drafts, ["<@2> "]);
check("fresh actions reflect updated parent overwrites", [action(), click(input)], [undefined, undefined]);
check("no requests", requests, []);
done();
