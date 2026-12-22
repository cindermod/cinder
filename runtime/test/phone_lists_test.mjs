// Rows of members, private chats and channels in Discord's React Native client: react-native/text.memberRow.js,
// text.dmRow.js and text.channelRow.js with the plugins' normal files, on the small Discord of phone_lists.mjs.
import { startPhone } from "./phone.mjs";
import { makeLists, PATHS } from "./phone_lists.mjs";
import { check, done, ok } from "./harness.mjs";

// Other parts of the client, which PlatformIndicators and TypingIndicator also need.
const PICTURES = { "image.inline": {}, "text.messageHeader": { wanted() { }, answers() { } } };
const people = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), { id: String(i + 1), username: `u${i + 1}` }]));
const group = (title, ids, more = () => ({})) => ({ title, members: ids.map(id => ({ id, ...more(id) })) });
const texts = (root, type = "Pressable") => root.all(type).map(r => root.text([r]));
async function start(lists, options = {}) {
    const p = await startPhone({ discord: lists.files, ...options });
    // What Discord's gateway says: g1 belongs to 3.
    p.event = (type, d) => { const f = JSON.stringify({ op: 0, t: type, d }); const r = p.C.intercept(type, f); p.C.flux(type, r && r !== "DROP" ? r : f); };
    p.event("READY", { user: { id: "1", username: "u1" }, users: Object.values(lists.state.users), relationships: [], session_id: "s",
        guilds: [{ id: "g1", owner_id: "3", name: "G", roles: [{ id: "g1", permissions: "3072" }], channels: lists.state.channels.map(c => ({ id: c.id, name: c.name, type: c.type === "voice" ? 2 : 0 })) }],
        merged_members: [[]], private_channels: lists.state.dms.map(d => ({ id: d.id, type: d.users.length > 1 ? 3 : 1, recipient_ids: d.users })) });
    p.change = async () => { globalThis.__native.requestRedraw(); p.tick(60); await p.settle(); };
    const { from } = p.host;
    p.asked = 0;
    p.host.from = (session, id, name, args) => { if (name === "rows") p.asked += JSON.parse(args).length; return from(session, id, name, args); };
    await p.settle();
    p.tick(60);
    await p.settle();
    return p;
}
const total = d => Object.entries(d).filter(([k]) => k !== "svg read").reduce((n, [, v]) => n + v, 0);

{   // ---- nothing wants the rows: they are Discord's own ----
    const lists = makeLists({ users: people(30), groups: [group("Online", ["1", "2", "3"], id => ({ owner: id === "1" }))], dms: [{ id: "d2", users: ["2"], name: "u2" }], channels: [{ id: "c1", type: "text", name: "general" }] });
    const p = await start(lists);
    for (const id of ["text.memberRow", "text.dmRow", "text.channelRow"]) check(`${id} is there`, p.state(id), "yes");
    const root = lists.show(p, "members");
    check("the rows", texts(root), ["u1", "u2", "u3"]);
    ok("nothing of Cinder's is in them", !JSON.stringify(root.tree()).includes("maxWidth"));
    await p.settle();
    check("nothing was asked", p.asked, 0);
    const MEMO = Symbol.for("react.memo");
    check("Discord's memo() is still there", [PATHS.row, PATHS.dm, PATHS.text, PATHS.item].filter(path => p.discord.r(path).default.$$typeof !== MEMO), []);
    const before = total(lists.drawn);
    await p.change();
    root.render();
    check("nothing is drawn again", total(lists.drawn) - before, 0);

    // A plugin that comes later: the lists on screen start anew, once.
    const chats = lists.show(p, "dms"), channels = lists.show(p, "channels");
    const { addMemberListDecorator, removeMemberListDecorator } = p.shim("@api/MemberListDecorators");
    addMemberListDecorator("test", ({ user, type }) => `${type}${user.id}`);
    await p.change(); root.render(); chats.render(); await p.settle();
    check("then they have it", [texts(root), texts(chats), texts(channels)], [["u1|guild1", "u2|guild2", "u3|guild3"], ["u2|dm2|2h"], ["general"]]);
    check("the list keeps its ref", lists.listRef.current, "the list");
    removeMemberListDecorator("test");
    p.asked = 0;
    await p.change();
    check("and lose it", [texts(root), texts(chats)], [["u1", "u2", "u3"], ["u2|2h"]]);
    await p.settle();
    check("nothing is asked any more", p.asked, 0);

    // Off while questions are on their way, and on again with the same text.
    const add = () => addMemberListDecorator("test", ({ user }) => `#${user.id}`);
    add(); await p.change();
    const late = lists.show(p, "members");
    await Promise.resolve(); await Promise.resolve();
    removeMemberListDecorator("test"); p.tick(60); await p.settle();
    add(); await p.change(); late.render(); await p.settle();
    check("on again: the text is back", texts(late), ["u1|#1", "u2|#2", "u3|#3"]);
}
{   // ---- the member list ----
    const lists = makeLists({ users: people(3000), visible: 12, groups: [group("Online", Array.from({ length: 3000 }, (_, i) => String(i + 1)))] });
    const p = await start(lists);
    let calls = 0, word = "", who = "5";
    p.shim("@api/MemberListDecorators").addMemberListDecorator("test", ({ user, isOwner, guildId }) => { calls++; return user.id === who && word ? word : `#${user.id}`; });
    await p.change();
    const { drawn } = lists;
    const root = lists.show(p, "members");
    check("drawn at once, without the answers", texts(root).slice(0, 3), ["u1", "u2", "u3"]);
    const rows = drawn.UserRow;
    await p.settle();
    check("then with them", texts(root).slice(0, 3), ["u1|#1", "u2|#2", "u3|#3"]);
    check("Discord's rows weren't drawn for that", drawn.UserRow, rows);
    check("one question each", calls, rows);

    word = "five";
    await p.change();
    check("a new answer reaches its row", texts(root)[4], "u5|five");
    check("without drawing Discord's rows", drawn.UserRow, rows);

    // Scrolling reuses the rows for other people.
    calls = 0;
    lists.scroll("members", 6);
    const now = texts(root);
    ok("a reused row never shows the text of the one before", now.every(t => { const [name, mine] = t.split("|"); return !mine || mine === "five" || mine === `#${name.slice(1)}`; }), now.join());
    await p.settle();
    check("only the new people were asked for", calls, 6);
    [who, word] = ["15", "fifteen"];
    await p.change();
    check("a reused row is told about its new person", texts(root).find(t => t.startsWith("u15")), "u15|fifteen");
    [who, word, calls] = ["5", "five", 6];
    lists.scroll("members", 0); root.render(); await p.settle();
    check("back at the top: known already", [texts(root)[0], calls], ["u1|#1", 6]);
    for (let at = 0; at < 3000; at += 10) { lists.scroll("members", at); root.render(); if (at % 100 === 0) await p.settle(); }
    await p.settle();
    ok("3000 people: each asked about once", calls <= 3020, String(calls));
    lists.scroll("members", 2990); root.render();
    calls = 0;
    await p.change();
    ok("only the newest are asked again", calls <= 1000, String(calls));

    // A row that stays on screen while the same list is scrolled elsewhere
    lists.scroll("members", 0); root.render(); await p.settle();
    const second = lists.show(p, "members");
    for (let at = 20; at < 1400; at += 12) { lists.scroll("members", at); second.render(); if (at % 5 === 0) await p.settle(); }
    word = "still here";
    await p.change();
    check("is still told", texts(root)[4], "u5|still here");
    second.unmount();
    lists.show(p, "members"); lists.scroll("members", 0);

    // Touch and VoiceOver
    const third = lists.show(p, "members");
    lists.scroll("members", 1); third.render(); await p.settle();
    const row = third.all("Pressable")[0];
    row.props.onPress();
    check("a tap still works", lists.pressed, "1");
    check("what VoiceOver reads", row.children.at(-1).children.map(c => c.props.accessibilityLabel).filter(Boolean), ["u1, Online", "#1"]);
}
{   // ---- the owner's crown, with ForceOwnerCrown's own file ----
    const lists = makeLists({ users: people(4), groups: [group("Online", ["1", "2", "3", "4"])] });
    const p = await start(lists, { plugins: ["forceOwnerCrown"] });
    const root = lists.show(p, "members");
    await p.settle();
    const crowns = () => root.all("Pressable").map(r => (JSON.stringify(r).match(/"name":"Crown"/g) ?? []).length);
    check("on the owner's row, where Discord hides it", crowns(), [0, 0, 1, 0]);
    check("right behind the name", root.all("Pressable")[2].children.at(-1).children.map(c => c.type), ["Text", "Icon", "GuildTag", "LeaderboardBadge"]);
    lists.state.groups = [group("Online", ["3"], () => ({ owner: true }))];
    const other = lists.show(p, "members");
    await p.settle();
    check("not a second one where Discord shows it", (JSON.stringify(other.tree()).match(/"name":"Crown"/g) ?? []).length, 1);
    p.setPlugin("ForceOwnerCrown", false);
    p.tick(60); await p.settle();
    check("gone when it is switched off", crowns(), [0, 0, 0, 0]);
}
{   // ---- icons in rows, with PlatformIndicators' own file ----
    const lists = makeLists({ users: people(5), groups: [group("Online", ["2", "3", "4"])], dms: [{ id: "d2", users: ["2"], name: "u2" }, { id: "d9", users: ["2", "4"], name: "a group" }] });
    const p = await start(lists, { plugins: ["platformIndicators"], system: PICTURES });
    check("it runs", p.status("PlatformIndicators"), { state: "yes", missing: [], without: [], started: true });
    const here = (id, status) => p.event("PRESENCE_UPDATE", { user: { id }, guild_id: "g1", status: Object.values(status)[0], client_status: status, activities: [] });
    here("2", { mobile: "online" });
    here("3", { desktop: "dnd", web: "idle" });
    const root = lists.show(p, "members"), chats = lists.show(p, "dms");
    await p.change();
    const icons = r => r.all("Pressable").map(x => { const n = []; const walk = c => { if (c.type === "Svg") n.push(/fill="(#\w+)"/.exec(c.props.xml)[1]); (c.children ?? []).forEach(walk); }; walk(x); return n; });
    check("each user's own, in the colour of the status", icons(root).map(x => x.length), [1, 2, 0]);
    ok("a colour the plugin chose", /^#[0-9a-f]{6}$/.test(icons(root)[0][0]) && icons(root)[0][0] !== icons(root)[1][0], icons(root).join());
    check("in the private chat too, and not in the group", icons(chats).map(x => x.length), [1, 0]);
    check("they fit into a row", root.all("Svg").every(s => s.props.width <= 16 && s.props.height <= 16), true);
    check("VoiceOver reads the row as one text", chats.all("Pressable").map(r => r.props.accessibilityLabel), ["u2, unread, Mobile", "a group, unread"]);
    const reads = lists.drawn["svg read"], rows = lists.drawn.UserRow;
    here("4", { mobile: "online" });
    p.tick(400); await p.settle(); p.tick(60); await p.settle();
    check("somebody comes online: their row", icons(root).map(x => x.length), [1, 2, 1]);
    check("and nothing else is drawn or read again", [lists.drawn.UserRow, lists.drawn["svg read"]], [rows, reads]);
    here("2", {});
    p.tick(400); await p.settle(); p.tick(60); await p.settle();
    check("and goes offline", icons(root).map(x => x.length), [0, 2, 1]);
}
{   // ---- channels, with TypingIndicator's and ShowHiddenChannels' own files ----
    const lists = makeLists({ users: people(5), channels: [{ id: "c1", type: "text", name: "general" }, { id: "c2", type: "text", name: "news", subtitle: "a subtitle" }, { id: "c3", type: "voice", name: "Lounge", subtitle: "status" }, { id: "c4", type: "thread", name: "a thread" }] });
    const p = await start(lists, { plugins: ["typingIndicator"], system: PICTURES });
    check("it runs", p.status("TypingIndicator").started, true);
    const root = lists.show(p, "channels");
    const rows = () => root.all("Pressable").map(r => [root.text([r]), JSON.stringify(r).includes('"type":"Svg"')]);
    await p.settle();
    check("nobody types", rows(), [["general", false], ["news|a subtitle", false], ["Lounge|status", false], ["a thread", false]]);
    const { TextChannel, ChannelItem } = lists.drawn;
    for (const id of ["c2", "c3"]) p.event("TYPING_START", { channel_id: id, guild_id: "g1", user_id: "2", timestamp: 1 });
    p.tick(60); await p.settle();
    check("the dots are on the right channels", rows(), [["general", false], ["news|a subtitle", true], ["Lounge|status", true], ["a thread", false]]);
    check("Discord's rows weren't drawn again", [lists.drawn.TextChannel, lists.drawn.ChannelItem], [TextChannel, ChannelItem]);
    const name = root.all("Text").find(t => t.children[0] === "news");
    check("the name keeps its look and doesn't push the dots away", [name.props.variant, name.props.lineClamp, name.props.style.at(-1).flexShrink], ["body-md/medium", 1, 1]);
    ok("rows can be tapped and held", root.all("Pressable").every(r => r.props.onPress && r.props.onLongPress && r.props.accessibilityRole === "button"));
}
{   // ---- a new name ----
    const lists = makeLists({ channels: [{ id: "c1", type: "text", name: "general" }, { id: "c3", type: "voice", name: "Lounge" }] });
    const p = await start(lists);
    p.C.plugins.push({ name: "T", started: true, channelListName: (c, name) => c.id === "c1" ? `${name} (3)` : "Room" });
    await p.change();
    const root = lists.show(p, "channels");
    await p.settle();
    check("both kinds of row", texts(root), ["general (3)", "Room"]);
    check("VoiceOver reads the new name", root.all("Pressable").map(r => r.props.accessibilityLabel), ["general, text channel, (3)", "Room, voice channel"]);
}
{   // ---- a plugin that breaks, a Discord that fails, Discord's own settings ----
    const lists = makeLists({ users: people(4), roleStyle: "dot", groups: [group("Online", ["1", "2"], () => ({ color: "#ff0000" }))], channels: [{ id: "c1", type: "text", name: "general" }] });
    const p = await start(lists);
    p.shim("@api/MemberListDecorators").addMemberListDecorator("bad", () => { throw Error("broken"); });
    p.C.plugins.push({ name: "T", started: true, channelListName() { throw Error("broken"); } });
    await p.change();
    const root = lists.show(p, "members"), channels = lists.show(p, "channels");
    await p.settle();
    check("the rows are Discord's", [texts(root), texts(channels)], [["u1", "u2"], ["general"]]);
    p.shim("@api/MemberListDecorators").addMemberListDecorator("good", () => "ok");
    await p.change();
    check("roles as dots: another box around the name", texts(root), ["u1|ok", "u2|ok"]);

    const l2 = makeLists({ users: people(3), channels: [{ id: "c1", type: "text", name: "general" }] });
    const q = await start(l2, { system: PICTURES });
    q.C.plugins.push({ name: "T", started: true, channelListName: (c, name) => [name, q.C.h("svg", {}, q.C.h("path", { d: "M0" }))] });
    await q.change();
    l2.files["npm:svg"];
    const c2 = l2.show(q, "channels");
    q.discord.r("npm:svg").parse = () => { throw Error("not an svg"); };
    await q.settle();
    check("a picture that can't be drawn leaves Discord's name", texts(c2), ["general"]);
}
{   // ---- rows that are built differently ----
    const lists = makeLists({ users: people(2), groups: [group("Online", ["1", "2"])], dms: [{ id: "d2", users: ["2"], name: "u2" }], channels: [{ id: "c1", type: "text", name: "general" }, { id: "c3", type: "voice", name: "Lounge" }],
        files: { [PATHS.row]: () => ({ default: () => null }), [PATHS.dm]: () => ({ default: () => "a chat" }), [PATHS.dmRow]: () => ({ default: () => "a row" }), [PATHS.text]: () => ({ default: () => "a channel" }), [PATHS.item]: () => ({ default: () => null }) } });
    const p = await start(lists);
    p.C.plugins.push({ name: "T", started: true, renderMemberListDecorator: () => "x", channelListName: () => "y" });
    await p.change();
    check("Discord's own, whatever it is", ["members", "dms", "channels"].map(name => lists.show(p, name).text()), ["Online — 2", "a row", "a channel"]);
    check("said once for each kind of row", p.reports.filter(r => r === "list-row").length, 2);
}
{   // ---- a Discord where a place has changed ----
    const other = f => ({ [PATHS.row]: () => ({ default: f }), [PATHS.dm]: () => ({ Content: f }) });
    const lists = makeLists({ users: people(2), files: other({ $$typeof: Symbol.for("react.forward_ref"), render() { } }), without: [PATHS.item] });
    const p = await start(lists);
    check("no row that can be hooked: it says so", [p.state("text.memberRow"), p.state("text.dmRow")], ["missing", "missing"]);
    const l2 = makeLists({ without: [PATHS.row, PATHS.dm, PATHS.text, PATHS.item] });
    const q = await start(l2);
    q.discord.fire(60000);
    check("a list that wasn't opened yet isn't missing", q.state("text.memberRow"), "starting");
}
done();
