// gateway.events on a phone: Discord's dispatcher -> gateway.json's list -> the stores and plugins.
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";

const PATH = "modules/gateway/GatewaySocketDispatcher.tsx";
// Discord's class as far as it matters: every dispatch is queued, with Discord's own object.
const gateway = got => ({
    [PATH]: () => ({
        default: class GatewaySocketDispatcher {
            receiveDispatch(data, type, analytics) { got.push([type, data, analytics]); return "queued"; }
        },
    }),
});
const socket = p => { const D = p.discord.r(PATH).default; return new D(); };
const SECRET = /SECRET/;
const READY = () => ({
    v: 9, session_id: "SECRET-session", resume_gateway_url: "wss://SECRET", analytics_token: "SECRET", auth_token: "SECRET", auth_session_id_hash: "SECRET",
    session_type: "normal", country_code: "SECRET", connected_accounts: [{ id: "1", access_token: "SECRET" }], experiments: [["SECRET"]],
    user: { id: "10", username: "me", email: "SECRET@example.com", phone: "SECRET", mfa_enabled: true, premium_type: 2, token: "SECRET" },
    users: [{ id: "20", username: "ann", global_name: "Ann", discriminator: "0" }],
    guilds: [{
        id: "30", properties: { id: "30", name: "Club", icon: null, owner_id: "10" }, joined_at: "2026-01-01T00:00:00Z",
        roles: [{ id: "30", name: "@everyone", color: 0, position: 0 }], channels: [{ id: "31", type: 0, name: "general", position: 0 }, { id: "32", type: 2, name: "Voice", position: 1 }],
        emojis: [], stickers: [], threads: [],
    }],
    merged_members: [[{ user_id: "10", roles: [] }]],
    private_channels: [{ id: "40", type: 3, name: "Trip", recipient_ids: ["20"] }],
    relationships: [{ id: "20", type: 1, nickname: null, user_id: "20" }],
    read_state: { entries: [], partial: false, version: 1 }, user_guild_settings: { entries: [], partial: false, version: 1 },
    sessions: [{ session_id: "SECRET-session", status: "online", client_info: { client: "mobile", os: "ios", version: 0 }, active: true }],
});
// A plugin starts when the phone has all it needs; system: {...} stands in for what others build.
const started = async (got, extra = {}) => {
    const p = await startPhone({ ...extra, discord: { ...gateway(got), ...extra.discord } });
    // What crosses from Discord's engine into the runtime.
    p.crossed = [];
    p.crossed0 = [];
    p.host.from = (from => (s, id, name, args) => { if (name === "server") p.crossed0.push(JSON.parse(args)[0]); if (id === "gateway.events" && name === "event") p.crossed.push(JSON.parse(args)); return from(s, id, name, args); })(p.host.from);
    p.dispatcher = socket(p);
    p.receive = async (type, d) => { const r = p.dispatcher.receiveDispatch(d, type, "analytics"); await p.settle(); return r; };
    return p;
};

{   // ---- the stores fill from READY; nothing of the sign-in gets through ----
    const got = [];
    const p = await started(got);
    check("ready", [p.state("gateway.events"), p.failed], ["yes", []]);
    const ready = READY(), before = JSON.stringify(ready);
    check("Discord's function answers as before", await p.receive("READY", ready), "queued");
    ok("Discord gets its own object, unchanged, with its other arguments", got[0][1] === ready && got[0][2] === "analytics" && JSON.stringify(ready) === before);
    const { UserStore, GuildStore, ChannelStore, RelationshipStore, AuthenticationStore, VoiceStateStore } = p.shim("@webpack/common");
    check("stores", [UserStore.getCurrentUser()?.username, GuildStore.getGuild("30")?.name, ChannelStore.getChannel("31")?.name, RelationshipStore.getRelationshipType("20")], ["me", "Club", "general", 1]);
    ok("no secret crosses", p.crossed.length === 1 && !SECRET.test(JSON.stringify(p.crossed)));
    const d = JSON.parse(p.crossed[0][1]).d;
    check("only names of the list", Object.keys(d).sort(), ["guilds", "merged_members", "private_channels", "read_state", "relationships", "session_id", "sessions", "user", "user_guild_settings", "users"]);

    // This device's voice state is told from another device's.
    await p.receive("VOICE_STATE_UPDATE", { guild_id: "30", channel_id: "32", user_id: "10", session_id: "SECRET-other", token: "SECRET" });
    check("in a call on another device", [VoiceStateStore.getVoiceStateForUser("10")?.channelId, p.C.myVoiceElapsed()], ["32", -1]);
    await p.receive("VOICE_STATE_UPDATE", { guild_id: "30", channel_id: "32", user_id: "10", session_id: "SECRET-session" });
    ok("in a call on this one", p.C.myVoiceElapsed() >= 0);
    check("the session has no real name", AuthenticationStore.getSessionId?.(), "this-device");

    await p.receive("VOICE_SERVER_UPDATE", { token: "SECRET", endpoint: "SECRET", guild_id: "30" });
    await p.receive("STREAM_SERVER_UPDATE", { token: "SECRET", endpoint: "SECRET", stream_key: "SECRET" });
    await p.receive("SOMETHING_NEW", { id: "SECRET" });
    check("events that aren't listed stay with Discord", [p.crossed.map(c => c[0]), got.length], [["READY", "VOICE_STATE_UPDATE", "VOICE_STATE_UPDATE"], 6]);
    ok("still no secret", !SECRET.test(JSON.stringify(p.crossed)));
    ok("and none in the log", !SECRET.test(p.log.join()) && !p.log.some(l => l.includes("general")));
}
{   // ---- a real plugin: RelationshipNotifier, from its normal file ----
    const shown = [], say = text => { const m = /^Relationship Notifier: (.*)$/.exec(text); if (m) shown.push(m[1]); };
    // While the app is open: a toast, or the bar for one that can be tapped.
    const p = await started([], { plugins: ["relationshipNotifier"], system: { toast: { show: say }, navigate: { watch() { } } } });
    globalThis.__native.notify = (title, body) => say(`${title}: ${body}`);
    await p.receive("READY", READY());
    await p.receive("GUILD_DELETE", { id: "30", unavailable: true });
    check("an outage is no removal", shown, []);
    await p.receive("GUILD_DELETE", { id: "30" });
    await p.receive("CHANNEL_DELETE", { id: "40", type: 3 });
    await p.receive("RELATIONSHIP_REMOVE", { id: "20", type: 1 });
    check("it says who removed you", shown, ["You were removed from the server Club.", "You were removed from the group Trip.", "ann removed you as a friend."]);
    p.setPlugin("RelationshipNotifier", false);
    await p.receive("GUILD_CREATE", READY().guilds[0]);
    await p.receive("GUILD_DELETE", { id: "30" });
    check("switched off", shown.length, 3);
    check("nothing went wrong", p.log.filter(l => l.startsWith("error")), []);
}
{   // ---- an event is copied only while something listens to it ----
    const p = await started([], { plugins: ["newGuildSettings"], system: { "menu.guild": {} } });
    const count = async (type, d) => { const n = p.crossed.length; await p.receive(type, d); return p.crossed.length - n; };
    const JOIN = ["GUILD_JOIN_REQUEST_UPDATE", { guild_id: "30", status: "PENDING", request: { user_id: "10" } }], CALL = ["CALL_CREATE", { channel_id: "40", ringing: ["10"] }];
    check("a plugin that is on names it", await count(...JOIN), 1);
    p.setPlugin("NewGuildSettings", false);
    await p.settle();
    check("off: no more", await count(...JOIN), 0);
    p.setPlugin("NewGuildSettings", true);
    await p.settle();
    check("on again", await count(...JOIN), 1);

    const { FluxDispatcher } = p.shim("@webpack/common");
    const seen = [], one = a => seen.push(a.type), two = a => seen.push(a.type);
    check("nobody listens", await count(...CALL), 0);
    FluxDispatcher.subscribe("CALL_CREATE", one);
    FluxDispatcher.subscribe("CALL_CREATE", two);
    await p.settle();
    check("two listen: one copy", [await count(...CALL), seen.length], [1, 2]);
    FluxDispatcher.unsubscribe("CALL_CREATE", one);
    await p.settle();
    check("one is left", [await count(...CALL), seen.length], [1, 3]);
    FluxDispatcher.unsubscribe("CALL_CREATE", two);
    await p.settle();
    check("none", [await count(...CALL), seen.length], [0, 3]);

    // Discord starts its engine again: the new one gets the list, the old one is over.
    FluxDispatcher.subscribe("CALL_CREATE", one);
    const old = p.dispatcher;
    p.discord = p.startDiscord(gateway([]));
    p.dispatcher = socket(p);
    await p.settle();
    check("the new engine copies it", [p.state("gateway.events"), await count(...CALL), seen.length], ["yes", 1, 4]);
    check("and nothing else", await count("CALL_UPDATE", CALL[1]), 0);
    old.receiveDispatch(CALL[1], "CALL_CREATE");
    await p.settle();
    check("the old one no longer counts", seen.length, 4);
}
{   // ---- READY before the runtime has said what it wants ----
    const p = await startPhone({ discord: {} });
    p.discord = p.startDiscord(gateway([]));
    socket(p).receiveDispatch(READY(), "READY");
    await p.settle();
    check("isn't lost", p.shim("@webpack/common").UserStore.getCurrentUser()?.username, "me");
}
{   // ---- servers that Discord has in its cache: READY has only what changed (Discord 359.0) ----
    const VIEW = 1024n, SEND = 2048n, MANAGE = 16n;
    const role = (id, permissions, more) => ({ id, name: `role ${id}`, color: 0, colorString: undefined, position: 0, permissions, unicodeEmoji: null, ...more });
    const channel = (id, guild_id, more) => ({ id, type: 0, guild_id, name: `channel ${id}`, topic_: "a topic", position_: 1, nsfw_: false, rateLimitPerUser_: 5, lastMessageId: "900", parent_id: null, permissionOverwrites_: {}, themeColor: "SECRET", isDM() { }, ...more });
    const cache = {
        guilds: { 30: { id: "30", name: "Club", icon: null, ownerId: "99", features: new Set(["COMMUNITY"]), vanityURLCode: "club", joinedAt: new Date(0), secretToken: "SECRET" }, 50: { id: "50", name: "Other", ownerId: "10", features: new Set() } },
        roles: { 30: { 30: role("30", VIEW | SEND), 7: role("7", MANAGE, { color: 255, position: 1 }) }, 50: { 50: role("50", VIEW) } },
        channels: { 30: { 31: channel("31", "30", { permissionOverwrites_: { 30: { id: "30", type: 0, allow: 0n, deny: SEND } } }), 33: channel("33", "30") }, 50: { 51: channel("51", "50") } },
        me: { 30: { userId: "10", guildId: "30", nick: "boss", roles: ["7"], joinedAt: null }, 50: { userId: "10", guildId: "50", roles: [] } },
    };
    const stores = {
        "stores/GuildStore.tsx": () => ({ default: { getGuild: id => cache.guilds[id] } }),
        "stores/GuildRoleStore.tsx": () => ({ default: { getUnsafeMutableRoles: id => cache.roles[id] } }),
        "stores/ChannelStore.tsx": () => ({ default: { getMutableGuildChannelsForGuild: id => cache.channels[id] ?? {} } }),
        "stores/GuildMemberStore.tsx": () => ({ default: { getSelfMember: id => cache.me[id] } }),
        "stores/GuildMemberCountStore.tsx": () => ({ default: { getMemberCount: () => 12 } }),
    };
    let opened;
    const on = {};
    const dispatcher = { "Dispatcher.tsx": () => ({ default: { subscribe(type, fn) { if (type === "CONNECTION_OPEN") opened = fn; else on[type] = fn; } } }) };
    const p = await started([], { discord: { ...stores, ...dispatcher } });
    const { GuildStore, ChannelStore, PermissionStore, GuildMemberStore, FluxDispatcher } = p.shim("@webpack/common");
    const joined = [];
    FluxDispatcher.subscribe("GUILD_CREATE", a => joined.push(a.guild?.id));
    const part = id => ({ id, data_mode: "partial", partial_updates: { channels: [], roles: [] }, version: 1 });
    const wait = async ms => { for (let t = 0; t < ms; t += 100) { p.tick(100); await p.settle(); p.discord.fire(0); await p.settle(); } };
    const can = (bit, id) => PermissionStore.can(bit, ChannelStore.getChannel(id));
    await p.receive("READY", { ...READY(), guilds: [part("50"), part("30")], merged_members: [[], []] });
    await wait(1200);
    check("not before Discord has worked through READY", [ChannelStore.getChannel("31"), GuildStore.getGuild("30")?.name, can(VIEW, "31")], [undefined, undefined, false]);
    opened();
    await wait(1500);
    const c = ChannelStore.getChannel("31"), g = GuildStore.getGuild("30");
    check("then they are complete", [g.name, g.ownerId, g.features, g.vanity_url_code, g.member_count, c.name, c.position, c.rate_limit_per_user, c.last_message_id], ["Club", "99", ["COMMUNITY"], "club", 12, "channel 31", 1, 5, "900"]);
    check("roles and permissions", [Object.keys(g.roles), can(VIEW, "31"), can(SEND, "31"), can(SEND, "33"), can(MANAGE, "33"), can(SEND, "51")], [["7", "30"], true, false, true, true, true]);
    check("what the user is there", GuildMemberStore.getMember("30", "10")?.nick, "boss");
    check("no plugin takes them for a server just joined", joined, []);
    ok("only what the list names", !JSON.stringify(p.crossed).includes("SECRET"));

    // Later changes, as Discord sends them.
    await p.receive("CHANNEL_CREATE", { id: "34", type: 0, guild_id: "30", name: "new", permission_overwrites: [] });
    await p.receive("GUILD_ROLE_UPDATE", { guild_id: "30", role: { id: "7", name: "less", permissions: "0", position: 1, color: 0 } });
    check("kept up to date", [ChannelStore.getChannel("34")?.name, can(MANAGE, "33")], ["new", false]);

    // Connected again: a channel is gone, one server isn't there yet and one lacks its roles.
    cache.channels[30] = { 33: cache.channels[30][33] };
    const roles = cache.roles[50];
    delete cache.roles[50];
    await p.receive("INITIAL_GUILD", part("30"));
    await p.receive("READY", { ...READY(), guilds: [part("50"), part("30")], merged_members: [[], []] });
    await p.receive("CHANNEL_UPDATE", { id: "33", type: 0, guild_id: "30", name: "renamed just now", permission_overwrites: [] });
    opened();
    await wait(600);
    check("a change that Discord may not have worked through isn't undone", ChannelStore.getChannel("33").name, "renamed just now");
    cache.channels[30][33].name = "renamed just now";
    await wait(2500);
    check("what was deleted meanwhile is gone", [ChannelStore.getChannel("31"), ChannelStore.getChannel("33").name], [undefined, "renamed just now"]);
    cache.roles[50] = roles;
    cache.guilds[50].name = "Other now";
    await wait(1500);
    check("it asks again for one that wasn't complete", GuildStore.getGuild("50").name, "Other now");
    cache.guilds[60] = { id: "60", name: "Empty", ownerId: "99", features: new Set() };
    cache.roles[60] = { 60: role("60", VIEW) };
    cache.me[60] = { userId: "10", guildId: "60", roles: [] };
    await p.receive("GUILD_CREATE", part("60"));
    await wait(1000);
    check("no channels: perhaps not loaded yet", GuildStore.getGuild("60").name, undefined);
    await wait(4000);
    check("a server can have none", [GuildStore.getGuild("60").name, PermissionStore.can(VIEW, GuildStore.getGuild("60"))], ["Empty", true]);
    const asked = () => p.crossed0.filter(x => x === "60").length;
    const before = asked();
    await wait(70000);
    ok("and is asked about again, less and less often", asked() - before >= 2 && asked() - before <= 4, asked() - before);
    cache.channels[60] = { 61: channel("61", "60") };
    on.CHANNEL_SELECT({ guildId: "60", channelId: "61" });
    await wait(300);
    check("at once when the user opens it", [ChannelStore.getChannel("61")?.name, can(VIEW, "61")], ["channel 61", true]);
    check("nothing went wrong", [p.log.filter(l => l.startsWith("error")), p.failed, p.reports.filter(r => r === "server" || r === "event")], [[], [], []]);
}
{   // ---- servers that aren't there yet: each has its turn ----
    const begin = async () => {
        const p = await startPhone({ client: ["gateway.events"] }), asked = [];
        p.client.state("gateway.events", "yes");
        const ready = (...ids) => p.client.from("gateway.events", "event", "READY", JSON.stringify({ d: { ...READY(), guilds: ids.map(id => ({ id, data_mode: "partial" })), merged_members: ids.map(() => []) } }));
        // answer(id): what the client answers; undefined: nothing at all
        const run = async (ms, answer) => {
            asked.length = 0;
            for (let t = 0; t < ms; t += 50) {
                p.sent.length = 0;
                p.tick(50);
                await p.settle();
                for (const [feature, name, id] of p.sent) if (feature === "gateway.events" && name === "complete") {
                    asked.push(id);
                    const a = answer?.(id);
                    if (a !== undefined) p.client.from("gateway.events", "server", id, a);
                }
            }
            return asked;
        };
        return { p, ready, run, opened: id => p.client.from("gateway.events", "opened", id), stored: id => p.shim("@webpack/common").GuildStore.getGuild(id)?.name };
    };
    const whole = (id, channels = [{ id: `${id}1`, type: 0, name: "c" }]) => JSON.stringify({ d: { id, name: `S${id}`, owner_id: "9", roles: [], channels, threads: [], members: [], emojis: [], stickers: [] } });
    let b = await begin();
    b.ready("30", "50");
    const first = await b.run(5000, id => id === "50" ? whole(id) : undefined);
    check("one that doesn't answer doesn't hold up the next", [first.slice(0, 2), b.stored("50"), first.filter(x => x === "50").length], [["30", "50"], "S50", 1]);
    ok("and is asked again", first.filter(x => x === "30").length > 3, first);
    for (const [what, answer] of [["null", null], ["nothing", undefined]]) {
        b = await begin();
        b.ready("30");
        const asked = (await b.run(60000, () => answer)).length;
        check(`${what}: so many times, then it sleeps`, [asked, (await b.run(60000, () => answer)).length], [60, 0]);
        b.opened("30");
        await b.run(200, whole);
        check(`${what}: opened, it wakes up`, b.stored("30"), "S30");
        check(`${what}: complete, it is asked for no more`, (b.opened("30"), await b.run(5000, whole)), []);
    }
    // One that sleeps next to one without channels, which has a pause of its own.
    b = await begin();
    b.ready("30", "50");
    const mixed = id => id === "50" ? whole(id, []) : null;
    await b.run(100000, mixed);
    const seldom = await b.run(100000, mixed);
    ok("only the one without channels, seldom", seldom.length >= 1 && seldom.length <= 4 && seldom.every(x => x === "50"), seldom);
    b.opened("30");
    check("the sleeping one first when it is opened", (await b.run(1000, id => id === "30" ? whole(id) : mixed(id)))[0], "30");
    check("both are there", [b.stored("30"), b.stored("50")], ["S30", "S50"]);
    // A server that shows no channels and then stops answering keeps its pause too.
    b = await begin();
    b.ready("50");
    await b.run(10000, mixed);
    ok("without channels and then silent: still seldom", (await b.run(100000, () => undefined)).length <= 5);
    // Only sleeping ones left, then a new session.
    b = await begin();
    b.ready("30");
    await b.run(60000, () => null);
    b.ready("30");
    await b.run(500, whole);
    check("a new session asks again", b.stored("30"), "S30");
}
{   // ---- Cinder fails, Discord doesn't ----
    const got = [];
    const p = await started(got);
    const bad = { get id() { throw Error("no"); }, author: { id: 1n } };
    await p.receive("MESSAGE_CREATE", bad);
    await p.receive("MESSAGE_CREATE", null);
    p.C.flux = () => { throw Error("broken"); };
    await p.receive("MESSAGE_CREATE", { id: "1" });
    check("Discord got everything", got.length, 3);
}
{   // ---- a Discord without it ----
    for (const [what, exports] of [["changed", { default: class { receive() { } } }], ["a function that isn't a class", { default: () => { } }], ["gone", null]]) {
        const p = await startPhone({ discord: { [PATH]: () => exports, ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })])) } });
        p.discord.fire(60000);
        check(`${what}: missing`, [p.state("gateway.events"), p.failed], ["missing", []]);
    }
    // Something else with the same function, under another path, isn't it.
    const got = [];
    const p = await startPhone({ discord: { "modules/other/Socket.tsx": gateway(got)[PATH], "a.tsx": () => ({}) } });
    check("a lookalike isn't hooked", p.state("gateway.events"), "starting");
}
{   // ---- the runtime's half alone, as Discord's Phoenix client uses it ----
    const p = await startPhone({ client: ["gateway.events"] });
    p.client.state("gateway.events", "yes");
    await p.settle();
    const [feature, name, types] = p.sent[0];
    ok("told what to copy, once", feature === "gateway.events" && name === "wanted" && types.includes("READY") && types.includes("MESSAGE_CREATE") && p.sent.length === 1, JSON.stringify(p.sent));
    globalThis.__native.fluxWant("READY");
    await p.settle();
    check("what it has already isn't sent again", p.sent.length, 1);
    globalThis.__native.fluxWant("CALL_CREATE");
    await p.settle();
    check("a new one is", [p.sent.length, p.sent[1][2].includes("CALL_CREATE")], [2, true]);
    p.client.from("gateway.events", "event", "READY", JSON.stringify({ d: { user: { id: "1", username: "me" }, session_id: "this-device" } }));
    check("event", p.shim("@webpack/common").UserStore.getCurrentUser()?.username, "me");
    p.client.from("gateway.events", "event", "READY", "{not json");
    check("a broken frame changes nothing", p.shim("@webpack/common").UserStore.getCurrentUser()?.username, "me");
}
done();
