// Node test: ShowHiddenChannels where Cinder can put a page in place of a chat (@api/ChatPages, Linux): the lock screen is
// there, drawn anew when something on it changes, and no window opens over it, in forums too. Channels that open with a call
// keep the window, and so does "Hidden Channel Info" in the channel's menu. Without it: showhiddenchannels_test.mjs.
// Run: node runtime/test/showhiddenchannels_page_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1000, enabled = true, works = 3;
let focused = false;
const slots = new Map(), opened = [], asked = [], injected = [], went = [];
const C = bootCinder({
    now: () => clock, pluginEnabled: () => enabled, dataLoad: () => "{}", dataSave: () => { },
    settingGet: (plugin, key) => key === "welcomeSeen" ? "true" : undefined,
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
    uiSet: (slot, json) => slots.set(slot, json),
    modalOpen: key => { opened.push(key); return true; }, modalClose: () => true,
    appFocused: () => focused, navigate: (path, inside) => { if (inside) went.push(path); return true; },
    chatPages: on => { if (on !== undefined) asked.push(on); return works; },
});
const [{ default: Plugin, hidden }, { ChannelStore, GuildMemberStore }] = await bundle(["plugins/showHiddenChannels", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();

const pass = async (ms = 300) => { for (let i = 0; i < ms; i += 10) { clock += 10; C.tick(); } await new Promise(r => setImmediate(r)); };
const gw = (t, d) => {
    const frame = JSON.stringify({ op: 0, t, d }), r = C.intercept(t, frame);
    C.flux(t, r && r !== "DROP" ? r : frame);
};
const G = "1", ME = "8", VIEW = String(1n << 10n);
const hide = [{ id: G, type: 0, allow: "0", deny: VIEW }];
const channels = [
    { id: "100", type: 0, name: "general", permission_overwrites: [] },
    { id: "200", type: 0, name: "staff", topic: "mods only", permission_overwrites: hide },
    { id: "300", type: 2, name: "staff-vc", bitrate: 96000, user_limit: 0, permission_overwrites: hide },
    { id: "400", type: 15, name: "staff-forum", permission_overwrites: hide },
    { id: "500", type: 0, flags: 1 << 17, permission_overwrites: hide },
];
const channel = (id, more) => ({ ...channels.find(c => c.id === id), guild_id: G, ...more });
gw("READY", { user: { id: ME, username: "alice" }, guilds: [{ id: G, name: "g", owner_id: "9", roles: [{ id: G, permissions: VIEW }], channels, voice_states: [] }], merged_members: [[{ user_id: ME, roles: [] }]] });
const words = json => [...(json ?? "").matchAll(/"s":"([^"]*)"/g)].map(m => m[1]).join("\n");
const page = id => words(slots.get(`chat:${id}`));
// Opening a channel, as Phoenix does it: the selection, then its pane is drawn.
const open = async (...ids) => {
    C.openChannel(ids[0]);
    C.chatChannels(ids.join(","));
    await pass();
};
const refused = id => C.http("res:GET /channels/:id/messages", `https://discord.com/api/v9/channels/${id}/messages?limit=50`, 403, JSON.stringify({ message: "Missing Access", code: 50001 }));

check("the plugin has pages", asked, [true]);
await open("100");
check("a visible channel: its chat", [page("100"), opened], ["", []]);
await open("200");
ok("a hidden channel: the lock screen in place of the chat", ["staff", "mods only", "You don't have access to this text channel.", "Hides inactive threads after"].every(s => page("200").split("\n").includes(s)), page("200"));
const texts = { fullWidth: [], fill: [] };   // of the elements with that style
(function walk(n, st) { if (typeof n.s === "string") for (const k in texts) if (st[k]) texts[k].push(n.s); for (const c of n.c ?? []) walk(c, n.st ?? {}); })(JSON.parse(slots.get("chat:200")), {});
ok("... a long name or topic goes on in the next line", ["staff", "mods only", "You don't have access to this text channel."].every(s => texts.fullWidth.includes(s)), texts.fullWidth.join("\n"));
ok("... and so does a long value in the details", texts.fill.length > 1 && texts.fill.every(s => s !== "staff"), texts.fill.join("\n"));
refused("200");
await pass();
check("... and no window, also when Discord refuses its messages", opened, []);
await open("100");
await open("200");
check("another channel and back: the page, no window", [page("200").includes("mods only"), opened], [true, []]);
gw("CHANNEL_UPDATE", channel("200", { topic: "mods and helpers" }));
await pass();
ok("its topic changes: so does the page", page("200").includes("mods and helpers") && !page("200").includes("mods only"), page("200"));
await open("500");
ok("one whose name Discord keeps back", page("500").includes("Hidden text channel"), page("500"));

// ---- a voice channel opens with the call: its window, and the page in its chat. Who is connected
await open("300");
check("a hidden voice channel: its window", opened, ["shc-lock-300"]);
C.modalClosed("shc-lock-300");
ok("its chat: nobody is there", page("300").includes("Nobody is connected right now."), page("300"));
gw("VOICE_STATE_UPDATE", { guild_id: G, channel_id: "300", user_id: "7", session_id: "s", member: { nick: "Bobby", user: { id: "7", username: "bob" }, roles: [] } });
await pass();
ok("... somebody joins", page("300").includes("Connected - 1") && page("300").includes("Bobby"), page("300"));

// ---- a thread, or another channel, beside it
await open("200", "300");
check("two panes: a page for each", [page("200").includes("staff"), page("300").includes("staff-vc")], [true, true]);

// ---- a forum
opened.length = 0;
await open("400");
check("a hidden forum: the page in place of its posts, no window", [["staff-forum", "You don't have access to this forum channel.", "Default layout"].every(s => page("400").split("\n").includes(s)), opened], [true, []]);
await open("100");
works = 1;
await open("400");
check("... its window where Discord's forums have no place for a page", opened, ["shc-lock-400"]);
C.modalClosed("shc-lock-400");
works = 3;

// ---- the channel's menu
opened.length = 0;
await open("200");
const items = [];
Plugin.contextMenus["channel-context"](items, { channel: ChannelStore.getChannel("300") });
items[0].props.action();
check("Hidden Channel Info: the window, also with a page there", opened, ["shc-lock-300"]);
C.modalClosed("shc-lock-300");

// ---- it becomes visible while it is open. Phoenix waits for ever for the messages that were blocked, so it is opened again
const blocked = id => C.http("block:GET /channels/:id/messages", `/api/v9/channels/${id}/messages?limit=50`, 0, "") === "BLOCK";
check("its messages aren't asked for", blocked("200"), true);
gw("CHANNEL_UPDATE", channel("200", { permission_overwrites: [] }));
await pass();
check("you get access while it is open: the chat", [slots.get("chat:200"), hidden.has("200"), blocked("200")], ["", false, false]);
await pass(2500);
check("... not opened again while you are in another window", went, []);
focused = true;
await pass(1100);
check("... but once you are back", went, ["/channels/1/200"]);
gw("CHANNEL_UPDATE", channel("200"));
await pass(1100);
ok("... and lose it again", page("200").includes("mods only") && went.length === 1, page("200"));
injected.length = went.length = 0;
gw("GUILD_ROLE_CREATE", { guild_id: G, role: { id: "5", name: "keys", permissions: String(1n << 3n) } });
await pass();
check("a role that isn't yours: the page stays", [page("200").includes("mods only"), went], [true, []]);
gw("GUILD_MEMBER_UPDATE", { guild_id: G, user: { id: ME, username: "alice" }, roles: ["5"] });
await pass(600);
check("you get a role that can see it: the chat, opened again", [slots.get("chat:200"), hidden.has("200"), went], ["", false, ["/channels/1/200"]]);
const back = injected.filter(f => f.t === "CHANNEL_UPDATE").map(f => f.d);
check("... and Phoenix has it as Discord sent it", back.map(d => [d.id, d.name, d.permission_overwrites]), [["200", "staff", hide]]);
gw("GUILD_MEMBER_UPDATE", { guild_id: G, user: { id: ME, username: "alice" }, roles: [] });
gw("CHANNEL_UPDATE", channel("200", { permission_overwrites: [] }));
gw("CHANNEL_UPDATE", channel("200"));
await open("100");
went.length = 0;
gw("CHANNEL_UPDATE", channel("200", { permission_overwrites: [] }));
await pass(1100);
check("one that isn't open: nothing is opened", went, []);
gw("CHANNEL_UPDATE", channel("200"));
await open("200");
ok("(hidden again)", page("200").includes("mods only"));

// ---- who you are in the server isn't known (yet): a role could be what keeps you out
gw("CHANNEL_UPDATE", channel("200", { permission_overwrites: [{ id: "6", type: 0, allow: "0", deny: VIEW }] }));
await pass();
check("everybody can see it: the chat", [slots.get("chat:200"), hidden.has("200")], ["", false]);
gw("GUILD_MEMBER_UPDATE", { guild_id: G, user: { id: ME, username: "alice" }, roles: ["6"] });
gw("CHANNEL_UPDATE", channel("200", { permission_overwrites: [{ id: "6", type: 0, allow: "0", deny: VIEW }] }));
await pass();
ok("... but not with your role", page("200").includes("mods only"), page("200"));
const getMember = GuildMemberStore.getMember;
GuildMemberStore.getMember = () => undefined;
await pass(600);
ok("... whose list isn't there for a moment: the page stays", page("200").includes("mods only") && hidden.has("200"), page("200"));
GuildMemberStore.getMember = getMember;
gw("GUILD_MEMBER_UPDATE", { guild_id: G, user: { id: ME, username: "alice" }, roles: [] });
gw("CHANNEL_UPDATE", channel("200"));
await pass();

// ---- off and on
enabled = false;
C.sync();
await pass();
check("turned off while the page is up: the chat", [slots.get("chat:200"), asked], ["", [true, false]]);
enabled = true;
opened.length = 0;
C.sync();
await open("200");
check("on again: the page, no window", [page("200").includes("mods only"), asked, opened], [true, [true, false, true], []]);

// ---- Discord can't draw pages any more: the window, as on a system without them
works = 0;
await open("100");
await open("200");
check("pages failed in Discord: its window", opened, ["shc-lock-200"]);
done();
