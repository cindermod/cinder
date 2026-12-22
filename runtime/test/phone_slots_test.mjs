// Elements of plugins in the server list, the own profile and below User Settings: react-native/slot.serverList.js,
// slot.account.js and slot.settingsFooter.js, on the small Discord of phone_lists.mjs.
import { startPhone } from "./phone.mjs";
import { makeLists, PATHS } from "./phone_lists.mjs";
import { check, done, ok } from "./harness.mjs";

const USERS = Object.fromEntries(["1", "2", "3"].map(id => [id, { id, username: `u${id}` }]));
async function start(lists, options = {}) {
    const p = await startPhone({ discord: lists.files, ...options });
    p.event = (type, d) => { const f = JSON.stringify({ op: 0, t: type, d }); p.C.flux(type, f); };
    p.later = async ms => { p.tick(ms); await p.settle(); };
    p.event("READY", { user: USERS[1], users: Object.values(USERS), session_id: "s", private_channels: [], guilds: [{ id: "g1", name: "G", roles: [], channels: [] }], merged_members: [[]],
        relationships: [{ id: "2", type: 1 }, { id: "3", type: 1 }] });
    p.event("PRESENCE_UPDATE", { user: { id: "2" }, status: "online", client_status: { desktop: "online" }, activities: [] });
    await p.later(400); await p.later(400);
    return p;
}
const cells = root => Object.fromEntries(root.all("Cell").map(c => [c.key, c.props.size]));

{   // ---- the server list, with ServerListIndicators' own file ----
    const lists = makeLists({ users: USERS });
    const p = await start(lists, { plugins: ["serverListIndicators"] });
    check("it runs", [p.status("ServerListIndicators").started, p.state("slot.serverList")], [true, "yes"]);
    const root = lists.show(p, "servers");
    const { GuildsBar } = lists.drawn;
    check("the count is above the servers", root.text(), "1 ONLINE");
    check("it is in the list's header", root.all("Cell")[0].key, "header");
    lists.layout(root, 19.4);
    check("which gets the height it needs", cells(root), { header: 20, "0:0": 56, "7:0": 9, "8:0": 56, "9:0": 56, footer: 56 });
    check("everything is found where it is drawn", [lists.touch(47 + 10), lists.touch(47 + 20 + 5), lists.touch(47 + 20 + 56 + 9 + 5)], ["header", "0:0", "8:0"]);
    const drawn = lists.drawn.GuildsBar;
    p.event("PRESENCE_UPDATE", { user: { id: "3" }, status: "idle", client_status: { mobile: "idle" }, activities: [] });
    await p.later(400); await p.later(400);
    check("a friend comes online", root.text(), "2 ONLINE");
    check("the list isn't drawn again for that", lists.drawn.GuildsBar, drawn);
    p.setPlugin("ServerListIndicators", false);
    await p.later(400);
    check("switched off: Discord's list", cells(root), { "0:0": 56, "7:0": 9, "8:0": 56, "9:0": 56, footer: 56 });
    ok("few draws", lists.drawn.GuildsBar <= GuildsBar + 2, String(lists.drawn.GuildsBar));
}
{   // ---- both places, a tap, a picture of nothing ----
    const lists = makeLists({ users: USERS });
    const p = await start(lists);
    const root = lists.show(p, "servers");
    check("empty: Discord's list", cells(root), { "0:0": 56, "7:0": 9, "8:0": 56, "9:0": 56, footer: 56 });
    const { addServerListElement, ServerListRenderPosition } = p.shim("@api/ServerList");
    let taps = 0, holds = 0;
    addServerListElement(ServerListRenderPosition.In, () => p.C.h("div", { onClick: () => taps++, onContextMenu: () => holds++ }, "read all"));
    await p.later(400);
    check("in front of the servers", [root.text(), root.all("Cell").find(c => root.text([c])).key], ["read all", "7:0"]);
    lists.layout(root, 30);
    check("there is room for it below the line", [cells(root)["7:0"], lists.touch(47 + 56 + 9 + 30 + 1)], [39, "8:0"]);
    root.all("Pressable")[0].props.onPress(); root.all("Pressable")[0].props.onLongPress();
    await p.settle();
    check("a tap and a long press", [taps, holds], [1, 1]);
    ok("it is a button for VoiceOver", root.all("Pressable")[0].props.accessibilityRole === "button");
}
{   // ---- the own profile ----
    const lists = makeLists({ users: USERS });
    const p = await start(lists);
    const { addSlotRenderer } = p.shim("cinder/ui");
    const root = lists.show(p, "profile");
    const order = () => root.all("Layer")[0].children[0].children.map(c => c.type === "View" && c.props.onLayout && c.children[0]?.type === "Tabs" ? "Tabs" : c.type);
    check("empty: Discord's", order(), ["Avatar", "Status", "NameAndButtons", "Tabs"]);
    let word = "a song";
    addSlotRenderer("accountpanel-above", () => p.C.h("div", {}, word));
    await p.later(400);
    check("between the name and the tabs", [order(), root.text()], [["Avatar", "Status", "NameAndButtons", "View", "Tabs"], "a song"]);
    word = "another"; p.C.uiSchedule(); await p.later(1100);
    check("it changes", root.text(), "another");
    word = null;
    lists.state.otherProfile = true;
    check("a profile that is built differently stays as it is", lists.show(p, "profile").text(), "");
}
{   // ---- below User Settings, with Settings' own file ----
    const lists = makeLists({ users: USERS });
    const p = await start(lists, { plugins: ["settings"] });
    check("it runs", p.status("Settings").started, true);
    const root = lists.show(p, "settings");
    const below = root.all("Below");
    check("one place, after Log Out", [below.length, root.all("Setting").at(-1).props.name], [1, "LOGOUT"]);
    ok("Cinder's version", /^Cinder 0\.0\.0/.test(root.text(below)), root.text(below));
    const muted = root.all("Text").find(t => /^Cinder/.test(t.children[0]));
    check("in Discord's own colour for it, so in every theme", muted.props.color, "text-muted");
    const { createList } = p.discord.r(PATHS.settings);
    const page = { sections: [{ settings: ["LANGUAGE"] }] };
    check("other pages stay as they are", createList(page).sections, page.sections);
    check("something that isn't a page", createList({}).type, "list");
}
{   // ---- an element that can't be drawn, and a Discord that changed ----
    const lists = makeLists({ users: USERS, files: { "design/void/Pressables/native/Pressables.tsx": () => ({ PressableHighlight: "Pressable" }) } });
    const p = await start(lists);
    p.shim("@api/ServerList").addServerListElement(0, () => p.C.h("div", { onClick() { } }, "a button"));
    await p.later(400);
    const root = lists.show(p, "servers");
    check("only the element is missing", [root.text(), root.all("Server").length, p.reports.includes("draw")], ["", 2, true]);
    const l2 = makeLists({ users: USERS, files: { [PATHS.servers]: () => ({ default: () => ({ listProps: {}, listDataProps: { sections: [], itemSize: 56, footerSize: () => 0, renderFooter() { } } }) }) } });
    const q = await start(l2);
    q.shim("cinder/ui").addSlotRenderer("serverlist-above", () => q.C.h("div", {}, "text"));
    await q.later(400);
    check("another kind of list: Discord's own", l2.show(q, "servers").text(), "");
    check("and it is counted once", q.reports.filter(r => r === "server-list").length, 1);
    const l3 = makeLists({ files: { [PATHS.servers]: () => ({}), [PATHS.profile]: () => ({}), [PATHS.settings]: () => ({ createList: 1, createPressable: 1 }) } });
    const r = await start(l3);
    check("places that are gone", ["slot.serverList", "slot.account", "slot.settingsFooter"].map(r.state), ["missing", "missing", "missing"]);
}
done();
