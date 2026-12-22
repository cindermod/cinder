// Node test: ChannelStore on an account with 18,000 channels in 60 servers. A plugin asks for one
// server's channels or for the DMs while Discord waits (a message in a pinned DM, a new thread), so
// that must not go through all channels. Counted as steps of Map iterators.
// Run: node runtime/test/channelstore_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map();
const sent = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`),
    nativeHelpers: p => JSON.stringify(p === "NoServerEmojis" ? ["setGuilds"] : p === "PinDMs" ? ["setPins"] : []),
    nativeCall: (p, name, args) => { sent.push([p, ...JSON.parse(args)]); return "null"; },
});
const [{ ChannelStore }, { allGuilds, guildEntry }, { PrivateChannelSortStore }] =
    await bundle(["cinder/stores", "plugins/noServerEmojis/index.ts", "plugins/pinDms/index.tsx"]);
const gateway = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));

const GUILDS = 60, EACH = 300, DMS = 200;
const ready = (user, prefix = "") => ({
    user: { id: user, username: user },
    guilds: Array.from({ length: GUILDS }, (_, g) => ({
        id: `${prefix}g${g}`, emojis: [{ id: `${prefix}e${g}`, name: "e" }], roles: [],
        channels: Array.from({ length: EACH }, (_, c) => ({ id: `${prefix}g${g}c${c}`, type: 0, name: `c${c}` })),
    })),
    private_channels: Array.from({ length: DMS }, (_, i) => ({ id: `${prefix}d${i}`, type: i % 10 ? 1 : 3, recipient_ids: [`u${i}`], last_message_id: String(i) })),
});
gateway("READY", ready("me"));

const iterator = Object.getPrototypeOf(new Map().values()), next = iterator.next;
let steps = 0;
iterator.next = function () { steps++; return next.call(this); };
const counted = fn => { steps = 0; fn(); return steps; };
const few = (name, fn, most) => { const n = counted(fn); ok(`${name}: ${n} steps, at most ${most}`, n <= most); };

few("one server's channels", () => ChannelStore.getMutableGuildChannelsForGuild("g59"), 2 * EACH);
few("the DMs", () => ChannelStore.getSortedPrivateChannels(), 2 * DMS);
few("the DM with a user", () => ChannelStore.getDMFromUserId("u199"), 2 * DMS);
few("no DM with a user", () => ChannelStore.getDMFromUserId("nobody"), 2 * DMS);
few("PinDMs' order, on each message in a pinned DM", () => PrivateChannelSortStore.getPrivateChannelIds(), 2 * DMS);
few("NoServerEmojis, on a new thread", () => guildEntry("g59"), 2 * EACH);
few("NoServerEmojis, all servers after login", allGuilds, 2 * GUILDS * EACH);

// The same answers as from going through all channels.
const all = () => Object.values(ChannelStore.getMutableGuildChannels());
const same = name => check(name, [
    Object.keys(ChannelStore.getMutableGuildChannelsForGuild("g1")), Object.keys(ChannelStore.getMutableGuildChannelsForGuild("g2")),
], [all().filter(c => c.guild_id === "g1").map(c => c.id), all().filter(c => c.guild_id === "g2").map(c => c.id)]);
const ids = () => ChannelStore.getSortedPrivateChannels().map(c => c.id);
same("a server's channels are its own, in the order they came");
check("its record is the one getChannel gives", ChannelStore.getMutableGuildChannelsForGuild("g1").g1c5 === ChannelStore.getChannel("g1c5"), true);
gateway("THREAD_CREATE", { id: "t1", guild_id: "g1", parent_id: "g1c1", type: 11, name: "t" });
gateway("CHANNEL_UPDATE", { id: "g1c3", guild_id: "g1", type: 0, name: "new" });
gateway("CHANNEL_DELETE", { id: "g1c4", guild_id: "g1", type: 0 });
gateway("CHANNEL_DELETE", { id: "never", guild_id: "g1", type: 0 });
same("after a new thread, a rename and a deletion");
check("the new name is there, the deleted one isn't", [ChannelStore.getMutableGuildChannelsForGuild("g1").g1c3.name, "g1c4" in ChannelStore.getMutableGuildChannelsForGuild("g1"),
    "t1" in ChannelStore.getMutableGuildChannelsForGuild("g1")], ["new", false, true]);
gateway("THREAD_DELETE", { id: "t1", guild_id: "g1", parent_id: "g1c1", type: 11 });
same("after the thread is deleted");
check("a server without channels", ChannelStore.getMutableGuildChannelsForGuild("none"), {});

check("DMs and group DMs", [ids().length, ChannelStore.getDMFromUserId("u5"), ChannelStore.getDMChannelFromUserId("u5")?.id, ChannelStore.getDMFromUserId("u10")],
    [DMS, "d5", "d5", undefined]);   // d10 is a group
gateway("CHANNEL_CREATE", { id: "d999", type: 1, recipients: [{ id: "u999", username: "x" }] });
gateway("CHANNEL_DELETE", { id: "d5", type: 1 });
check("a DM opened and one closed", [ids().length, ids().at(-1), ChannelStore.getDMFromUserId("u5"), ChannelStore.getDMFromUserId("u999")], [DMS, "d999", undefined, "d999"]);

gateway("READY", ready("other", "x"));
check("another account: nothing of the one before", [ids().length, ids()[0], ChannelStore.getMutableGuildChannelsForGuild("g1"),
    Object.keys(ChannelStore.getMutableGuildChannelsForGuild("xg1")).length], [DMS, "xd0", {}, EACH]);

iterator.next = next;
done();
