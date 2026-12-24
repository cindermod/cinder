// The made-up world: one account, people, servers, channels and messages. Everything here is
// invented; never paste anything recorded from a real account. The names are odd on purpose, so one
// search shows whether any of them got into a log.
import { picture } from "./pictures.mjs";
import { makeSettings } from "./proto.mjs";

export const EPOCH = 1420070400000n;
let count = 0n;
export const newId = (when = Date.now()) => String((BigInt(Math.floor(when)) - EPOCH << 22n) | (count++ & 0x3fffffn));
const day = 86400e3, minute = 60e3;

const user = (id, username, global_name, more = {}) => ({ id, username, global_name, discriminator: "0", avatar: null, bot: false, public_flags: 0, flags: 0,
    avatar_decoration_data: null, primary_guild: null, clan: null, collectibles: null, display_name_styles: null, ...more });

// Permission bits by name, as in Discord's documentation
export const PERMISSIONS = Object.fromEntries(["CREATE_INSTANT_INVITE", "KICK_MEMBERS", "BAN_MEMBERS", "ADMINISTRATOR", "MANAGE_CHANNELS", "MANAGE_GUILD", "ADD_REACTIONS", "VIEW_AUDIT_LOG",
    "PRIORITY_SPEAKER", "STREAM", "VIEW_CHANNEL", "SEND_MESSAGES", "SEND_TTS_MESSAGES", "MANAGE_MESSAGES", "EMBED_LINKS", "ATTACH_FILES", "READ_MESSAGE_HISTORY", "MENTION_EVERYONE",
    "USE_EXTERNAL_EMOJIS", "VIEW_GUILD_INSIGHTS", "CONNECT", "SPEAK", "MUTE_MEMBERS", "DEAFEN_MEMBERS", "MOVE_MEMBERS", "USE_VAD", "CHANGE_NICKNAME", "MANAGE_NICKNAMES", "MANAGE_ROLES",
    "MANAGE_WEBHOOKS", "MANAGE_GUILD_EXPRESSIONS", "USE_APPLICATION_COMMANDS", "REQUEST_TO_SPEAK", "MANAGE_EVENTS", "MANAGE_THREADS", "CREATE_PUBLIC_THREADS", "CREATE_PRIVATE_THREADS",
    "USE_EXTERNAL_STICKERS", "SEND_MESSAGES_IN_THREADS", "USE_EMBEDDED_ACTIVITIES", "MODERATE_MEMBERS", null, "USE_SOUNDBOARD", "CREATE_GUILD_EXPRESSIONS", "CREATE_EVENTS",
    "USE_EXTERNAL_SOUNDS", "SEND_VOICE_MESSAGES", null, null, "SEND_POLLS", "USE_EXTERNAL_APPS"].map((n, i) => [n, 1n << BigInt(i)]).filter(([n]) => n));
export const allow = (...names) => String(names.reduce((all, n) => { if (!PERMISSIONS[n]) throw new Error(`no permission ${n}`); return all | PERMISSIONS[n]; }, 0n));
const EVERYONE = ["CREATE_INSTANT_INVITE", "ADD_REACTIONS", "STREAM", "VIEW_CHANNEL", "SEND_MESSAGES", "EMBED_LINKS", "ATTACH_FILES", "READ_MESSAGE_HISTORY", "USE_EXTERNAL_EMOJIS", "CONNECT", "SPEAK", "USE_VAD",
    "CHANGE_NICKNAME", "USE_APPLICATION_COMMANDS", "CREATE_PUBLIC_THREADS", "USE_EXTERNAL_STICKERS", "SEND_MESSAGES_IN_THREADS", "USE_SOUNDBOARD", "SEND_VOICE_MESSAGES", "SEND_POLLS"];
const KEEPER = ["KICK_MEMBERS", "BAN_MEMBERS", "MANAGE_CHANNELS", "MANAGE_GUILD", "MANAGE_MESSAGES", "MENTION_EVERYONE", "MUTE_MEMBERS", "DEAFEN_MEMBERS", "MOVE_MEMBERS", "MANAGE_NICKNAMES",
    "MANAGE_ROLES", "MANAGE_GUILD_EXPRESSIONS", "MANAGE_THREADS", "MODERATE_MEMBERS", "VIEW_AUDIT_LOG", "CREATE_PRIVATE_THREADS"];

export const TYPE = { text: 0, dm: 1, voice: 2, group: 3, category: 4, news: 5, thread: 11, privateThread: 12, stage: 13, forum: 15 };

export function makeWorld({ members = 40 } = {}) {
    const start = Date.now() - 400 * day;
    const id = n => newId(start + n * minute);
    const pictures = new Map();   // hash of a picture -> its PNG; the rest are drawn from their address
    const avatar = name => { const hash = Buffer.from(name).toString("hex").padEnd(32, "0").slice(0, 32); return hash; };
    const person = (n, username, name, more) => user(id(n), username, name, { avatar: avatar(username), ...more });

    const me = { ...person(0, "quillbert.marsh", "Quillbert Marsh"), email: "quillbert@replay.invalid", verified: true, phone: null, mfa_enabled: false,
        nsfw_allowed: true, premium_type: 0, premium: false, purchased_flags: 0, desktop: true, mobile: false, bio: "Keeps the lamps lit.", banner: null, accent_color: null, pronouns: "he/him" };
    const friends = [person(1, "ottoline.fenwick", "Ottoline Fenwick"), person(2, "bramwell.thistle", "Bramwell Thistle"), person(3, "marigold.pike", "Marigold Pike"),
        person(4, "caspian.rook", "Caspian Rook"), person(5, "tansy.holloway", "Tansy Holloway"), person(6, "ignatius.plume", "Ignatius Plume")];
    // Known, but no friends: who asked me, whom I asked, whom I blocked, whom I ignore
    const strangers = { asks: person(7, "peregrine.dusk", "Peregrine Dusk"), asked: person(8, "wilhelmina.crane", "Wilhelmina Crane"), blocked: person(9, "grimsby.nettle", "Grimsby Nettle"), ignored: person(10, "ambrose.fogg", "Ambrose Fogg") };
    const bot = user(id(11), "clockwork.owl", "Clockwork Owl", { bot: true, discriminator: "4207", public_flags: 1 << 16, avatar: avatar("clockwork.owl") });
    const crowd = Array.from({ length: members }, (_, i) => user(id(20 + i), `madeup.member${i}`, `Madeup Member ${i}`, i % 3 ? { avatar: avatar(`m${i}`) } : {}));
    const known = [...friends, ...Object.values(strangers)];
    const everybody = [me, ...known, bot, ...crowd];

    // status of everybody; anyone not here is offline
    const statuses = new Map([[friends[0].id, "online"], [friends[1].id, "idle"], [friends[2].id, "dnd"], [friends[3].id, "online"], [strangers.blocked.id, "online"], [strangers.ignored.id, "idle"], [bot.id, "online"],
        ...crowd.map((u, i) => [u.id, ["online", "idle", "dnd", "offline"][i % 4]])]);
    const activities = new Map([
        [friends[0].id, [{ id: "custom", type: 4, name: "Custom Status", state: "polishing the big lens", created_at: Date.now(), emoji: { name: "\u{1F506}" } }]],
        [friends[1].id, [{ id: "a1", type: 0, name: "Paper Boat Simulator (made up)", details: "Folding", state: "Pond 3", created_at: Date.now(), timestamps: { start: Date.now() - 25 * minute } }]],
        [friends[3].id, [{ id: "spotify:1", type: 2, name: "Spotify", details: "Lanterns in the Rain (made up)", state: "The Brass Kettles", flags: 48, sync_id: "0000000000000000000001", session_id: "made-up", created_at: Date.now(),
            party: { id: `spotify:${friends[3].id}` }, timestamps: { start: Date.now() - minute, end: Date.now() + 3 * minute }, assets: { large_image: "spotify:ab67616d0000b273made0up", large_text: "Night Shift" } }]]]);
    const devices = ["desktop", "mobile", "web"];
    const presenceOf = u => { const status = statuses.get(u.id) ?? "offline", i = everybody.indexOf(u); return { user: { id: u.id }, user_id: u.id, status, client_status: status === "offline" ? {} : { [devices[i % 3]]: status }, activities: activities.get(u.id) ?? [] }; };

    const joined = new Date(start).toISOString();
    // One server. owner: a user; people: who is in it; channels: [name, type, { parent: name of the category, hidden, ... }]
    const guild = (n, name, owner, { people, channels: list, roles: moreRoles = [], myRoles = [], features = [], emojis = [], stickers = [], description = null, extra = {} }) => {
        const gid = id(1000 * n);
        const role = (k, roleName, color, more = {}) => ({ id: id(1000 * n + 100 + k), name: roleName, color, colors: { primary_color: color, secondary_color: null, tertiary_color: null },
            position: 0, permissions: "0", hoist: false, managed: false, mentionable: true, icon: null, unicode_emoji: null, flags: 0, ...more });
        // Highest first, as they are written here
        const named = [role(0, "Keepers", 0xf1c40f, { hoist: true, permissions: allow(...EVERYONE, ...KEEPER) }), role(1, "Lamplighters", 0xe91e63, { hoist: true, unicode_emoji: "\u{1F3EE}" }), role(2, "Wayfarers", 0x2ecc71),
            role(3, "Tide Readers", 0x3498db), ...moreRoles.map((r, i) => role(10 + i, ...r))];
        named.forEach((r, i) => { r.position = named.length - i; });
        const everyone = { ...role(90, "@everyone", 0), id: gid, permissions: allow(...EVERYONE), mentionable: false };
        const roles = [everyone, ...named], roleId = r => named.find(x => x.name === r).id;

        const channels = [];
        for (const [k, [channelName, type, { parent, hidden, ...more } = {}]] of list.entries()) {
            const voice = type === TYPE.voice || type === TYPE.stage;
            channels.push({ id: id(1000 * n + 200 + k), type, name: channelName, position: k, parent_id: parent ? channels.find(c => c.name === parent).id : null, topic: null, nsfw: false,
                permission_overwrites: hidden ? [{ id: gid, type: 0, allow: "0", deny: allow("VIEW_CHANNEL") }] : [], rate_limit_per_user: 0, last_message_id: null, flags: 0, icon_emoji: null, theme_color: null,
                ...(voice ? { bitrate: 64000, user_limit: 0, rtc_region: null, video_quality_mode: 1 } : {}),
                ...(type === TYPE.forum ? { available_tags: [], default_reaction_emoji: null, default_sort_order: null, default_forum_layout: 0, default_thread_rate_limit_per_user: 0, template: "" } : {}), ...more });
        }
        const member = (u, i) => ({ user: u, user_id: u.id, nick: null, avatar: null, banner: null, bio: "", roles: [], joined_at: new Date(start + i * 3 * day).toISOString(),
            premium_since: null, deaf: false, mute: false, pending: false, flags: 0, communication_disabled_until: null, unusual_dm_activity_until: null });
        const everyMember = people.map(member);
        for (const [i, m] of everyMember.entries()) {
            const at = crowd.indexOf(m.user);
            if (m.user === me) m.roles = myRoles.map(roleId);
            else if (friends.includes(m.user)) m.roles = [roleId(["Lamplighters", "Wayfarers", "Tide Readers"][i % 3])];
            else if (at >= 0 && at % 4 !== 3) m.roles = [roleId(["Lamplighters", "Wayfarers", "Tide Readers"][at % 4])];
        }
        const properties = { id: gid, name, icon: avatar(name), banner: null, splash: null, discovery_splash: null, home_header: null, description, owner_id: owner.id, features,
            verification_level: 0, default_message_notifications: 1, explicit_content_filter: 0, mfa_level: 0, nsfw_level: 0, nsfw: false, premium_tier: 0, premium_progress_bar_enabled: false,
            preferred_locale: "en-US", afk_channel_id: null, afk_timeout: 300, system_channel_id: null, system_channel_flags: 0, rules_channel_id: null, public_updates_channel_id: null,
            safety_alerts_channel_id: null, vanity_url_code: null, application_id: null, max_members: 250000, max_stage_video_channel_users: 50, max_video_channel_users: 25,
            hub_type: null, latest_onboarding_question_id: null, incidents_data: null, owner_configured_content_level: 0, clan: null, profile: null };
        return { id: gid, properties, channels, roles, members: everyMember, threads: [],
            emojis: emojis.map((e, i) => ({ id: id(1000 * n + 400 + i), name: e, roles: [], require_colons: true, managed: false, animated: false, available: true })),
            stickers: stickers.map((s, i) => ({ id: id(1000 * n + 450 + i), name: s, tags: "star", type: 2, format_type: 1, description: "", guild_id: gid, available: true })),
            voice_states: [], stage_instances: [], soundboard_sounds: [], guild_scheduled_events: [], activity_instances: [], embedded_activities: [], member_count: everyMember.length,
            premium_subscription_count: 0, joined_at: joined, large: false, lazy: true, unavailable: false, data_mode: "full", version: Date.now(), has_threads_subscription: false, application_command_counts: {}, ...extra };
    };

    const { text, voice, category, news, forum, stage } = TYPE;
    const works = guild(1, "The Lantern Works (made up)", friends[0], {
        people: [me, ...friends, strangers.blocked, strangers.ignored, bot, ...crowd], myRoles: ["Keepers"], description: "A made-up server with a bit of everything",
        features: ["COMMUNITY", "NEWS", "ANIMATED_ICON"], emojis: ["lantern", "copper_kettle", "paper_boat"], stickers: ["Glowing Moth", "Tired Kettle"],
        roles: [["Bot Shelf", 0x95a5a6, { managed: true, mentionable: false }], ["No Colour", 0]],
        channels: [["Lantern rooms", category], ["lantern-hall", text, { parent: "Lantern rooms", topic: "Where the lamps are. Rules: https://example.com/lamps" }], ["copper-attic", text, { parent: "Lantern rooms" }],
            ["sealed-cellar", text, { parent: "Lantern rooms", hidden: true }], ["Workshops", category], ["bell-tower", news, { parent: "Workshops" }],
            ["tinker-forum", forum, { parent: "Workshops", topic: "One post per contraption", available_tags: [{ id: id(1900), name: "Broken", moderated: false, emoji_id: null, emoji_name: "\u{1F527}" }, { id: id(1901), name: "Fixed", moderated: false, emoji_id: null, emoji_name: "✅" }] }],
            ["slow-canal", text, { parent: "Workshops", rate_limit_per_user: 30 }], ["ink-room", text, { parent: "Workshops", nsfw: true }],
            ["Voices", category], ["Echo Gallery", voice, { parent: "Voices" }], ["Whisper Nook", voice, { parent: "Voices", user_limit: 2 }], ["Locked Belfry", voice, { parent: "Voices", hidden: true }], ["Moon Stage", stage, { parent: "Voices" }]],
    });
    const harbour = guild(2, "Harbour of Nowhere (made up)", me, { people: [me, ...friends.slice(0, 4), ...crowd.slice(0, 12)], emojis: ["anchor_knot"], stickers: ["Sleepy Gull"],
        channels: [["Quayside", category], ["driftwood", text, { parent: "Quayside" }], ["tide-tables", text, { parent: "Quayside" }], ["Foghorn", voice, { parent: "Quayside" }]] });
    const library = guild(3, "The Moth Library (made up)", friends[2], { people: [me, friends[1], friends[2], friends[4], ...crowd.slice(5, 15)],
        channels: [["Shelves", category], ["whispering-stacks", text, { parent: "Shelves" }], ["returned-books", text, { parent: "Shelves" }], ["staff-ladder", text, { parent: "Shelves", hidden: true }]] });
    const bakery = guild(4, "Cloud Bakery (made up)", friends[3], { people: [me, friends[3], friends[5], ...crowd.slice(10, 20)], channels: [["crumbs", text], ["Oven", voice]] });
    const guilds = [works, harbour, library, bakery];

    const dm = (n, people, more = {}) => ({ id: id(9000 + n), type: people.length > 1 ? TYPE.group : TYPE.dm, recipients: people, recipient_ids: people.map(p => p.id), last_message_id: null, flags: 0, is_spam: false, ...more });
    const dms = [dm(0, [friends[0]]), dm(1, [friends[1]]), dm(2, [friends[2]]), dm(3, [friends[0], friends[1], friends[3]], { name: "Umbrella committee", icon: null, owner_id: me.id, nicks: [] }), dm(4, [strangers.ignored])];

    const threads = () => guilds.flatMap(g => g.threads);
    const world = {
        me, friends, strangers, bot, crowd, everybody, guilds, dms, messages: new Map(), commands: [], pictures, statuses, activities, presenceOf,
        reads: new Map(),      // channel id -> { last_message_id, mention_count }; without an entry a channel is read
        notes: new Map([[friends[1].id, "owes me a compass"]]),
        files: new Map(),      // address (host + path) -> { type, body }: what the CDN hands out besides drawn pictures
        folders: [{ guilds: [works.id] }, { id: 271828, name: "Quiet places", color: 0x9b59b6, guilds: [harbour.id, library.id] }, { guilds: [bakery.id] }],
        settings: null,        // the synced settings (proto.mjs); made from folders at the first READY
        relationships: [...friends.map(u => ({ user: u, type: 1 })), { user: strangers.asks, type: 3 }, { user: strangers.asked, type: 4 }, { user: strangers.blocked, type: 2 }, { user: strangers.ignored, type: 0, user_ignored: true }],
        guild: name => guilds.find(g => g.id === name || g.properties.name === name || g.properties.name.includes(name)),
        channel(name, g) { return (g === undefined ? guilds : [guilds[g]]).flatMap(x => [...x.channels, ...x.threads]).find(c => c.name === name); },
        guildOf: channelId => guilds.find(g => g.channels.some(c => c.id === channelId) || g.threads.some(c => c.id === channelId)),
        findChannel: channelId => guilds.flatMap(g => g.channels).find(c => c.id === channelId) ?? threads().find(c => c.id === channelId) ?? world.dms.find(c => c.id === channelId),
        // A user by id, user name, display name or a piece of it.
        user(who) {
            if (who?.id) return who;
            const u = everybody.find(x => x.id === who || x.username === who || x.global_name === who) ?? everybody.find(x => x.global_name.toLowerCase().includes(String(who).toLowerCase()));
            if (!u) throw new Error(`nobody is called ${who}`);
            return u;
        },
        memberOf: (g, u) => g?.members.find(m => m.user_id === u.id),
        message: messageId => [...world.messages.values()].flat().find(m => m.id === messageId),
        // A message in the store; it isn't sent to the client by this alone.
        addMessage(channelId, content, { author = friends[0], when = Date.now(), ...more } = {}) {
            const mentioned = [...new Set([...content.matchAll(/<@!?(\d+)>/g)].map(m => m[1]))].map(x => everybody.find(u => u.id === x)).filter(Boolean);
            const m = { id: newId(when), channel_id: channelId, author, content, type: 0, timestamp: new Date(when).toISOString(), edited_timestamp: null, tts: false,
                mention_everyone: /@everyone|@here/.test(content), mentions: mentioned, mention_roles: [...content.matchAll(/<@&(\d+)>/g)].map(x => x[1]), attachments: [], embeds: [], components: [], pinned: false, flags: 0, ...more };
            if (!world.messages.has(channelId)) world.messages.set(channelId, []);
            world.messages.get(channelId).push(m);
            const c = world.findChannel(channelId);
            if (c) c.last_message_id = m.id;
            // A thread counts its messages, a post of a forum without its first one.
            if (c?.thread_metadata && m.id !== c.id) { c.message_count++; c.total_message_sent++; }
            return m;
        },
        // A thread, or a post in a forum: the channel, with its first message in it.
        addThread(parentId, name, content, { author = friends[0], when = Date.now(), tags = [], from, ...more } = {}) {
            const g = world.guildOf(parentId), parent = world.findChannel(parentId);
            const thread = { id: from?.id ?? newId(when), type: TYPE.thread, name, guild_id: g.id, parent_id: parentId, owner_id: author.id, last_message_id: null, message_count: 0, member_count: 1, total_message_sent: 0,
                rate_limit_per_user: 0, flags: 0, applied_tags: tags, member_ids_preview: [author.id],
                thread_metadata: { archived: false, archive_timestamp: new Date(when).toISOString(), auto_archive_duration: 4320, locked: false, create_timestamp: new Date(when).toISOString() }, ...more };
            g.threads.push(thread);
            if (from) { from.flags |= 32; from.thread = thread; }
            if (content !== undefined) world.addMessage(thread.id, content, { author, when, ...(parent.type === TYPE.forum ? { id: thread.id } : {}) });
            return thread;
        },
        // A file the CDN has, as an attachment of a message. data: a Buffer, or nothing for a drawn picture.
        attachment(filename, { data, type = "image/png", width = 480, height = 320, ...more } = {}) {
            const drawn = !data, fileId = newId(), where = `/attachments/${works.channels[1].id}/${fileId}/${filename}`;
            data ??= picture(filename + fileId, width, height);
            for (const host of ["cdn.discordapp.com", "media.discordapp.net"]) world.files.set(host + where, { type, body: data });
            return { id: fileId, filename, size: data.length, url: `https://cdn.discordapp.com${where}`, proxy_url: `https://media.discordapp.net${where}`, content_type: type, spoiler: filename.startsWith("SPOILER_"),
                ...(drawn || type.startsWith("image/") ? { width, height } : {}), ...more };
        },
        settingsProto() { return world.settings ??= makeSettings({ folders: world.folders }); },
        // Every made-up text a log must not hold.
        privateWords() {
            const places = guilds.flatMap(g => [g.properties.name, ...g.channels.map(c => c.name), ...g.threads.map(c => c.name), ...g.roles.slice(1).map(r => r.name)]);
            const texts = [...world.messages.values()].flat().map(m => m.content).filter(t => t.length > 5);
            return [...new Set([...everybody.flatMap(u => [u.username, u.global_name]), me.email, ...places, ...texts])];
        },
    };
    fill(world);
    return world;
}

// What was said before the client starts.
function fill(world) {
    const { friends, strangers, bot, crowd, me, guilds: [works] } = world, now = Date.now(), at = name => world.channel(name).id, hall = at("lantern-hall");
    const [lantern, kettle] = works.emojis, lamplighters = works.roles.find(r => r.name === "Lamplighters");
    let when = now - 3 * day;
    const say = (channel, content, more) => world.addMessage(channel, content, { when: when += 7 * minute, ...more });
    const react = (m, ...list) => { m.reactions = list.map(([emoji, n, mine = false]) => ({ emoji: typeof emoji === "string" ? { id: null, name: emoji } : { id: emoji.id, name: emoji.name }, count: n, count_details: { burst: 0, normal: n }, burst_colors: [], me_burst: false, me: mine, burst_me: false, burst_count: 0 })); return m; };

    // lantern-hall: one of everything
    say(hall, "", { type: 7, author: crowd[0] });   // "has joined"
    say(hall, "# A heading\nSome **bold**, *slanted*, __underlined__ and ~~struck~~ words, `a bit of code` and a ||hidden word||.\n> quoted\n- one\n- two");
    say(hall, "```js\nconst lamp = { lit: true };   // a block of code\nfor (const l of [lamp]) console.log(l.lit);\n```", { author: friends[1] });
    const asked = say(hall, `Has anybody seen <@${me.id}>? <@&${lamplighters.id}> meet in <#${at("copper-attic")}> <t:${Math.floor(now / 1000) + 3600}:R>`, { author: friends[2] });
    say(hall, "Here I am", { author: me, type: 19, message_reference: { type: 0, message_id: asked.id, channel_id: hall, guild_id: works.id }, referenced_message: asked });
    react(say(hall, "Pictures of the new lens", { author: friends[3], attachments: [world.attachment("lens.png"), world.attachment("lens-back.png", { width: 300, height: 400 })] }), ["\u{1F44D}", 3], [lantern, 2, true]);
    say(hall, `<:${lantern.name}:${lantern.id}> <:${kettle.name}:${kettle.id}> \u{1F989}`, { author: friends[4] });
    say(hall, "", { author: friends[1], sticker_items: [{ id: works.stickers[0].id, name: works.stickers[0].name, format_type: 1 }] });
    say(hall, "The plan is in here", { author: friends[5], attachments: [world.attachment("plan.txt", { type: "text/plain; charset=utf-8", data: Buffer.from("1. Fill the lamps\n2. Light the lamps\n3. Sleep\n") })] });
    say(hall, "https://example.com/moths", { author: friends[0], embeds: [{ type: "rich", title: "On moths and lamps", description: "A made-up article with **bold** words and [a link](https://example.com/more).", url: "https://example.com/moths", color: 0xe67e22,
        author: { name: "The Moth Library" }, footer: { text: "Made up" }, fields: [{ name: "Moths", value: "many", inline: true }, { name: "Lamps", value: "one", inline: true }] }] });
    say(hall, "Good evening. Lamps lit: **12**", { author: bot, type: 20, application_id: bot.id, components: [{ type: 1, id: 1, components: [{ type: 2, id: 2, style: 1, label: "Light one more", custom_id: "light" }, { type: 2, id: 3, style: 5, label: "Read more", url: "https://example.com/lamps" }] }] });
    say(hall, "You can't see this unless you unblock me", { author: strangers.blocked });
    say(hall, "I was edited", { author: friends[2], edited_timestamp: new Date(now - day).toISOString() });
    world.addThread(hall, "Which oil burns best?", undefined, { from: say(hall, "Which oil burns best?", { author: friends[3] }) });
    const thread = world.channel("Which oil burns best?").id;
    for (const [i, line] of ["Whale? Never.", "Rapeseed, slowly", "Whatever the bakery has left"].entries()) say(thread, line, { author: friends[i] });
    for (const [i, line] of ["The brass kettle sings at dawn", "Someone left a compass in the attic", "Seven paper boats, all of them blue"].entries())
        world.addMessage(hall, line, { when: now - (3 - i) * minute, author: friends[i % 2] });

    // copper-attic: long, to scroll, search and jump in
    for (let i = 0; i < 240; i++) world.addMessage(at("copper-attic"), `Attic note ${i}: ${["a crate of wicks", "two hinges", "a map without a key", "dust, mostly"][i % 4]}`, { when: now - (300 - i) * 11 * minute, author: [...friends, ...crowd][(i >> 1) % 12] });
    say(at("sealed-cellar"), "Nobody comes down here", { author: friends[0] });
    say(at("bell-tower"), "The bells are rung at noon", { author: friends[0] });
    const news = say(at("bell-tower"), `<@${me.id}> the rope is new`, { author: friends[0] });
    say(at("ink-room"), "Adults only: tax forms", { author: friends[1] });
    say(at("slow-canal"), "One word per half minute", { author: friends[4] });
    const [broken, fixed] = world.channel("tinker-forum").available_tags;
    for (const [i, [name, line, tag]] of [["A door that hums", "It hums in E flat", broken], ["Clock runs backwards", "Useful on Mondays", fixed], ["Umbrella with a window", "For looking up", broken]].entries())
        world.addThread(at("tinker-forum"), name, line, { author: friends[i], when: now - (i + 1) * day, tags: [tag.id] });
    for (const g of world.guilds.slice(1)) for (const c of g.channels.filter(c => c.type === TYPE.text)) for (let i = 0; i < 5; i++)
        world.addMessage(c.id, ["The ferry is late", "It always is", "Bring bread", "And a rope", "Good night"][i], { when: now - (6 - i) * 40 * minute, author: g.members[1 + i % 3].user });
    for (const [i, line] of ["Bring the green umbrella", "The one with the parrot"].entries()) world.addMessage(world.dms[0].id, line, { when: now - (2 - i) * minute });
    world.addMessage(world.dms[1].id, "Your compass points at the bakery", { when: now - day, author: friends[1] });
    world.addMessage(world.dms[2].id, "Tea on Thursday?", { when: now - 2 * day, author: friends[2] });
    world.addMessage(world.dms[3].id, "Motion: more umbrellas", { when: now - 5 * minute, author: friends[3] });
    world.addMessage(world.dms[3].id, "Seconded", { when: now - 4 * minute, author: me });
    world.addMessage(world.dms[4].id, "Fog again", { when: now - 9 * day, author: strangers.ignored });

    // Unread: a mention in bell-tower, a channel in another server, two messages in a DM
    const unread = (channelId, back, mentions) => { const list = world.messages.get(channelId); world.reads.set(channelId, { last_message_id: list.at(-1 - back)?.id ?? "0", mention_count: mentions }); };
    unread(news.channel_id, 1, 1);
    unread(at("driftwood"), 3, 0);
    unread(world.dms[0].id, 2, 2);

    const gallery = at("Echo Gallery");
    works.voice_states = [[friends[0], {}], [friends[3], { self_mute: true }], [crowd[1], { self_mute: true, self_deaf: true }], [crowd[4], { self_stream: true }]].map(([u, more]) => voiceState(u, gallery, more));
}

export const voiceState = (u, channel_id, more = {}) => ({ user_id: u.id, channel_id, session_id: `made-up-${u.id}`, deaf: false, mute: false, self_deaf: false, self_mute: false, self_video: false, self_stream: false, suppress: false, request_to_speak_timestamp: null, ...more });

const entries = list => ({ entries: list, partial: false, version: 1 });

// READY as a client of today's Discord gets it. initial: the guild that came as INITIAL_GUILD, whose
// channels READY then leaves out.
export function readyData(world, { initial, sessionId, resumeUrl }) {
    const { me, guilds, dms, everybody } = world;
    return {
        v: 9, user: me, users: everybody.filter(u => u !== me), session_id: sessionId, resume_gateway_url: resumeUrl, session_type: "normal", static_client_session_id: sessionId,
        auth_session_id_hash: "bWFkZS11cA==", analytics_token: "made-up", auth: {}, country_code: "SE", api_code_version: 1,
        guilds: guilds.map(({ members, voice_states, ...g }) => g.id === initial ? { ...g, channels: [], threads: [], data_mode: "partial" } : g),
        merged_members: guilds.map(g => g.members.filter(m => m.user_id === me.id).map(({ user: _, ...m }) => m)),
        private_channels: dms.map(({ recipients, ...c }) => c),
        relationships: world.relationships.map(({ user: u, ...r }) => ({ id: u.id, user_id: u.id, nickname: null, since: new Date().toISOString(), user_ignored: false, is_spam_request: false, ...r })),
        game_relationships: [], read_state: entries([...guilds.flatMap(g => [...g.channels, ...g.threads]), ...dms].filter(c => c.last_message_id)
            .map(c => ({ id: c.id, last_message_id: c.last_message_id, mention_count: 0, flags: 0, last_viewed: 0, last_pin_timestamp: "1970-01-01T00:00:00+00:00", ...world.reads.get(c.id) }))),
        user_guild_settings: entries([]), user_settings_proto: world.settingsProto().toString("base64"), notification_settings: { flags: 0 }, notes: Object.fromEntries(world.notes), consents: { personalization: { consented: false } },
        experiments: [], guild_experiments: [], apex_experiments: { assignments: {} }, connected_accounts: [], linked_users: [], guild_join_requests: [], pending_payments: [],
        tutorial: null, friend_suggestion_count: 0, explicit_content_scan_version: 0, authenticator_types: [],
        sessions: [{ session_id: sessionId, status: "online", client_info: { client: "desktop", os: "windows", version: 0 }, activities: [], active: true }],
        _trace: ["[\"made-up\"]"],
    };
}
export const supplementalData = world => ({
    guilds: world.guilds.map(g => ({ id: g.id, voice_states: g.voice_states, embedded_activities: [], activity_instances: [] })),
    // The members the client may need at once: friends, and who is in a voice channel
    merged_members: world.guilds.map(g => g.members.filter(m => world.friends.includes(m.user) || g.voice_states.some(v => v.user_id === m.user_id)).map(({ user: _, ...m }) => m)),
    merged_presences: { friends: world.friends.map(world.presenceOf).filter(p => p.status !== "offline").map(({ user: _, ...p }) => p),
        guilds: world.guilds.map(g => g.members.filter(m => g.voice_states.some(v => v.user_id === m.user_id)).map(m => world.presenceOf(m.user)).filter(p => p.status !== "offline").map(({ user: _, ...p }) => p)) },
    lazy_private_channels: [], disclose: [], game_invites: [],
});

// The member list at the side, as the gateway describes it: the hoisted roles from the top, then the
// others who are online, then who is offline. Returns [{ group } | { member }] and the groups.
export function memberList(world, g) {
    const hoisted = g.roles.filter(r => r.hoist).sort((a, b) => b.position - a.position), groups = new Map([...hoisted.map(r => r.id), "online", "offline"].map(x => [x, []]));
    for (const m of g.members) {
        const online = (world.statuses.get(m.user_id) ?? (m.user === world.me ? "online" : "offline")) !== "offline";
        groups.get(online ? hoisted.find(r => m.roles.includes(r.id))?.id ?? "online" : "offline").push(m);
    }
    const name = m => (m.nick ?? m.user.global_name).toLowerCase(), items = [], counts = [];
    for (const [id, list] of groups) {
        if (!list.length) continue;
        counts.push({ id, count: list.length });
        items.push({ group: { id, count: list.length } }, ...list.sort((a, b) => name(a) < name(b) ? -1 : 1).map(m => ({ member: { ...m, presence: { ...world.presenceOf(m.user), ...(m.user === world.me ? { status: "online", client_status: { desktop: "online" } } : {}) } } })));
    }
    return { items, groups: counts, online: g.members.filter(m => (world.statuses.get(m.user_id) ?? "offline") !== "offline" || m.user === world.me).length };
}
