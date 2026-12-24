// The made-up account and everything it can see. Nobody here exists: names, ids and texts are invented.
// Users, servers, channels and roles have the same ids on every start (see README.md), messages are dated
// back from the start of the server.
import { createHash } from "node:crypto";
import { message } from "./proto.mjs";

const EPOCH = 1420070400000;
const DAY = 86400000;
/** An id of a given time, as Discord's are. */
export const idAt = (ms, n = 0) => String(BigInt(Math.floor(ms - EPOCH)) << 22n | BigInt(n & 0x3fffff));
export const timeOf = id => Number(BigInt(id) >> 22n) + EPOCH;
const iso = ms => new Date(ms).toISOString().replace("Z", "000+00:00");
const hash = s => createHash("md5").update(s).digest("hex");
const day = (y, m, d) => Date.UTC(y, m - 1, d, 12);

export const PERM = { VIEW: 1n << 10n, SEND: 1n << 11n };
const EVERYONE = "2248473465835073";    // what a new server gives @everyone
const MOD = "1099511627775";
const NAMES = ["Testy McTestface", "Pixel Pancake", "Captain Placeholder", "Lorem Ipsum", "Dolores Amet", "Null Pointer", "Segfault Sam",
    "Buffer Betty", "Mocky Mockingbird", "Stubby Stubson", "Foo Barrington", "Baz Quxley", "Sandbox Sandy", "Fixture Fred", "Dummy Dora",
    "Fake Fiona", "Example Ed", "Sample Sally", "Demo Dan", "Proto Paula", "Beta Bob", "Alpha Alice", "Gamma Gus", "Delta Dee", "Epsilon Eve",
    "Zeta Zack", "Theta Thea", "Kappa Kim", "Lambda Lou", "Sigma Sid", "Omega Olga", "Widget Wanda", "Gadget Greg", "Cache Cathy", "Queue Quinn",
    "Stack Stan", "Heap Heidi", "Loop Larry", "Regex Rita"];

export function makeUser(i, name, more = {}) {
    const username = name.toLowerCase().replace(/[^a-z]+/g, ".");
    return { id: idAt(day(2018, 1, 1) + i * 9.7 * DAY, i), username, global_name: name, discriminator: "0", avatar: i % 7 === 6 ? null : hash(`avatar ${i}`),
        avatar_decoration_data: null, banner: i % 4 === 0 ? hash(`banner ${i}`) : null, accent_color: 0x5865f2 + i * 4711, banner_color: null, bot: false, system: false,
        public_flags: i % 5 === 0 ? 64 : 0, flags: 0, primary_guild: null, clan: null, collectibles: null, display_name_styles: null, premium_type: i % 3 === 0 ? 2 : 0, ...more };
}

/** A copy of o without these fields. */
export const without = (o, ...names) => Object.fromEntries(Object.entries(o).filter(([k]) => !names.includes(k)));

/** A user as others see it. */
export const publicUser = ({ email, phone, mfa_enabled, verified, premium_type, ...u }) => u;

function overwrite(id, type, allow, deny) {
    return { id, type, allow: String(allow), deny: String(deny) };
}

export function settingsProto() {
    return message([
        [1, [[1, 14], [2, 0], [3, 30]]],
        [4, [[1, Buffer.alloc(256, 255)]]],      // every hint and "new" bubble was seen
        [11, [[1, [[1, "online"]]], [3, [[1, true]]]]],
        [12, [[1, [[1, "en-US"]]], [2, [[1, 0]]]]],
        [13, [[1, 1], [2, true]]],
    ]);
}

export class World {
    constructor(now = Date.now()) {
        this.now = now;
        this.count = 1;
        this.messages = new Map();
        this.settings = { 1: settingsProto(), 2: Buffer.alloc(0), 3: Buffer.alloc(0) };
        this.notes = {};
        this.saved = new Map();     // message id -> channel id
        this.reads = new Map();
        this.guildSettings = new Map();
        this.voice = [];
        this.ready = {};        // put over READY's own fields (POST /ready)
        this.me = makeUser(0, "Rig Tester", { email: "rig.tester@example.invalid", phone: null, verified: true, mfa_enabled: false, premium_type: 2, bio: "I am not real.",
            pronouns: "it/its", purchased_flags: 0, nsfw_allowed: true, age_verification_status: 2, has_bounced_email: false, premium: true, desktop: true, mobile: false });
        this.others = NAMES.map((n, i) => makeUser(i + 1, n));
        this.others[37].bot = true;
        this.others[37].public_flags = 65536;
        this.others[37].username = "loop.larry.bot";
        this.users = new Map([this.me, ...this.others].map(u => [u.id, u]));
        this.presences = new Map([this.me, ...this.others].map((u, i) => [u.id, this.#presence(u, i)]));
        this.guilds = [this.#playground(), this.#lounge(), this.#archive()];
        this.dms = this.#dms();
        this.relationships = [1, 2, 3, 4, 5, 8].map(i => this.relation(this.others[i], 1)).concat(this.relation(this.others[20], 3), this.relation(this.others[30], 2));
        this.#talk();
    }

    /** A new id for something that happens now. */
    id(ms = Date.now()) {
        return idAt(ms, this.count++);
    }

    relation(user, type) {
        return { id: user.id, type, nickname: null, user: publicUser(user), user_id: user.id, is_spam_request: false, stranger_request: false, user_ignored: false, since: iso(this.now - 90 * DAY), has_played_game: false };
    }

    #presence(user, i) {
        const status = i === 0 ? "online" : ["online", "idle", "dnd", "offline", "online"][i % 5];
        const activities = [];
        if (status !== "offline" && i) {
            if (i % 4 === 1) activities.push({ id: "custom", type: 4, name: "Custom Status", state: ["testing the tests", "out to lunch", "made of plastic"][i % 3], emoji: { name: "🧪" }, created_at: this.now - 3600000 });
            if (i % 6 === 2) activities.push({ id: hash(`game ${i}`).slice(0, 16), type: 0, name: "Pretend Quest", details: "Level 7", state: "In a party", created_at: this.now - 1800000, timestamps: { start: this.now - 1800000 }, application_id: idAt(day(2019, 1, 1), 1), party: { id: "party", size: [2, 4] }, flags: 0 });
            if (i % 6 === 4) activities.push({ id: "spotify:1", type: 2, name: "Spotify", details: "Song Without Notes", state: "The Placeholders", created_at: this.now - 60000, timestamps: { start: this.now - 60000, end: this.now + 180000 }, assets: { large_text: "Album of Nothing" }, sync_id: "0000000000000000000000", session_id: hash("s"), flags: 48, party: { id: `spotify:${user.id}` } });
        }
        return { user: { id: user.id }, status, client_status: status === "offline" ? {} : { [["desktop", "mobile", "web"][i % 3]]: status }, activities };
    }

    #guild(n, name, more) {
        const id = idAt(day(2020, n, 10), n);
        return { id, name, icon: hash(`guild ${n}`), description: null, splash: null, discovery_splash: null, home_header: null, banner: null, owner_id: this.me.id, application_id: null,
            region: "deprecated", afk_channel_id: null, afk_timeout: 300, system_channel_id: null, system_channel_flags: 0, widget_enabled: false, widget_channel_id: null, verification_level: 1,
            default_message_notifications: 1, mfa_level: 0, explicit_content_filter: 2, max_presences: null, max_members: 500000, max_stage_video_channel_users: 50, max_video_channel_users: 25,
            vanity_url_code: null, premium_tier: 2, premium_subscription_count: 7, premium_progress_bar_enabled: true, preferred_locale: "en-US", rules_channel_id: null, safety_alerts_channel_id: null,
            public_updates_channel_id: null, hub_type: null, latest_onboarding_question_id: null, nsfw: false, nsfw_level: 0, owner_configured_content_level: 0, incidents_data: null, inventory_settings: null,
            profile: null, moderator_reporting: null, premium_features: null, features: ["COMMUNITY", "NEWS", "ANIMATED_ICON", "ROLE_ICONS", "MEMBER_PROFILES"], emojis: [], stickers: [], roles: [], channels: [], threads: [], members: [], stage_instances: [], guild_scheduled_events: [], soundboard_sounds: [],
            joined_at: iso(day(2021, 1, 1)), version: this.now, ...more };
    }

    #role(guild, n, name, color, more = {}) {
        const role = { id: n ? idAt(timeOf(guild.id) + n * 60000, 100 + n) : guild.id, name, color, colors: { primary_color: color, secondary_color: more.second ?? null, tertiary_color: null }, permissions: EVERYONE, position: n, hoist: false,
            managed: false, mentionable: true, icon: null, unicode_emoji: null, flags: 0, description: null, ...more };
        delete role.second;
        guild.roles.push(role);
        return role;
    }

    #channel(guild, n, type, name, more = {}) {
        const channel = { id: idAt(timeOf(guild.id) + n * 3600000, 200 + n), type, name, position: n, parent_id: null, permission_overwrites: [], flags: 0, nsfw: false, topic: null,
            rate_limit_per_user: 0, last_message_id: null, ...type === 2 || type === 13 ? { bitrate: 64000, user_limit: 0, rtc_region: null } : {}, ...more };
        guild.channels.push(channel);
        return channel;
    }

    #member(guild, user, i, roles, more = {}) {
        const member = { user_id: user.id, nick: null, avatar: null, banner: null, bio: "", roles: roles.map(r => r.id), joined_at: iso(day(2021, 1, 1) + i * 5 * DAY), premium_since: i % 9 === 3 ? iso(this.now - 100 * DAY) : null,
            pending: false, deaf: false, mute: false, flags: 0, communication_disabled_until: null, avatar_decoration_data: null, collectibles: null, display_name_styles: null, ...more };
        guild.members.push(member);
        return member;
    }

    #playground() {
        const g = this.#guild(1, "Cinder Playground", { description: "A made-up server to test in" });
        this.#role(g, 0, "@everyone", 0);
        const bots = this.#role(g, 1, "Robots", 0x95a5a6, { hoist: true });
        const helper = this.#role(g, 2, "Helpers", 0x2ecc71, { hoist: true });
        const artist = this.#role(g, 3, "Artists", 0xe91e63, { second: 0xf1c40f });
        const mod = this.#role(g, 4, "Moderators", 0x3498db, { hoist: true, permissions: MOD });
        const admin = this.#role(g, 5, "Admins", 0xe74c3c, { hoist: true, permissions: "8" });
        g.emojis = ["cinderblob", "partyparrot", "thonk", "shipit"].map((name, i) => ({ id: idAt(day(2021, 2, 1 + i), i), name, roles: [], animated: i === 1, managed: false, require_colons: true, available: true }));
        g.stickers = [{ id: idAt(day(2021, 3, 1), 1), name: "Wave", tags: "wave", description: "a wave", type: 2, format_type: 1, guild_id: g.id, available: true }];
        const text = this.#channel(g, 1, 4, "Text Channels");
        const voice = this.#channel(g, 2, 4, "Voice Channels");
        const staff = this.#channel(g, 3, 4, "Staff");
        const c = this.channels = {};
        c.welcome = this.#channel(g, 4, 0, "welcome", { parent_id: text.id, topic: "Joins and boosts show up here" });
        c.news = this.#channel(g, 5, 5, "announcements", { parent_id: text.id });
        c.general = this.#channel(g, 6, 0, "general", { parent_id: text.id, topic: "Anything goes. **Nobody here is real.** <:thonk:" + g.emojis[2].id + ">" });
        c.showcase = this.#channel(g, 7, 0, "showcase", { parent_id: text.id, topic: "One message of every kind" });
        c.media = this.#channel(g, 8, 0, "media", { parent_id: text.id });
        c.slow = this.#channel(g, 9, 0, "slow-mode", { parent_id: text.id, rate_limit_per_user: 30 });
        c.nsfw = this.#channel(g, 10, 0, "age-gated", { parent_id: text.id, nsfw: true });
        c.empty = this.#channel(g, 11, 0, "empty", { parent_id: text.id });
        c.forum = this.#channel(g, 12, 15, "ideas", { parent_id: text.id, topic: "Post an idea", default_reaction_emoji: { emoji_id: null, emoji_name: "👍" }, default_sort_order: null, default_forum_layout: 1,
            available_tags: ["Bug", "Wish", "Done"].map((name, i) => ({ id: idAt(day(2021, 4, 1), i), name, moderated: false, emoji_id: null, emoji_name: ["🐛", "✨", "✅"][i] })) });
        c.voice = this.#channel(g, 13, 2, "Voice Lounge", { parent_id: voice.id });
        c.gaming = this.#channel(g, 14, 2, "Gaming", { parent_id: voice.id, user_limit: 5 });
        c.quiet = this.#channel(g, 15, 2, "Quiet Room", { parent_id: voice.id });
        c.stage = this.#channel(g, 16, 13, "Stage", { parent_id: voice.id });
        c.staff = this.#channel(g, 17, 0, "staff-only", { parent_id: staff.id, permission_overwrites: [overwrite(g.id, 0, 0, PERM.VIEW), overwrite(mod.id, 0, PERM.VIEW, 0)] });
        c.readonly = this.#channel(g, 18, 0, "read-only", { parent_id: staff.id, permission_overwrites: [overwrite(g.id, 0, 0, PERM.SEND)] });
        g.system_channel_id = c.welcome.id;
        g.rules_channel_id = g.public_updates_channel_id = c.readonly.id;
        this.#member(g, this.me, 0, [admin]);
        this.others.forEach((u, i) => {
            const roles = u.bot ? [bots] : i < 2 ? [admin] : i < 6 ? [mod] : i < 14 ? [helper] : i % 3 === 0 ? [artist] : [];
            if (i === 3) roles.push(artist);
            this.#member(g, u, i + 1, roles, i % 8 === 7 ? { nick: `${u.global_name.split(" ")[0]} (nick)` } : {});
        });
        const thread = (parent, n, name, owner, more = {}) => {
            const t = { id: idAt(this.now - n * 3 * 3600000, 300 + n), type: 11, name, guild_id: g.id, parent_id: parent.id, owner_id: owner.id, last_message_id: null, message_count: 3, member_count: 3, total_message_sent: 3, rate_limit_per_user: 0, flags: 0,
                thread_metadata: { archived: false, archive_timestamp: iso(this.now - n * 3 * 3600000), auto_archive_duration: 10080, locked: false, create_timestamp: iso(this.now - n * 3 * 3600000) },
                member: { id: undefined, user_id: this.me.id, flags: 1, muted: false, mute_config: null, join_timestamp: iso(this.now - DAY) }, member_ids_preview: [this.me.id, owner.id], ...more };
            t.member.id = t.id;
            g.threads.push(t);
            return t;
        };
        c.thread = thread(c.general, 1, "A thread about threads", this.others[1]);
        c.posts = ["Make the button rounder", "It crashes when I sneeze", "Dark mode for the dark mode", "Add a second cursor"].map((name, i) => thread(c.forum, 2 + i, name, this.others[i + 5], { applied_tags: [c.forum.available_tags[i % 3].id] }));
        for (const [i, channel] of [[1, c.voice], [2, c.voice], [3, c.voice], [6, c.gaming]]) this.#joins(g, channel, this.others[i], { self_mute: i === 2, self_deaf: i === 3, self_stream: i === 6 });
        return g;
    }

    #lounge() {
        const g = this.#guild(2, "Lorem Lounge", { owner_id: this.others[3].id, premium_tier: 0, premium_subscription_count: 0 });
        this.#role(g, 0, "@everyone", 0);
        const vip = this.#role(g, 1, "VIP", 0x9b59b6, { hoist: true });
        const text = this.#channel(g, 1, 4, "Lounge");
        const c = this.lounge = { chat: this.#channel(g, 2, 0, "lounge-chat", { parent_id: text.id }), random: this.#channel(g, 3, 0, "random", { parent_id: text.id }), voice: this.#channel(g, 4, 2, "Sofa", { parent_id: text.id }) };
        g.system_channel_id = c.chat.id;
        this.#member(g, this.me, 0, [vip]);
        this.others.slice(0, 18).forEach((u, i) => this.#member(g, u, i + 1, i % 4 === 0 ? [vip] : []));
        this.#joins(g, c.voice, this.others[9]);
        return g;
    }

    #archive() {
        const g = this.#guild(3, "Empty Archive", { owner_id: this.others[4].id, icon: null, features: [], premium_tier: 0, premium_subscription_count: 0 });
        this.#role(g, 0, "@everyone", 0);
        this.archive = { main: this.#channel(g, 1, 0, "main") };
        this.#member(g, this.me, 0, []);
        this.others.slice(3, 8).forEach((u, i) => this.#member(g, u, i + 1, []));
        return g;
    }

    #joins(guild, channel, user, more = {}) {
        this.voice.push(this.voiceState(guild.id, channel.id, user, more));
    }

    voiceState(guild, channel, user, more = {}) {
        return { guild_id: guild, channel_id: channel, user_id: user.id, session_id: hash(`voice ${user.id}`), deaf: false, mute: false, self_deaf: false, self_mute: false, self_video: false, suppress: false, request_to_speak_timestamp: null, ...more };
    }

    #dms() {
        const dm = (n, users, more = {}) => ({ id: idAt(day(2022, 1, n), n), type: users.length > 1 ? 3 : 1, recipients: users.map(publicUser), recipient_ids: users.map(u => u.id), last_message_id: null, flags: 0, is_spam: false, is_message_request: false, is_message_request_timestamp: null, safety_warnings: [], ...more });
        const o = this.others;
        return [dm(1, [o[1]]), dm(2, [o[2]]), dm(3, [o[4]]), dm(4, [o[3], o[5], o[8]], { name: "Group of Nobodies", icon: null, owner_id: o[3].id, blocked_user_warning_dismissed: false }), dm(5, [o[20]])];
    }

    /** A message as the server stores it; `more` overrides anything. */
    message(channel, author, content, more = {}, ms = Date.now()) {
        const guild = this.guildOf(channel.id);
        const ids = [...content.matchAll(/<@!?(\d+)>/g)].map(m => m[1]);
        return { id: this.id(ms), type: 0, channel_id: channel.id, author: publicUser(author), content, timestamp: iso(ms), edited_timestamp: null, tts: false, mention_everyone: /@(everyone|here)\b/.test(content),
            mentions: ids.flatMap(id => this.users.has(id) ? [publicUser(this.users.get(id))] : []), mention_roles: guild ? [...content.matchAll(/<@&(\d+)>/g)].map(m => m[1]) : [],
            attachments: [], embeds: [], components: [], pinned: false, flags: 0, ...more };
    }

    add(m) {
        const list = this.messages.get(m.channel_id) ?? [];
        this.messages.set(m.channel_id, list);
        list.push(m);
        const channel = this.channel(m.channel_id);
        if (channel) channel.last_message_id = m.id;
        return m;
    }

    channel(id) {
        for (const g of this.guilds) {
            const found = g.channels.find(c => c.id === id) ?? g.threads.find(c => c.id === id);
            if (found) return found;
        }
        return this.dms?.find(c => c.id === id);
    }

    guildOf(channel) {
        return this.guilds?.find(g => g.channels.some(c => c.id === channel) || g.threads.some(c => c.id === channel));
    }

    guild(id) {
        return this.guilds.find(g => g.id === id);
    }

    /** Whether a member may see a channel: only what this file's overwrites use. */
    sees(guild, channel, member) {
        if (guild.owner_id === member.user_id || guild.roles.some(r => member.roles.includes(r.id) && BigInt(r.permissions) & 8n)) return true;
        const o = channel.permission_overwrites ?? [];
        const allowed = o.some(x => (member.roles.includes(x.id) || x.id === member.user_id) && BigInt(x.allow) & PERM.VIEW);
        return allowed || !o.some(x => x.id === guild.id && BigInt(x.deny) & PERM.VIEW);
    }

    attachment(name, type, width, height, more = {}) {
        const id = this.id();
        const path = `attachments/1/${id}/${name}`;
        return { id, filename: name, size: 48213, url: `https://cdn.discordapp.com/${path}`, proxy_url: `https://media.discordapp.net/${path}`, content_type: type, ...width ? { width, height, placeholder: null, placeholder_version: 1 } : {}, flags: 0, ...more };
    }

    #talk() {
        const { others: o, channels: c, now, me } = this;
        const MIN = 60000;
        const say = (channel, author, ago, content, more) => this.add(this.message(channel, author, content, more, now - ago * MIN));
        const react = (list, burst = 0) => list.map(([emoji, count, mine = false]) => ({ emoji: typeof emoji === "string" ? { id: null, name: emoji } : { id: emoji.id, name: emoji.name, animated: emoji.animated }, count, count_details: { burst, normal: count - burst }, me: mine, me_burst: false, burst_colors: [] }));
        const reply = m => ({ type: 19, message_reference: { type: 0, channel_id: m.channel_id, message_id: m.id, guild_id: this.guildOf(m.channel_id)?.id }, referenced_message: m, mentions: [m.author] });
        const [blob, parrot, thonk] = this.guilds[0].emojis;

        for (const [i, u] of o.slice(0, 6).entries()) say(c.welcome, u, 5000 - i * 700, "", { type: 7 });
        say(c.welcome, o[2], 400, "", { type: 8 });
        say(c.welcome, o[1], 300, c.general.name, { type: 18, message_reference: { type: 0, channel_id: c.thread.id, guild_id: this.guilds[0].id } });

        say(c.news, o[0], 3000, "# Version 0.0.0\nNothing changed.\n## Fixed\n- nothing\n- nothing else\n### Known problems\n1. everything", { flags: 1, reactions: react([["🎉", 12], ["👀", 3, true]]) });
        say(c.news, o[0], 600, "@everyone the next version changes nothing as well");

        const lines = ["Has anyone tried turning it off and on again?", "I did, it is now off and on", "The tests pass on my machine", "That is because your machine is the test", "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.",
            "ok", "brb, compiling", `*slowly* closes **${"laptop"}**`, "I renamed everything to `foo`", "who took my semicolon", "found it;", "it was in the last place I looked, naturally", "why is there a duck in the server room", "🦆", "the duck is a *feature*", "does it scale?"];
        for (let i = 0; i < 140; i++) say(c.general, o[(i * 7 + (i >> 2)) % 9], 9000 - i * 60 - i % 3, lines[(i * 5 + (i >> 4)) % lines.length]);
        const first = say(c.general, o[1], 55, "Morning! What are we breaking today?", { reactions: react([["👍", 4, true], [thonk, 2]]) });
        say(c.general, o[2], 52, "The layout engine, I think", reply(first));
        say(c.general, o[2], 51, "or the build");
        say(c.general, o[4], 40, `<@${me.id}> could you have a look at <#${c.showcase.id}>?`);
        say(c.general, me, 38, "On it");
        say(c.general, o[9], 20, `Ask the <@&${this.guilds[0].roles[4].id}>, they know <:${blob.name}:${blob.id}>`);
        say(c.general, o[5], 12, "Hello from a person that does not exist");

        const s = (author, ago, text, more) => say(c.showcase, author, ago, text, more);
        s(o[1], 500, "**bold** *italic* __underline__ ~~strike~~ `inline code` ***all of it***\n> a quote\n> of two lines\n-# small print");
        s(o[1], 498, "```js\nconst answer = 42;\nfunction hello(name) {\n    return `Hello ${name}`; // a comment\n}\n```");
        s(o[2], 480, "Spoiler: ||the butler did it|| and ||`code` with **bold**||");
        s(o[2], 470, "- a list\n- with\n  - a nested item\n1. and\n2. numbers");
        s(o[3], 460, `Links: https://example.com/a/long/path?utm_source=test&id=1 and [a masked link](https://example.org/hidden) and <https://example.net/no-embed>`);
        const t = Math.floor(now / 1000);
        s(o[3], 455, `Times: <t:${t - 7200}:R> <t:${t}:F> <t:${t}:t> <t:${t}:D>`);
        s(o[4], 450, `<:${blob.name}:${blob.id}> <a:${parrot.name}:${parrot.id}> <:${thonk.name}:${thonk.id}>`);
        s(o[4], 449, "🎉🔥🧪");
        s(o[5], 440, `Mentions: <@${me.id}> <@${o[6].id}> <@&${this.guilds[0].roles[2].id}> <#${c.general.id}>`);
        s(o[5], 430, "Edited message", { edited_timestamp: iso(now - 420 * MIN) });
        const pic = s(o[6], 400, "One picture", { attachments: [this.attachment("holiday.png", "image/png", 800, 500)], reactions: react([["❤️", 5, true], ["😂", 1], [parrot, 3]]) });
        s(o[6], 395, "Three pictures", { attachments: [this.attachment("a.png", "image/png", 600, 600), this.attachment("b.png", "image/png", 600, 400), this.attachment("SPOILER_c.png", "image/png", 400, 600)] });
        s(o[7], 390, "", { attachments: [this.attachment("dance.gif", "image/gif", 320, 240)] });
        s(o[7], 380, "A file", { attachments: [this.attachment("notes.txt", "text/plain; charset=utf-8"), this.attachment("report.pdf", "application/pdf", 0, 0, { size: 1348213 })] });
        const proxied = name => `https://images-ext-1.discordapp.net/external/fake/https/example.com/${name}`;
        s(o[8], 370, "https://example.com/article", { embeds: [{ type: "article", url: "https://example.com/article", title: "Ten things that do not exist", description: "Number seven will surprise nobody.", color: 0xe67e22, provider: { name: "Example News" }, author: { name: "A. Uthor" }, thumbnail: { url: "https://example.com/thumb.png", proxy_url: proxied("thumb.png"), width: 320, height: 180 }, content_scan_version: 0 }] });
        s(o[37], 360, "", { embeds: [{ type: "rich", title: "Build finished", description: "Everything is **green**", color: 0x2ecc71, timestamp: iso(now - 360 * MIN), fields: [{ name: "Tests", value: "128", inline: true }, { name: "Failed", value: "0", inline: true }, { name: "Notes", value: "none" }], footer: { text: "Loop Larry" }, image: { url: "https://example.com/graph.png", proxy_url: proxied("graph.png"), width: 600, height: 200 }, content_scan_version: 0 }],
            components: [{ type: 1, id: 1, components: [{ type: 2, id: 2, style: 1, label: "Run again", custom_id: "again" }, { type: 2, id: 3, style: 4, label: "Delete all", custom_id: "delete" }, { type: 2, id: 4, style: 5, label: "Open", url: "https://example.com" }] }] });
        s(o[9], 350, "https://example.com/dance", { embeds: [{ type: "gifv", url: "https://example.com/dance", provider: { name: "Example" }, thumbnail: { url: "https://example.com/dance.png", proxy_url: proxied("dance.png"), width: 320, height: 240 }, video: { url: "https://example.com/dance.mp4", proxy_url: proxied("dance.mp4"), width: 320, height: 240 }, content_scan_version: 0 }] });
        s(o[10], 340, "A sticker", { sticker_items: [{ id: this.guilds[0].stickers[0].id, name: "Wave", format_type: 1 }] });
        s(o[11], 330, "", { poll: { question: { text: "Tabs or spaces?" }, answers: [{ answer_id: 1, poll_media: { text: "Tabs" } }, { answer_id: 2, poll_media: { text: "Spaces", emoji: { id: null, name: "🚀" } } }], expiry: iso(now + DAY), allow_multiselect: false, layout_type: 1, results: { is_finalized: false, answer_counts: [{ id: 1, count: 3, me_voted: false }, { id: 2, count: 4, me_voted: true }] } } });
        s(o[12], 320, "A reply to the picture", reply(pic));
        s(o[1], 310, "", { type: 6, message_reference: { type: 0, channel_id: c.showcase.id, message_id: pic.id, guild_id: this.guilds[0].id } });
        pic.pinned = true;
        s(o[13], 300, "", { message_reference: { type: 1, channel_id: c.general.id, message_id: first.id, guild_id: this.guilds[0].id }, flags: 1 << 14, message_snapshots: [{ message: { type: 0, content: "A forwarded message", timestamp: iso(now - DAY), edited_timestamp: null, flags: 0, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [] } }] });
        s(me, 60, "My own message, to edit or delete");
        s(me, 59, `And one that mentions <@${o[1].id}>`, { reactions: react([["✅", 2]]) });

        for (let i = 0; i < 12; i++) say(c.media, o[i % 5], 2000 - i * 90, i % 3 ? "" : `Picture ${i}`, { attachments: [i % 4 === 3 ? this.attachment(`loop-${i}.gif`, "image/gif", 320, 200) : this.attachment(`photo-${i}.png`, "image/png", 640, 300 + i * 40)] });
        say(c.slow, o[8], 90, "Take your time");
        say(c.nsfw, o[8], 90, "Nothing to see here, it is only for the gate");
        say(c.staff, o[2], 100, "Only moderators read this");
        say(c.readonly, o[0], 100, "1. Be fake\n2. Stay fake");
        for (const [i, text] of ["Threads are neat", "Are they?", "This one is"].entries()) say(c.thread, o[i + 1], 170 - i * 5, text);
        for (const [i, post] of c.posts.entries()) {
            const m = this.message(post, o[i + 5], `Here is my idea number ${i + 1}. It is a very good one.`, { attachments: i === 1 ? [this.attachment("proof.png", "image/png", 500, 300)] : [], reactions: react([["👍", 3 + i]]) }, timeOf(post.id));
            m.id = post.id;     // a forum post starts with a message that has the post's id
            this.add(m);
            say(post, o[i + 9], 100 - i, "I agree with this");
        }
        for (let i = 0; i < 30; i++) say(this.lounge.chat, o[(i * 3) % 11], 800 - i * 20, lines[(i * 3 + 2) % lines.length]);
        say(this.lounge.random, o[3], 200, "4, chosen by a fair dice roll");
        say(this.archive.main, o[4], 40000, "There is nothing here");
        for (const [i, dm] of this.dms.entries()) {
            const them = dm.recipient_ids.map(id => this.users.get(id));
            if (dm.type === 3) say(dm, them[0], 1500, "Group of Nobodies", { type: 4 });
            for (let k = 0; k < 8 - i; k++) say(dm, k % 3 === 1 ? me : them[k % them.length], 900 + i * 60 - k * 9, lines[(k * 5 + i) % lines.length]);
        }
        say(this.dms[0], o[1], 5, `Did you see the duck? https://discord.com/channels/${this.guilds[0].id}/${c.general.id}/${first.id}`);
        // everything read, except what somebody just said in a private conversation and one mention
        for (const channel of [...this.guilds.flatMap(g => [...g.channels, ...g.threads]), ...this.dms]) if (channel.last_message_id) this.reads.set(channel.id, { id: channel.id, last_message_id: channel.last_message_id, last_pin_timestamp: iso(0), mention_count: 0, flags: 1, last_viewed: 3000, read_state_type: 0 });
        const unread = this.messages.get(this.dms[0].id);
        Object.assign(this.reads.get(this.dms[0].id), { last_message_id: unread.at(-2).id, mention_count: 1 });
        Object.assign(this.reads.get(c.news.id), { last_message_id: this.messages.get(c.news.id)[0].id, mention_count: 1 });
        Object.assign(this.reads.get(this.lounge.random.id), { last_message_id: idAt(now - 300 * MIN) });
    }
}
