// Node test: ViewRaw. A message's data is shown as Discord sent it, without what Cinder's stores add to its author.
// Run: node runtime/test/viewraw_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map(), copied = [], toasts = [], asked = [];
let answer = {}, status = 200, now = 1000;
const C = bootCinder({
    now: () => now += 1000, pluginEnabled: () => true, settingGet: () => undefined, settingSet() {},
    uiSet: (slot, json) => slots.set(slot, json), modalOpen: () => true, modalClose() {},
    rest: (id, method, url) => {
        asked.push(`${method} ${url}`);
        setImmediate(() => globalThis.__cinderRestDone(id, status, JSON.stringify(answer), status === 200 ? "" : `HTTP ${status}`));
        return true;
    },
    copy: text => { copied.push(text); return true; }, toast: text => { toasts.push(text); return true; },
});
const [{ default: Plugin }, { UserStore }] = await bundle(["plugins/viewRaw", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();
const alice = {
    id: "100000000000000001", username: "alice", global_name: "Alice", email: "alice@example.com",
    avatar_decoration_data: { asset: "a_1", sku_id: "1" }, collectibles: { nameplate: { asset: "n/", sku_id: "2" } },
    display_name_styles: { font_id: 3, effect_id: 2, colors: [255] }, primary_guild: { tag: "FIRE", identity_enabled: true },
};
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" }, relationships: [], private_channels: [], guilds: [], users: [alice],
} }));

const author = UserStore.getUser(alice.id);
check("the store adds to a user", [author.displayNameStyles.colors, author.nameplate.skuId, author.primaryGuild.tag], [[255], "2", "FIRE"]);

const items = [];
Plugin.contextMenus.message(items, { message: { id: "5", content: "hi", author } });
items.find(i => i.props.label === "View Raw").props.action();
for (let i = 0; i < 5; i++) await new Promise(setImmediate);
const shown = [...slots.values()].join().replaceAll("\\", "");
check("the author's data is there", ["\"avatar_decoration_data\"", "\"display_name_styles\"", "\"collectibles\"", "\"primary_guild\""].filter(k => !shown.includes(k)), []);
check("without the fields Cinder adds", ["globalName", "avatarDecorationData", "displayNameStyles", "primaryGuild", "skuId", "identityEnabled", "alice@example.com"].filter(k => shown.includes(k)), []);

// A server's ID is in Cinder's channel records under two names: the window shows Discord's.
slots.clear();
const inServer = [];
Plugin.contextMenus["channel-context"](inServer, { channel: { id: "20", name: "general", guild_id: "10", guildId: "10" } });
inServer.find(i => i.props.label === "View Raw").props.action();
for (let i = 0; i < 5; i++) await new Promise(setImmediate);
const channel = [...slots.values()].join().replaceAll("\\", "");
check("a channel's server is listed once", [channel.includes("\"guild_id\""), channel.includes("\"guildId\"")], [true, false]);

// Copy Raw: a forwarded message's text is in its snapshot, the message has none of its own.
const copy = async message => {
    const items = [];
    copied.length = toasts.length = 0;
    Plugin.contextMenus.message(items, { message: { author, ...message } });
    items.find(i => i.props.label === "Copy Raw").props.action();
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    return copied[0] ?? toasts[0];
};
check("Copy Raw", await copy({ id: "5", content: "**hi**" }), "**hi**");
check("... of a forwarded message", await copy({ id: "6", content: "", message_snapshots: [{ message: { content: "*forwarded*" } }] }), "*forwarded*");
check("... of one without text", await copy({ id: "7", content: "", message_snapshots: [{ message: { content: "" } }] }), "Can't copy empty message.");

// A profile's "..." menu: Discord is asked for the profile when the item is clicked, in the server it was opened in.
slots.clear();
toasts.length = 0;
const wait = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
const profileMenu = guild => JSON.parse(C.navMenu("user-profile-actions", alice.id, guild)).filter(i => i.plugin === "ViewRaw");
const ofProfile = profileMenu("10");
check("a profile's menu has View Raw, and nothing is asked yet", [ofProfile.map(i => i.label), asked], [["View Raw"], []]);
answer = { user: { id: alice.id }, user_profile: { bio: "likes tea", pronouns: "she/her" } };
C.menuAction("ViewRaw", "user-profile-actions|" + ofProfile[0].id);
await wait();
check("one request, for that server's profile", [asked.length, asked[0].startsWith(`GET /users/${alice.id}/profile?`), asked[0].includes("guild_id=10")], [1, true, true]);
check("the profile is shown", [...slots.values()].join().includes("likes tea"), true);
slots.clear();
status = 404;
C.menuAction("ViewRaw", "user-profile-actions|" + profileMenu("11")[0].id);   // (another server: the same question isn't asked twice)
await wait();
check("refused: a message, no window", [[...slots.values()].filter(Boolean).length, toasts], [0, ["Couldn't load this profile."]]);

done();
