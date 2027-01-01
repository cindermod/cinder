// What Vencord's plugins expect in places where Cinder had something else or nothing: muted categories, VencordNative, the
// unpacked settings, the channel of a person's menu, and two things they look for in Discord's code.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const opened = [], asked = [], went = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, pluginSettings: () => undefined,
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
    openUrl: url => { opened.push(url); return /^(https?|spotify):/.test(url); },
    iconMarker: () => "\u2009",   // (an icon can be drawn in text here, but not in a menu's row)
    navigate: path => { went.push(path); return true; },
    rest: (id, method, url, body) => { asked.push({ id, method, url, body }); return true; },
    nativeHelpers: plugin => plugin === "MessageLogger" ? '["historyIds"]' : "[]", nativeCall: () => '["7"]',
});
const [{ findByPropsLazy }, common, { showCurrentGameOf }, { default: friendInvites }] = await bundle(
    ["@webpack", "@webpack/common", "cinder/activities", "plugins/friendInvites/index.tsx", "plugins/messageLogger/index.tsx"], { imports: BOOT_IMPORTS });
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const alice = { id: "100000000000000001", username: "alice" };
flux("READY", {
    user: { id: "1", username: "me" }, session_id: "s", users: [alice],
    private_channels: [{ id: "50", type: 1, recipient_ids: [alice.id] }],
    user_guild_settings: { entries: [
        { guild_id: "10", channel_overrides: [{ channel_id: "20", muted: true }, { channel_id: "22", muted: false }, { channel_id: "23", muted: true }] },
        { guild_id: "11", muted: true, channel_overrides: [] },
    ] },
    guilds: [
        { id: "10", owner_id: "1", roles: [], channels: [{ id: "20", type: 4 }, { id: "21", type: 0, parent_id: "20" }, { id: "22", type: 0, parent_id: "20" }, { id: "23", type: 0 }, { id: "24", type: 0 }], members: [] },
        { id: "11", owner_id: "1", roles: [], channels: [{ id: "30", type: 0 }], members: [] },
    ],
});

// ---- what is muted
const { UserGuildSettingsStore: muted } = common;
check("a muted category", ["21", "22", "23", "24", "404"].map(c => muted.isCategoryMuted("10", c)), [true, true, false, false, false]);
check("the server, the category or the channel", [["10", "21"], ["10", "22"], ["10", "23"], ["10", "24"], ["11", "30"], [null, "50"]].map(a => muted.isGuildOrCategoryOrChannelMuted(...a)), [true, true, true, false, true, false]);

// ---- since when somebody is a friend
const { RelationshipStore: people } = common, since = "2025-01-02T03:04:05.000Z";
flux("RELATIONSHIP_ADD", { id: alice.id, type: 1, since, user: alice });
check("since when", [people.getSince(alice.id), people.getSince("404")], [since, undefined]);
flux("RELATIONSHIP_REMOVE", { id: alice.id, type: 1 });
check("nobody's friend any more", people.getSince(alice.id), undefined);

// ---- VencordNative
const N = globalThis.VencordNative;
const outcome = p => p.then(v => v, e => "failed: " + e.message);
check("openExternal opens what Cinder's own links open", [await outcome(N.native.openExternal("https://example.com/")), await outcome(N.native.openExternal("file:///etc/passwd")), opened],
    [undefined, "failed: This link can't be opened", ["https://example.com/", "file:///etc/passwd"]]);
check("a link to Discord stays in Discord", [await outcome(N.native.openExternal("https://discord.com/channels/10/21")), went.splice(0), opened.length], [undefined, ["/channels/10/21"], 2]);
check("what only Vencord has says so", [await outcome(N.themes.getThemesList()), await outcome(N.quickCss.openEditor()), await outcome(N.settings.getSettingsDir()), await outcome(N.updater.getUpdates())],
    ["themes.getThemesList", "quickCss.openEditor", "settings.getSettingsDir", "updater.getUpdates"].map(n => `failed: VencordNative.${n} isn't available in Cinder`));
check("no list of addresses, no Electron", [await N.csp.isDomainAllowed("https://example.com", ["connect-src"]), N.native.getVersions(), N.themes.other], [true, {}, undefined]);
ok("a plugin can't change it for others", [N, N.native, N.csp, N.themes].every(Object.isFrozen));

// ---- the settings in USER_SETTINGS_PROTO_UPDATE
const bytes = (field, ...inside) => [field << 3 | 2, inside.flat().length, ...inside.flat()];
const packed = (...status) => Buffer.from([...bytes(1, 8, 1), ...bytes(11, ...status)]).toString("base64");
const invisible = packed(bytes(1, bytes(1, ...Buffer.from("invisible"))), bytes(3, 8, 1)), hides = packed(bytes(1, bytes(1, ...Buffer.from("dnd"))), bytes(3));
const seen = { user: [], builtIn: [], after: [], subscribed: [], gateway: [] };
C.definePlugin({ name: "OfCinder", authors: [], start() { common.FluxDispatcher.subscribe("USER_SETTINGS_PROTO_UPDATE", e => { seen.after.push(e.settings.proto); }); }, flux: { USER_SETTINGS_PROTO_UPDATE(e) { seen.builtIn.push(e.settings.proto); } }, gateway: { USER_SETTINGS_PROTO_UPDATE(d) { seen.gateway.push(d.settings.proto); } } });
C.beginUser();
C.definePlugin({
    name: "OfTheUser", authors: [],
    start() { common.FluxDispatcher.subscribe("USER_SETTINGS_PROTO_UPDATE", e => { seen.subscribed.push(e.settings.proto); }); },
    flux: { USER_SETTINGS_PROTO_UPDATE(e) { seen.user.push(e); } },
});
C.endUser();
C.sync();
const update = (proto, type = 1) => flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type, proto }, partial: true });
update(invisible); update(hides);
check("a user's plugin gets them unpacked", seen.user.splice(0).map(e => [e.type, e.partial, e.settings]), [
    ["USER_SETTINGS_PROTO_UPDATE", true, { type: 1, proto: { status: { status: { value: "invisible" }, showCurrentGame: { value: true } } } }],
    ["USER_SETTINGS_PROTO_UPDATE", true, { type: 1, proto: { status: { status: { value: "dnd" }, showCurrentGame: { value: false } } } }],
]);
check("... its subscriber too", seen.subscribed.splice(0).map(p => p.status.status.value), ["invisible", "dnd"]);
check("Cinder's own plugins still get the packed text", [seen.builtIn.splice(0), seen.after.splice(0)], [[invisible, hides], [invisible, hides]]);   // (after: once the user's plugin had its own)
update(Buffer.from(bytes(1, 8, 1)).toString("base64")); update("%%"); update(Buffer.from([0x5a, 0x7f, 1]).toString("base64"));
check("settings without a status, and broken ones", seen.user.splice(0).map(e => e.settings.proto), [{}, {}, {}]);
// Lengths that go beyond the end, of the message and of what is inside of it: read at once, and only what is there.
const started = performance.now(), dnd = bytes(1, bytes(1, ...Buffer.from("dnd")));
for (const [name, list, want] of [
    ["a length of 1 GB", [0x5a, 0x80, 0x80, 0x80, 0x80, 4], {}],
    ["one of 20 digits", [0x5a, ...Array(9).fill(0xff), 0x7f], {}],
    ["one that never ends", [0x5a, ...Array(200).fill(0xff)], {}],
    ["one inside of the status", bytes(11, dnd, [0x1a, 0x80, 0x80, 0x80, 0x80, 4]), { status: { status: { value: "dnd" } } }],
    ["one that takes from what comes after the status", [...bytes(11, [0x0a, 7]), ...bytes(1, ...Buffer.from("dnd"))], { status: {} }],
]) {
    update(Buffer.from(list).toString("base64"));
    check(`broken settings: ${name}`, seen.user.splice(0).map(e => e.settings.proto), [want]);
    if (performance.now() - started > 1000) break;   // (the next one would take for ever)
}
ok("... and it takes no time", performance.now() - started < 1000, performance.now() - started);
update(invisible, 2);
check("the other kind of settings stays as it is", seen.user.splice(0).map(e => e.settings.proto), [invisible]);
check("both forms say the same", [invisible, hides, packed()].map(p => [showCurrentGameOf(p), showCurrentGameOf(C.fluxForUser.USER_SETTINGS_PROTO_UPDATE({ settings: { type: 1, proto: p } }).settings.proto)]), [[true, true], [false, false], [undefined, undefined]]);

// ---- the channel in a person's menu
const menus = [];
C.beginUser();
C.definePlugin({ name: "MenuOfTheUser", authors: [], contextMenus: { "user-context"(children, props) { menus.push([props.channel?.id, props.guildId, children.flatMap(c => c.props.children).map(c => c.props.id)]); } } });
C.endUser();
C.sync();
const items = (guild = "") => JSON.parse(C.navMenu("user-context", alice.id, guild));
C.setSelected("21", "10");
items("10"); items("11"); items();
const PEOPLE = ["user-profile", "mention"], PRIVATE = [...PEOPLE, "call", "close-dm"];
check("in a server the channel on screen, elsewhere the private chat", menus.splice(0), [["21", "10", PEOPLE], [undefined, "11", PEOPLE], ["50", undefined, PRIVATE]]);
check("MessageLogger clears a private chat there, not a server's channel", [items(), items("10")].map(list => list.map(i => i.label)), [["Clear Message Log"], []]);

// ---- a menu item's label that is an element
C.beginUser();
C.definePlugin({ name: "LabelsOfTheUser", authors: [], contextMenus: { "guild-context"(children) {
    const { MenuItem } = common.Menu, el = common.React.createElement, Word = () => el("b", null, "loud");
    children.push(
        el(MenuItem, { id: "a", label: el("span", { style: { color: "red" } }, "A ", el(Word), " word") }),
        el(MenuItem, { id: "b", label: el("span", null) }),
        el(MenuItem, { id: "c", label: el("span", null, el("svg", { "aria-label": "Lamp" }), "lit") }),
        el(MenuItem, { id: "d", label: el("i", null, "More") }, el(MenuItem, { id: "e", label: ["of ", el("i", null, "this")] })),
        el(MenuItem, { id: "f", label: "plain" }), el(MenuItem, { id: "g" }));
} } });
C.endUser();
C.sync();
check("a label that is an element is read", JSON.parse(C.navMenu("guild-context", "10")).filter(i => i.plugin === "LabelsOfTheUser").map(i => i.label), ["A loud word", "b", "Lamp lit", "More: of this", "plain", "g"]);

// ---- what they look for in Discord's code
const invites = findByPropsLazy("createFriendInvite"), body = [{ code: "fixture" }];
const answered = async (promise, answer) => { const r = asked.shift(); C.restDone(r.id, 200, JSON.stringify(answer), ""); return [r.method, r.url, await promise]; };
check("friend invites", [await answered(invites.createFriendInvite(), body[0]), await answered(invites.getAllFriendInvites(), body), (await answered(invites.revokeFriendInvites(), body)).slice(0, 2)],
    [["POST", "/users/@me/invites", body[0]], ["GET", "/users/@me/invites", body], ["DELETE", "/users/@me/invites"]]);
findByPropsLazy("selectPrivateChannel").selectPrivateChannel("50");
check("a private chat opens", went, ["/channels/@me/50"]);
check("anything else still does nothing", findByPropsLazy("createFriendInvite", "notThere").createFriendInvite(), undefined);
ok("Cinder's own FriendInvites takes the same", friendInvites.commands.length === 3);

// ---- another account
flux("RELATIONSHIP_ADD", { id: alice.id, type: 1, since, user: alice });
flux("READY", { user: { id: "2", username: "other" }, session_id: "t", users: [alice], guilds: [], private_channels: [], relationships: [{ id: alice.id, type: 3 }] });
check("since when belongs to the account", people.getSince(alice.id), undefined);
done();
