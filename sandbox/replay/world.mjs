// The made-up world: one account, a few users, servers, channels and messages. Everything here is
// invented; never paste anything recorded from a real account. The names are odd on purpose, so one
// search shows whether any of them got into a log.
export const EPOCH = 1420070400000n;
let count = 0n;
export const newId = (when = Date.now()) => String((BigInt(Math.floor(when)) - EPOCH << 22n) | (count++ & 0x3fffffn));

const user = (id, username, global_name) => ({ id, username, global_name, discriminator: "0", avatar: null, bot: false, public_flags: 0, flags: 0,
    avatar_decoration_data: null, primary_guild: null, clan: null, collectibles: null, display_name_styles: null });
const VIEW = 1n << 10n;
const EVERYONE = String((1n << 6n) | VIEW | (1n << 11n) | (1n << 14n) | (1n << 15n) | (1n << 16n) | (1n << 18n) | (1n << 26n) | (1n << 38n));

export function makeWorld({ members = 40 } = {}) {
    const day = 86400e3, start = Date.now() - 30 * day;
    const id = n => newId(start + n * 60e3);
    const me = { ...user(id(0), "quillbert.marsh", "Quillbert Marsh"), email: "quillbert@replay.invalid", verified: true, phone: null, mfa_enabled: false,
        nsfw_allowed: true, premium_type: 0, premium: false, purchased_flags: 0, desktop: true, mobile: false, bio: "", banner: null, accent_color: null, pronouns: "" };
    const friends = [user(id(1), "ottoline.fenwick", "Ottoline Fenwick"), user(id(2), "bramwell.thistle", "Bramwell Thistle")];
    const crowd = Array.from({ length: members }, (_, i) => user(id(10 + i), `madeup.member${i}`, `Madeup Member ${i}`));

    const guild = (n, name, owner, extraChannels = []) => {
        const gid = id(1000 * n);
        const role = (k, roleName, color, position) => ({ id: id(1000 * n + 100 + k), name: roleName, color, colors: { primary_color: color, secondary_color: null, tertiary_color: null },
            position, permissions: "0", hoist: k === 1, managed: false, mentionable: true, icon: null, unicode_emoji: null, flags: 0 });
        const roles = [{ ...role(0, "@everyone", 0, 0), id: gid, permissions: EVERYONE, mentionable: false, hoist: false }, role(1, "Lamplighters", 0xe91e63, 2), role(2, "Wayfarers", 0x2ecc71, 1)];
        const channel = (k, type, channelName, more = {}) => ({ id: id(1000 * n + 200 + k), type, name: channelName, position: k, parent_id: null, topic: null, nsfw: false,
            permission_overwrites: [], rate_limit_per_user: 0, last_message_id: null, flags: 0, ...more });
        const text = channel(0, 4, "Lantern rooms");
        const hidden = { permission_overwrites: [{ id: gid, type: 0, allow: "0", deny: String(VIEW) }] };
        const channels = [text, channel(1, 0, "lantern-hall", { parent_id: text.id }), channel(2, 0, "copper-attic", { parent_id: text.id }),
            channel(3, 0, "sealed-cellar", { parent_id: text.id, ...hidden }), channel(4, 2, "Echo Gallery", { bitrate: 64000, user_limit: 0, rtc_region: null }),
            ...extraChannels.map((c, i) => channel(10 + i, ...c))];
        const member = (u, i) => ({ user: u, user_id: u.id, nick: null, avatar: null, banner: null, roles: i === undefined ? [] : [roles[1 + i % 2].id], joined_at: new Date(start).toISOString(),
            premium_since: null, deaf: false, mute: false, pending: false, flags: 0, communication_disabled_until: null });
        const list = [member(me), member(friends[0], 0), member(friends[1], 1), ...crowd.map(member)];
        const properties = { id: gid, name, icon: null, banner: null, splash: null, discovery_splash: null, home_header: null, description: null, owner_id: owner.id, features: [],
            verification_level: 0, default_message_notifications: 1, explicit_content_filter: 0, mfa_level: 0, nsfw_level: 0, nsfw: false, premium_tier: 0, premium_progress_bar_enabled: false,
            preferred_locale: "en-US", afk_channel_id: null, afk_timeout: 300, system_channel_id: null, system_channel_flags: 0, rules_channel_id: null, public_updates_channel_id: null,
            safety_alerts_channel_id: null, vanity_url_code: null, application_id: null, max_members: 250000, max_stage_video_channel_users: 50, max_video_channel_users: 25,
            hub_type: null, latest_onboarding_question_id: null, incidents_data: null, owner_configured_content_level: null, clan: null, profile: null };
        return { id: gid, properties, channels, roles, members: list, threads: [], emojis: [], stickers: [], presences: [], voice_states: [], stage_instances: [], soundboard_sounds: [],
            guild_scheduled_events: [], activity_instances: [], embedded_activities: [], member_count: list.length, premium_subscription_count: 0, joined_at: new Date(start).toISOString(), large: false,
            lazy: true, unavailable: false, data_mode: "full", version: Date.now(), has_threads_subscription: false, application_command_counts: {} };
    };
    const guilds = [guild(1, "The Lantern Works (made up)", me), guild(2, "Harbour of Nowhere (made up)", friends[0])];
    const dm = { id: id(5000), type: 1, recipients: [friends[0]], recipient_ids: [friends[0].id], last_message_id: null, flags: 0, is_spam: false };

    const world = {
        me, friends, crowd, guilds, dms: [dm], messages: new Map(), commands: [],
        channel(name, g = 0) { return guilds[g].channels.find(c => c.name === name); },
        guildOf: channelId => guilds.find(g => g.channels.some(c => c.id === channelId)),
        findChannel: channelId => guilds.flatMap(g => g.channels).find(c => c.id === channelId) ?? world.dms.find(c => c.id === channelId),
        // A message in the store; it isn't sent to the client by this alone.
        addMessage(channelId, content, { author = friends[0], when = Date.now(), ...more } = {}) {
            const m = { id: newId(when), channel_id: channelId, author, content, type: 0, timestamp: new Date(when).toISOString(), edited_timestamp: null, tts: false,
                mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], pinned: false, flags: 0, ...more };
            if (!world.messages.has(channelId)) world.messages.set(channelId, []);
            world.messages.get(channelId).push(m);
            const c = world.findChannel(channelId);
            if (c) c.last_message_id = m.id;
            return m;
        },
        // Every made-up text a log must not hold.
        privateWords() {
            const people = [me, ...friends, ...crowd];
            const places = guilds.flatMap(g => [g.properties.name, ...g.channels.map(c => c.name), ...g.roles.slice(1).map(r => r.name)]);
            const texts = [...world.messages.values()].flat().map(m => m.content).filter(t => t.length > 5);
            return [...new Set([...people.flatMap(u => [u.username, u.global_name]), me.email, ...places, ...texts])];
        },
    };
    for (const [i, line] of ["The brass kettle sings at dawn", "Someone left a compass in the attic", "Seven paper boats, all of them blue"].entries())
        world.addMessage(world.channel("lantern-hall").id, line, { when: Date.now() - (3 - i) * 60e3, author: friends[i % 2] });
    world.addMessage(dm.id, "Bring the green umbrella", { when: Date.now() - 60e3 });
    return world;
}

const entries = list => ({ entries: list, partial: false, version: 1 });

// READY as a client of today's Discord gets it. initial: the guild that came as INITIAL_GUILD, whose
// channels READY then leaves out.
export function readyData(world, { initial, sessionId, resumeUrl }) {
    const { me, friends, crowd, guilds, dms } = world;
    return {
        v: 9, user: me, users: [...friends, ...crowd], session_id: sessionId, resume_gateway_url: resumeUrl, session_type: "normal", static_client_session_id: sessionId,
        auth_session_id_hash: "bWFkZS11cA==", analytics_token: "made-up", auth: {}, country_code: "SE", api_code_version: 1,
        guilds: guilds.map(({ members, presences, voice_states, ...g }) => g.id === initial ? { ...g, channels: [], threads: [], data_mode: "partial" } : g),
        merged_members: guilds.map(g => g.members.filter(m => m.user_id === me.id).map(({ user: _, ...m }) => m)),
        private_channels: dms.map(({ recipients, ...c }) => c),
        relationships: friends.map(f => ({ id: f.id, user_id: f.id, type: 1, nickname: null, since: new Date().toISOString(), user_ignored: false, is_spam_request: false })),
        game_relationships: [], read_state: entries([...guilds.flatMap(g => g.channels), ...dms].filter(c => c.last_message_id)
            .map(c => ({ id: c.id, last_message_id: c.last_message_id, mention_count: 0, flags: 0, last_viewed: 0, last_pin_timestamp: "1970-01-01T00:00:00+00:00" }))),
        user_guild_settings: entries([]), user_settings_proto: "", notification_settings: { flags: 0 }, notes: {}, consents: { personalization: { consented: false } },
        experiments: [], guild_experiments: [], apex_experiments: { assignments: {} }, connected_accounts: [], linked_users: [], guild_join_requests: [], pending_payments: [],
        tutorial: null, friend_suggestion_count: 0, explicit_content_scan_version: 0, authenticator_types: [],
        sessions: [{ session_id: sessionId, status: "online", client_info: { client: "desktop", os: "windows", version: 0 }, activities: [], active: true }],
        _trace: ["[\"made-up\"]"],
    };
}
export const supplementalData = world => ({
    guilds: world.guilds.map(g => ({ id: g.id, voice_states: [], embedded_activities: [], activity_instances: [] })),
    merged_members: world.guilds.map(() => []), merged_presences: { friends: world.friends.map(f => ({ user_id: f.id, status: "online", client_status: { desktop: "online" }, activities: [] })), guilds: world.guilds.map(() => []) },
    lazy_private_channels: [], disclose: [], game_invites: [],
});
