// Plugins' entries in the sheets of channels, users, servers, roles and emoji (runtime/host/*/menu.*.js).
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const CHANNEL = "modules/channel/native/ChannelLongPressActionSheet.tsx", THREAD = "modules/threads/native/components/ThreadLongPressActionSheet.tsx";
const GUILD = "modules/guild_action_sheet/native/components/GuildActionSheet.tsx", USER = "modules/user_profile/native/UserProfileOverflowMenu.tsx";
const ROLES = "modules/user_profile/native/UserProfileRolesCard.tsx", EMOJI = "modules/messages/native/emoji/MessageEmojiActionSheet.tsx";
const role = { id: "40", name: "Mods", color: 0xff0000, permissions: "8", position: 1, icon: null };
const READY = {
    user: { id: "7", username: "me" }, session_id: "this-device", relationships: [], read_state: { entries: [] },
    users: [{ id: "8", username: "friend", avatar: "abc" }],
    private_channels: [{ id: "50", type: 1, recipient_ids: ["8"], recipients: [{ id: "8", username: "friend", avatar: "abc" }] }, { id: "51", type: 3, name: "group", recipients: [{ id: "8", username: "friend" }] }],
    guilds: [{ id: "30", name: "Server", icon: "ic", banner: "ba", owner_id: "7", properties: { id: "30", name: "Server", icon: "ic", banner: "ba", owner_id: "7" }, roles: [{ id: "30", name: "@everyone", permissions: "0", position: 0 }, role],
        channels: [{ id: "20", type: 0, name: "general", permission_overwrites: [] }], threads: [], emojis: [{ id: "60", name: "blob", animated: true }], stickers: [], members: [], member_count: 2 }],
};
const start = async (plugins, options = {}) => {
    const d = makeDiscord(options.discord), copied = [];
    d.channels = { 20: { id: "20", guild_id: "30", type: 0, name: "general" }, 21: { id: "21", guild_id: "30", type: 11, name: "thread" }, 50: { id: "50", type: 1, recipients: ["8"], name: "" }, 51: { id: "51", type: 3, recipients: ["8"], name: "group" } };
    const p = await startPhone({ plugins, discord: { ...d.files, ...options.files }, system: others({ clipboard: { copy(t) { copied.push(t); return true; } } }) });
    p.C.storeFeed("READY", READY);
    d.select("20");
    await p.settle();
    return { d, p, copied };
};
const spy = p => { const asked = []; const real = p.C.navMenu; p.C.navMenu = (...a) => { asked.push(a); return real(...a); }; return asked; };
const stock = [["Mark As Read"], ["Mute"]];

{   // ---- channels, threads, groups, private chats ----
    const { d, p } = await start(["viewRaw", "permissionsViewer", "viewIcons"]);
    const asked = spy(p);
    const root = await d.show(p, CHANNEL, { channelId: "20", onClose() { } }, "ChannelLongPress-20");
    const groups = d.labels(root);
    check("the entries of a channel, above the last group", [groups[0], [...groups[1]].sort(), groups[2]], [["Mark As Read"], ["View Permissions", "View Raw"], ["Mute"]]);
    d.press(root, "View Raw");
    await p.settle();
    ok("it is that channel, in a window that replaced the menu", d.sheets.length === 1 && /"id": "20"/.test(d.sheets[0].root.text()), d.sheets.at(-1)?.root.text());

    const thread = await d.show(p, THREAD, { channelId: "21", onClose() { } });
    ok("a thread has them too", d.labels(thread).flat().includes("View Raw") && d.labels(thread).at(-1)[0] === "Copy Thread ID", JSON.stringify(d.labels(thread)));
    await d.show(p, CHANNEL, { channelId: "51", onClose() { } });
    const dm = await d.show(p, CHANNEL, { channelId: "50", onClose() { } });
    check("each kind asks for Vencord's menu of that kind, once", asked.map(a => a.slice(0, 2)), [["channel-context", "20"], ["thread-context", "21"], ["gdm-context", "51"], ["user-context", "8"]]);
    ok("a private chat has a user's entries", d.labels(dm).flat().some(l => /Avatar|Raw/.test(l)), JSON.stringify(d.labels(dm)));
    check("a channel that isn't there", (await d.show(p, CHANNEL, { channelId: "99", onClose() { } })).tree(), []);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running"), p.log.filter(l => l.startsWith("error"))], [[], [], []]);
}
{   // ---- a server ----
    const { d, p } = await start(["viewRaw", "serverInfo", "viewIcons", "permissionsViewer"]);
    const root = await d.show(p, GUILD, { guild: { id: "30", name: "Server" } }, "GuildActionSheet:30");
    const groups = d.labels(root);
    check("below Discord's groups", groups.slice(0, 2), [["Create Channel"], ["Edit Server Profile", "Leave Server"]]);
    ok("every plugin's entry", ["Server Info", "View Raw", "View Permissions"].every(l => groups[2].includes(l)), JSON.stringify(groups));
    ok("no icons, like the rest of this sheet", root.all("Group").at(-1).props.hasIcons === false && !root.all("Icon").length);
    d.press(root, "View Raw");
    await p.settle();
    ok("it is that server", /"id": "30"/.test(d.sheets[0].root.text()));
}
{   // ---- a user: the "..." of the profile ----
    const { d, p, copied } = await start(["copyUserURLs", "viewIcons", "accountPanelServerProfile"]);
    const root = d.mount(p, USER, { user: { id: "8" }, currentUser: { id: "7" }, displayProfile: { guildId: "30" }, channel: { id: "20", guild_id: "30" } });
    const [popup] = root.all("Popup");
    check("a section between Discord's", [popup.props.sections.length, popup.props.sections[0], popup.props.sections[2]], [3, ["Copy User ID"], ["Block"]]);
    ok("with the entries", popup.props.sections[1].includes("Copy User URL") || popup.props.sections[1].some(l => /URL/.test(l)), JSON.stringify(popup.props.sections));
    const url = popup.props.sections[1].find(l => /URL/.test(l));
    d.press(root, url);
    await p.settle();
    check("it is that user", copied, ["<https://discord.com/users/8>"]);
    check("Discord's own item still works", (d.press(root, "Copy User ID"), d.log), [["Copy User ID", "8"]]);

    const own = d.mount(p, USER, { user: { id: "7" }, currentUser: { id: "7" }, displayProfile: null, channel: { id: "20", guild_id: "30" } });
    const label = own.all("Popup")[0].props.sections[1]?.find(l => /Server Profile/.test(l));
    ok("AccountPanelServerProfile's entry in your own profile", label, JSON.stringify(own.all("Popup")[0].props.sections));
    d.log.length = 0;
    d.press(own, label);
    check("opens the profile in that server, in the client", d.log, [["profile", "7", "20"]]);
}
{   // ---- a submenu from the popup; a menu with nothing in it ----
    const { d, p } = await start(["copyUserURLs"]);
    const plugin = p.C.plugins.find(x => x.name === "CopyUserURLs"), did = [], h = p.C.h;
    plugin.contextMenus["user-context"] = (c, { user }) => c.push(h("MenuItem", { id: "s", label: "Sub" }, h("MenuCheckboxItem", { id: "a", label: "A", checked: true, action: () => did.push(user.id) }), h("MenuItem", { id: "b", label: "B", action: () => did.push(`b${user.id}`) })));
    const props = { user: { id: "8" }, displayProfile: null, channel: null };
    const root = d.mount(p, USER, props);
    d.press(root, "Sub");
    await p.settle();
    const sub = d.sheets[0].root;
    check("opens as a sheet", [d.sheets.length, d.labels(sub)], [1, [["A", "B"]]]);
    d.press(sub, "B");
    await p.settle();
    check("acts and closes", [did, d.sheets.length], [["b8"], 0]);
    plugin.contextMenus["user-context"] = () => { };
    check("no entries: Discord's two sections", d.mount(p, USER, props).all("Popup")[0].props.sections, [["Copy User ID"], ["Block"]]);
}
{   // ---- a role: with and without Discord's developer mode ----
    const { d, p, copied } = await start(["betterRoleContext", "viewRaw"]);
    const root = d.mount(p, ROLES, { roles: [role, { id: "41", name: "Other" }], guildId: "30" });
    const press = i => root.all("Pressable")[i].props.onLongPress();
    press(0);
    await p.settle();
    let sheet = d.sheets[0];
    check("Discord's options and the entries in one sheet", [d.sheets.length, sheet.root.all("Title")[0].children, d.labels(sheet.root)[0]], [1, ["Mods"], ["Copy Role ID"]]);
    ok("BetterRoleContext's and ViewRaw's", d.labels(sheet.root)[1].length >= 2, JSON.stringify(d.labels(sheet.root)));
    d.press(sheet.root, "Copy Role ID");
    check("Discord's own option works", [d.log, d.sheets.length], [[["copy", "40"]], 0]);
    press(0);
    await p.settle();
    d.press(d.sheets[0].root, d.labels(d.sheets[0].root)[1].find(l => /Color/.test(l)));
    await p.settle();
    check("the colour of that role", copied, ["#ff0000"]);

    d.roleSheet = "Another";
    press(0);
    await p.settle();
    check("a long press that opens something else is left alone", [d.sheets.map(s => s.key), d.labels(d.sheets[0].root)], [["Another"], [["Copy Role ID"]]]);
    d.swipe();

    d.developer = false;
    const plain = d.mount(p, ROLES, { roles: [role], guildId: "30" });
    plain.all("Pressable")[0].props.onLongPress();
    await p.settle();
    check("without developer mode: only the entries", [d.sheets.length, d.labels(d.sheets[0].root).length], [1, 1]);
    check("the role itself is drawn as before", plain.text(), "Mods");
    // Discord's own use of the same function.
    d.swipe();
    p.discord.r("modules/action_sheet/native/showSimpleActionSheet.tsx").showSimpleActionSheet({ key: "Other", options: [{ label: "Fine", onPress() { } }] });
    await p.settle();
    check("other simple sheets are Discord's", d.labels(d.sheets[0].root), [["Fine"]]);
}
{   // ---- an emoji ----
    const { d, p, copied } = await start(["copyEmojiMarkdown", "expressionManager"]);
    const asked = spy(p);
    const root = await d.show(p, EMOJI, { emojiNode: { id: "60", alt: "blob", src: "https://cdn.discordapp.com/emojis/60.gif?size=48" } });
    ok("below the emoji", root.text().startsWith("custom") && d.labels(root).flat().some(l => /Markdown/.test(l)), JSON.stringify(d.labels(root)));
    d.press(root, d.labels(root).flat().find(l => /Markdown/.test(l)));
    await p.settle();
    check("it is that emoji", copied, ["<a:blob:60>"]);
    const standard = await d.show(p, EMOJI, { emojiNode: { surrogate: "x", content: ":x:" } });
    check("a standard emoji", [standard.text().startsWith("standard"), asked.at(-1).slice(0, 2)], [true, ["expression-picker", "0"]]);
}
{   // ---- one hook of several is missing; a component throws ----
    const { d, p } = await start(["viewRaw"], { discord: { without: [THREAD] } });
    check("channels work without the sheet of threads", [p.state("menu.channel"), p.state("menu.user")], ["yes", "yes"]);
    p.C.navMenu = () => { throw Error("broken"); };
    check("the runtime fails: Discord's sheet", d.labels(await d.show(p, CHANNEL, { channelId: "20", onClose() { } })), stock);
    const root = d.mount(p, USER, { user: { id: "8" }, displayProfile: null, channel: null });
    check("and Discord's popup", root.all("Popup")[0].props.sections, [["Copy User ID"], ["Block"]]);
}
done();
