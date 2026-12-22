// The typing line and the colours of names in Discord's React Native client: react-native/text.typing.js and
// color.user.js, with TypingTweaks' and RoleColorEverywhere's normal files on the small Discord of phone_lists.mjs.
import { startPhone } from "./phone.mjs";
import { makeLists, PATHS } from "./phone_lists.mjs";
import { contrast } from "../host/react-native/lib/colour.js";
import { check, done, ok } from "./harness.mjs";

const PICTURES = { "image.inline": {} };   // another part of the client says when it can draw them
const users = { 1: "me", 2: "ann", 3: "bob", 4: "cat", 5: "dan", 6: "eve", 7: "ann" };
const USERS = Object.fromEntries(Object.entries(users).map(([id, username]) => [id, { id, username, avatar: `a${id}` }]));
const RED = "#e74c3c", GREEN = "#2ecc71";
async function start(lists, options = {}) {
    const p = await startPhone({ discord: lists.files, ...options });
    p.event = (type, d) => { const f = JSON.stringify({ op: 0, t: type, d }); const r = p.C.intercept(type, f); p.C.flux(type, r && r !== "DROP" ? r : f); };
    const role = (id, name, color, position) => ({ id, name, color: parseInt(color.slice(1), 16), position, hoist: true, permissions: "0" });
    p.event("READY", { user: USERS[1], users: Object.values(USERS), relationships: [], session_id: "s", private_channels: [],
        guilds: [{ id: "g1", owner_id: "3", name: "G", roles: [{ id: "g1", permissions: "3072" }, role("r1", "Admins", RED, 2), role("r2", "Mods", GREEN, 1)], channels: [{ id: "c1", type: 0, name: "general" }, { id: "c3", type: 2, name: "Lounge" }] }],
        merged_members: [[{ user_id: "1", roles: [] }, { user_id: "2", roles: ["r1"] }, { user_id: "3", roles: ["r2"] }, { user_id: "4", roles: [] }, { user_id: "7", roles: ["r2"] }]] });
    p.C.setSelected("c1", "g1");
    lists.discord.selected = "c1";
    p.change = async () => { globalThis.__native.requestRedraw(); p.tick(60); await p.settle(); };
    // Somebody types: Discord and the plugins hear the same event.
    p.types = async (...ids) => {
        for (const id of ids) p.event("TYPING_START", { channel_id: "c1", guild_id: "g1", user_id: id, timestamp: 1 });
        lists.type(...ids);
        p.root.render();
        await p.settle();
    };
    await p.settle(); p.tick(60); await p.settle();
    return p;
}
const coloured = root => root.all("RNText").map(t => [root.text([t]), t.props.style?.color]);

{   // ---- who is typing, with TypingTweaks ----
    const lists = makeLists({ users: USERS });
    const p = await start(lists, { plugins: ["typingTweaks"], system: PICTURES });
    check("it runs", [p.status("TypingTweaks").started, p.state("text.typing"), p.state("color.user")], [true, "yes", "yes"]);
    const root = p.root = lists.show(p, "typing");
    check("nobody", root.text(), "");
    await p.types("2");
    check("Discord's sentence stays", root.text(), "ann| is typing...");
    check("the name in the role's colour", coloured(root), [["ann", RED]]);
    check("still bold", root.all("Bold").length, 1);
    const picture = root.all("Image")[0];
    ok("the avatar, as high as the line", /\/avatars\/2\/a2/.test(picture?.props.source.uri) && picture.props.style.width === 16 && picture.props.style.borderRadius === 8, JSON.stringify(picture));
    await p.types("2", "3", "4");
    check("three people, in Discord's order", root.text(), "ann|, |bob| and |cat| are typing...");
    check("somebody without a coloured role keeps the text's", coloured(root), [["ann", RED], ["bob", GREEN]]);
    await p.types("2", "3", "4", "5");
    check("more people: names and a number", root.text(), "ann, bob, and 2 others are typing...");
    await p.types("2", "3", "4", "5", "6");
    check("a fifth person, whom Discord's text doesn't count", root.text(), "ann, bob, cat, and 3 others are typing...");
    check("Discord still draws a text", root.all("Text").at(-1).props.variant, "body-xs/medium");

    lists.discord.selected = "c9";
    lists.type("2");
    await p.settle();
    const other = lists.show(p, "typing", { channelId: "c2" });
    check("another chat than the open one is left alone", [other.text(), coloured(other)], ["ann| is typing...", []]);
    lists.discord.selected = "c1";
    lists.state.language = "plain";
    await p.types("3");
    check("a language that doesn't write names in bold", [root.text(), coloured(root)], ["bob| is typing...", [["bob", GREEN]]]);
    p.setPlugin("TypingTweaks", false);
    p.tick(60); await p.settle();
    lists.type("2"); await p.settle();
    check("switched off: Discord's", [root.all("RNText").length, root.all("Image").length], [0, 0]);
}
{   // ---- two people with the same name ----
    const lists = makeLists({ users: USERS });
    const p = await start(lists, { plugins: ["typingTweaks"], settings: { TypingTweaks: { showAvatars: false } } });
    const root = p.root = lists.show(p, "typing");
    await p.types("7", "2");
    check("each has their own colour", coloured(root), [["ann", GREEN], ["ann", RED]]);
}
{   // ---- RoleColorEverywhere: voice, titles in the member list, mentions ----
    const lists = makeLists({ users: USERS, channels: [{ id: "c3", type: "voice", name: "Lounge", users: ["2", "3", "4"] }],
        groups: [{ title: "Admins", members: [{ id: "2" }] }, { title: "Online", members: [{ id: "4" }, { id: "1" }] }] });
    const p = await start(lists, { plugins: ["roleColorEverywhere"] });
    const channels = lists.show(p, "channels"), members = lists.show(p, "members");
    const { VoiceUserNameItem } = lists.drawn;
    await p.settle();
    const names = r => r.all("Text").filter(t => t.props.variant === "body-sm/medium").map(t => [r.text([t]), (t.props.style ?? []).at?.(-1)?.color]);
    check("people in voice", names(channels), [["ann", RED], ["bob", GREEN], ["cat", undefined]]);
    check("Discord's rows weren't drawn again", lists.drawn.VoiceUserNameItem, VoiceUserNameItem);
    check("titles of roles, and only those", coloured(members), [["Admins — 1", RED]]);
    check("a title is still a header", members.all("Text").filter(t => t.props.accessibilityRole === "header").length, 2);
    const sections = lists.drawn.Section;
    lists.scroll("members", 0); lists.state.groups = [...lists.state.groups];
    check("titles aren't drawn more often", lists.drawn.Section, sections);

    const text = content => ({ type: "text", content });
    const mention = (userId, name) => ({ type: "mention", userId, guildId: "g1", channelId: "c1", content: [text(`@${name}`)] });
    const role = { type: "mention", roleId: "r1", guildId: "g1", color: 1, colorString: "#000001", roleColor: 1, content: [text("@Admins")] };
    const message = { id: "m1", tree: [text("hi "), mention("2", "ann"), { type: "strong", content: [mention("3", "bob"), text("!")] }, { type: "list", items: [[mention("7", "ann")]] }, mention("4", "cat"), role, { type: "mention", content: [text("@everyone")], guildId: "g1" }] };
    const parse = () => p.discord.r(PATHS.markup).parseMessageMarkup(message).content;
    const was = JSON.stringify(message.tree);
    check("the first time Discord's own", JSON.stringify(parse()), was);
    await p.settle();
    const now = parse();
    check("then in colour", [now[1].colorString, now[1].color, now[1].roleColor, now[2].content[0].colorString, now[3].items[0][0].colorString], [RED, 0xe74c3c, 0xe74c3c, GREEN, GREEN]);
    check("the others stay", [now[4].color, now[5].colorString, now[6].color], [undefined, "#000001", undefined]);
    check("Discord's own copy isn't touched", JSON.stringify(message.tree), was);
    ok("the same tree until something changes", parse() === now);
    lists.state.theme = "light";
    ok("another theme, another shade", parse()[2].content[0].colorString !== GREEN);

    // Readable in both themes
    for (const theme of ["dark", "light"]) {
        lists.state.theme = theme;
        const behind = theme === "light" ? "#ffffff" : "#1c1d22";
        for (const c of ["#010101", "#111111", "#ffff00", "#f1c40f", "#0000ff", "#ffffff", "#e74c3c"]) {
            p.C.plugins.find(x => x.name === "RoleColorEverywhere").userColor = () => c;
            await p.change();
            const shown = parse()[1].colorString;
            ok(`${c} can be read in a ${theme} theme: ${shown}`, contrast(shown, behind) >= 2.9, String(contrast(shown, behind)));
        }
    }
}
{   // ---- users who don't want role colours in names ----
    const lists = makeLists({ users: USERS, roleStyle: "dot", channels: [{ id: "c3", type: "voice", name: "Lounge", users: ["2"] }] });
    const p = await start(lists, { plugins: ["roleColorEverywhere"] });
    const root = lists.show(p, "channels");
    await p.settle();
    check("no colour", root.all("Text").some(t => JSON.stringify(t.props.style ?? "").includes("color")), false);
}
{   // ---- a plugin that breaks; a Discord that changed ----
    const lists = makeLists({ users: USERS, channels: [{ id: "c3", type: "voice", name: "Lounge", users: ["2"] }], files: { [PATHS.typing]: () => ({ default: { not: "a function" } }) } });
    const p = await start(lists);
    p.C.plugins.push({ name: "T", started: true, userColor() { throw Error("broken"); } });
    await p.change();
    const root = lists.show(p, "channels");
    await p.settle();
    check("Discord's names", root.text(), "Lounge|ann");
    check("a place that changed doesn't take the others with it", [p.state("text.typing"), p.state("color.user"), p.reports.includes("colour-place")], ["missing", "yes", true]);
}
done();
