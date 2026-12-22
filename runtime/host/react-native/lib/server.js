// All of a server from Discord's stores, in the form of a GUILD_CREATE. Reading them asks the network for
// nothing: what isn't in memory comes from Discord's own cache on the device.
const STORES = { guilds: "GuildStore", channels: "ChannelStore", roles: "GuildRoleStore", members: "GuildMemberStore", counts: "GuildMemberCountStore" };
// Without these there are no whole servers: a store's file, and the function that server() calls.
const FUNCTIONS = { guilds: "getGuild", channels: "getMutableGuildChannelsForGuild", roles: "getUnsafeMutableRoles", members: "getSelfMember" };
export const NEEDED = Object.keys(FUNCTIONS).map(name => [`stores/${STORES[name]}.tsx`, FUNCTIONS[name]]);

// Discord's records have the gateway's fields under names of their own: rateLimitPerUser_, vanityURLCode.
const names = new Map();
const nameOf = key => {
    if (!names.has(key)) names.set(key, key.replace(/_$/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase());
    return names.get(key);
};
const kind = v => Object.prototype.toString.call(v).slice(8, -1);
function plain(v, depth = 4) {
    if (typeof v === "bigint") return String(v);
    if (typeof v === "function" || typeof v === "symbol") return undefined;
    if (!v || typeof v !== "object") return v;
    if (kind(v) === "Date") return isNaN(v) ? null : v.toISOString();
    if (!depth) return undefined;
    if (Array.isArray(v) || kind(v) === "Set") return [...v].map(x => plain(x, depth - 1));
    const out = {};
    for (const key of Object.keys(v)) {
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (d && "value" in d) out[nameOf(key)] = plain(d.value, depth - 1);
    }
    return out;
}
const listOf = v => kind(v) === "Map" ? [...v.values()] : Object.values(v);

// undefined when Discord doesn't have all of what permissions depend on.
export function server(cinder, id) {
    const store = name => cinder.value(cinder.find(`stores/${STORES[name]}.tsx`), "default");
    const guild = store("guilds") && store("guilds")[FUNCTIONS.guilds](id);
    const roles = store("roles") && store("roles")[FUNCTIONS.roles](id);
    const channels = store("channels") && store("channels")[FUNCTIONS.channels](id);
    if (!guild || !roles || !channels) return undefined;
    const roleList = listOf(roles).map(r => plain(r));
    if (!roleList.some(r => r.id === id && typeof r.permissions === "string")) return undefined;   // @everyone
    const channelList = listOf(channels);   // empty: not loaded yet, or the server has none. The runtime waits a while.
    const me = store("members") && store("members")[FUNCTIONS.members](id);
    const count = store("counts") && store("counts").getMemberCount(id);
    const out = Object.assign(plain(guild), {
        id, data_mode: "full", roles: roleList,
        channels: channelList.map(c => {
            const channel = plain(c);
            channel.permission_overwrites = listOf(channel.permission_overwrites || {});
            return channel;
        }),
    });
    // Without the user's own roles nothing says what they may do.
    if (!me || !Array.isArray(me.roles)) return undefined;
    const { user_id, ...member } = plain(me);
    out.members = [Object.assign(member, { user_id })];
    if (typeof count === "number") out.member_count = count;
    return out;
}
