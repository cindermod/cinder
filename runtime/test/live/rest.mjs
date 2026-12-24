// The REST routes the client asks for, over the made-up world. An unknown route is a 404 and lands in the
// list of missing ones, so what the client lacks can be read there.
import { idAt, publicUser, timeOf, without } from "./data.mjs";
import { merge } from "./proto.mjs";

export const TOKEN = "fake-token-for-the-local-test-rig";
const none = { status: 204 };
const json = (body, status = 200) => ({ status, body });
const missing = (code, message) => json({ code, message }, 404);
const NO_CHANNEL = missing(10003, "Unknown Channel"), NO_MESSAGE = missing(10008, "Unknown Message"), NO_USER = missing(10013, "Unknown User"), NO_GUILD = missing(10004, "Unknown Guild");

export class Rest {
    #routes = [];

    constructor(world, gateway) {
        this.world = world;
        this.gateway = gateway;
        this.#fill();
    }

    /** A route such as "GET /channels/:id/messages"; "*" stands for any method, "**" for any rest. */
    on(route, answer) {
        const [method, path] = route.split(" ");
        const names = [];
        const re = path.replace(/\*\*|:(\w+)/g, (all, name) => all === "**" ? ".*" : (names.push(name), "([^/]+)"));
        this.#routes.push({ method, re: new RegExp(`^${re}$`), names, answer });
    }

    /** { status, body } for a request, or null when no route knows it. */
    handle(method, path, query, body) {
        for (const r of this.#routes) {
            if (r.method !== "*" && r.method !== method) continue;
            const m = r.re.exec(path);
            if (!m) continue;
            const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
            return r.answer({ ...params, query, body: body ?? {}, method }) ?? none;
        }
        return null;
    }

    send(channel, author, content, more = {}) {
        const w = this.world, guild = w.guildOf(channel.id);
        const m = w.add(w.message(channel, author, content, more));
        this.gateway.dispatch("MESSAGE_CREATE", this.live(m, guild));
        return m;
    }

    live(m, guild) {
        const member = guild?.members.find(x => x.user_id === m.author.id);
        return { ...m, channel_type: this.world.channel(m.channel_id)?.type, ...guild ? { guild_id: guild.id, member: without(member ?? {}, "user_id") } : {} };
    }

    find(id, mid) {
        return this.world.messages.get(id)?.find(m => m.id === mid);
    }

    page(id, query) {
        const all = this.world.messages.get(id) ?? [];
        const limit = Math.min(100, Number(query.get("limit")) || 50);
        const than = k => BigInt(query.get(k));
        if (query.has("before")) return all.filter(m => BigInt(m.id) < than("before")).slice(-limit).reverse();
        if (query.has("after")) return all.filter(m => BigInt(m.id) > than("after")).slice(0, limit).reverse();
        if (query.has("around")) {
            const at = all.findIndex(m => BigInt(m.id) >= than("around")), start = Math.max(0, (at < 0 ? all.length : at) - (limit >> 1));
            return all.slice(start, start + limit).reverse();
        }
        return all.slice(-limit).reverse();
    }

    profile(id, guildId) {
        const w = this.world, user = w.users.get(id);
        if (!user) return NO_USER;
        const guild = w.guild(guildId), member = guild?.members.find(m => m.user_id === id);
        const profile = { bio: user.bio ?? `I am ${user.global_name}.\nI was made up for a test.`, accent_color: user.accent_color, pronouns: user.pronouns ?? "they/them", banner: user.banner, theme_colors: user.premium_type ? [0x5865f2, 0xeb459e] : null, popout_animation_particle_type: null, emoji: null, profile_effect: null };
        const badge = (bid, description, icon) => ({ id: bid, description, icon });
        const friends = w.relationships.filter(r => r.type === 1);
        return json({ user: { ...publicUser(user), bio: profile.bio }, user_profile: profile, connected_accounts: id === w.me.id ? [] : [{ type: "github", id: "1", name: user.username, verified: true, metadata: {} }], premium_type: user.premium_type || null, premium_since: user.premium_type ? "2023-01-01T00:00:00+00:00" : null, premium_guild_since: member?.premium_since ?? null, legacy_username: null,
            badges: [...user.public_flags & 64 ? [badge("hypesquad_house_1", "HypeSquad Bravery", "8a88d63823d8a71cd5e390baa45efa02")] : [], ...user.premium_type ? [badge("premium", "Subscriber since Jan 1, 2023", "2ba85e8026a8614b640c2837bcdfe21b")] : []],
            guild_badges: [], widgets: [], mutual_friends_count: id === w.me.id ? 0 : 2, mutual_friends: id === w.me.id ? [] : friends.slice(0, 2).map(r => r.user), mutual_guilds: w.guilds.filter(g => g.members.some(m => m.user_id === id)).map(g => ({ id: g.id, nick: g.members.find(m => m.user_id === id).nick })),
            ...member ? { guild_member: this.gateway.member(guild, member), guild_member_profile: { guild_id: guild.id, bio: "", banner: null, accent_color: null, pronouns: "" } } : {} });
    }

    #fill() {
        const w = this.world, gateway = this.gateway;
        const on = this.on.bind(this);
        const me = () => ({ ...w.me });

        // signing in: any name with any password
        const signIn = () => json({ token: TOKEN, user_id: w.me.id, user_settings: { locale: "en-US", theme: "dark" } });
        on("POST /auth/login", signIn);
        on("POST /auth/register", signIn);
        on("POST /auth/logout", () => none);
        on("GET /auth/location-metadata", () => json({ consent_required: false, country_code: "US", promotional_email_opt_in: { required: false, pre_checked: false } }));
        on("GET /auth/sessions", () => json({ user_sessions: [{ id_hash: "ZmFrZQ==", approx_last_used_time: new Date().toISOString(), client_info: { os: "Linux", platform: "Discord Client", location: "Nowhere" } }] }));
        on("* /experiments", () => json({ fingerprint: `${idAt(w.now)}.fake`, assignments: [], guild_experiments: [] }));
        on("* /apex/**", () => json({ assignments: {}, evaluation_id: null, installation: `${idAt(w.now)}.fake` }));
        on("* /science", () => none);
        on("* /metrics**", () => none);
        on("GET /gateway", () => json({ url: "wss://gateway.discord.gg" }));

        // the account
        on("GET /users/@me", () => json(me()));
        on("PATCH /users/@me", ({ body }) => {
            for (const k of ["global_name", "bio", "accent_color", "pronouns"]) if (k in body) w.me[k] = body[k];
            gateway.dispatch("USER_UPDATE", me());
            return json({ ...me(), token: TOKEN });
        });
        on("PATCH /users/@me/profile", ({ body }) => {
            for (const k of ["bio", "accent_color", "pronouns"]) if (k in body) w.me[k] = body[k];
            return json({ bio: w.me.bio, accent_color: w.me.accent_color, pronouns: w.me.pronouns });
        });
        on("GET /users/@me/settings-proto/:type", ({ type }) => json({ settings: (w.settings[type] ?? Buffer.alloc(0)).toString("base64") }));
        on("PATCH /users/@me/settings-proto/:type", ({ type, body }) => {
            w.settings[type] = merge(w.settings[type] ?? Buffer.alloc(0), Buffer.from(body.settings ?? "", "base64"));
            const settings = w.settings[type].toString("base64");
            gateway.dispatch("USER_SETTINGS_PROTO_UPDATE", { settings: { proto: settings, type: Number(type) }, partial: false });
            return json({ settings, out_of_date: false });
        });
        on("* /users/@me/settings", () => json({ locale: "en-US", theme: "dark", status: "online" }));
        on("* /users/@me/consent", () => json({ personalization: { consented: false }, usage_statistics: { consented: false } }));
        on("GET /users/@me/guilds", () => json(w.guilds.map(g => ({ id: g.id, name: g.name, icon: g.icon, owner: g.owner_id === w.me.id, permissions: "8", features: g.features }))));
        on("PATCH /users/@me/guilds/settings", ({ body }) => {
            const out = Object.entries(body.guilds ?? {}).map(([id, s]) => this.#guildSettings(id, s));
            return json(out);
        });
        on("PATCH /users/@me/guilds/:id/settings", ({ id, body }) => json(this.#guildSettings(id, body)));
        on("DELETE /users/@me/guilds/:id", ({ id }) => {
            w.guilds = w.guilds.filter(g => g.id !== id);
            gateway.dispatch("GUILD_DELETE", { id });
        });
        on("GET /users/@me/relationships", () => json(w.relationships));
        on("PUT /users/@me/relationships/:id", ({ id, body }) => {
            const user = w.users.get(id);
            if (!user) return NO_USER;
            w.relationships = w.relationships.filter(r => r.id !== id);
            const r = w.relation(user, body.type === 2 ? 2 : 4);
            w.relationships.push(r);
            gateway.dispatch("RELATIONSHIP_ADD", { ...r, should_notify: false });
        });
        on("DELETE /users/@me/relationships/:id", ({ id }) => {
            const r = w.relationships.find(x => x.id === id);
            w.relationships = w.relationships.filter(x => x !== r);
            if (r) gateway.dispatch("RELATIONSHIP_REMOVE", { id, type: r.type, user_id: id });
        });
        on("GET /users/@me/notes/:id", ({ id }) => w.notes[id] ? json({ note: w.notes[id], note_user_id: id, user_id: w.me.id }) : NO_USER);
        on("PUT /users/@me/notes/:id", ({ id, body }) => {
            w.notes[id] = body.note ?? "";
            gateway.dispatch("USER_NOTE_UPDATE", { id, note: w.notes[id] });
        });
        on("GET /users/@me/mentions", () => json([...w.messages.values()].flat().filter(m => m.mentions.some(u => u.id === w.me.id)).slice(-25).reverse()));
        on("GET /users/@me/affinities/users", () => json({ user_affinities: w.relationships.filter(r => r.type === 1).map((r, i) => ({ user_id: r.id, affinity: 1 - i / 10 })), inverse_user_affinities: [] }));
        on("GET /users/@me/affinities/v2/users", () => json({ user_affinities: [] }));
        on("GET /users/@me/affinities/guilds", () => json({ guild_affinities: [] }));
        on("GET /users/@me/channels", () => json(w.dms));
        on("POST /users/@me/channels", ({ body }) => {
            const ids = body.recipients ?? [body.recipient_id];
            const users = ids.map(id => w.users.get(id)).filter(Boolean);
            if (!users.length) return NO_USER;
            const old = users.length === 1 && w.dms.find(d => d.type === 1 && d.recipient_ids[0] === users[0].id);
            if (old) return json(old);
            const dm = { id: w.id(), type: users.length > 1 ? 3 : 1, recipients: users.map(publicUser), recipient_ids: users.map(u => u.id), last_message_id: null, flags: 0, ...users.length > 1 ? { name: null, icon: null, owner_id: w.me.id } : {} };
            w.dms.push(dm);
            gateway.dispatch("CHANNEL_CREATE", dm);
            return json(dm);
        });
        on("GET /users/:id/profile", ({ id, query }) => this.profile(id === "@me" ? w.me.id : id, query.get("guild_id")));
        on("GET /users/:id", ({ id }) => w.users.has(id) ? json(publicUser(w.users.get(id))) : NO_USER);
        on("GET /users/:id/relationships", () => json([]));

        // channels and messages
        on("GET /channels/:id", ({ id }) => {
            const c = w.channel(id);
            return c ? json({ ...c, guild_id: w.guildOf(id)?.id }) : NO_CHANNEL;
        });
        on("PATCH /channels/:id", ({ id, body }) => {
            const c = w.channel(id);
            if (!c) return NO_CHANNEL;
            Object.assign(c, body);
            const guild = w.guildOf(id);
            gateway.dispatch([10, 11, 12].includes(c.type) ? "THREAD_UPDATE" : "CHANNEL_UPDATE", { ...c, guild_id: guild?.id });
            return json(c);
        });
        on("DELETE /channels/:id", ({ id }) => {
            const c = w.channel(id), guild = w.guildOf(id);
            if (!c) return NO_CHANNEL;
            w.dms = w.dms.filter(x => x !== c);
            if (guild) guild.channels = guild.channels.filter(x => x !== c);
            gateway.dispatch("CHANNEL_DELETE", { ...c, guild_id: guild?.id });
            return json(c);
        });
        on("GET /channels/:id/messages", ({ id, query }) => w.channel(id) ? json(this.page(id, query)) : NO_CHANNEL);
        on("POST /channels/:id/messages", ({ id, body }) => {
            const c = w.channel(id);
            if (!c) return NO_CHANNEL;
            const target = body.message_reference && this.find(body.message_reference.channel_id ?? id, body.message_reference.message_id);
            const forward = body.message_reference?.type === 1;
            const more = target && forward ? { message_reference: body.message_reference, flags: 1 << 14, message_snapshots: [{ message: (({ type, content, timestamp, edited_timestamp, flags, mentions, mention_roles, attachments, embeds, components }) => ({ type, content, timestamp, edited_timestamp, flags, mentions, mention_roles, attachments, embeds, components }))(target) }] }
                : target ? { type: 19, message_reference: { type: 0, ...body.message_reference }, referenced_message: target } : {};
            const files = (body.attachments ?? []).map(a => w.attachment(a.filename, /\.gif$/i.test(a.filename) ? "image/gif" : /\.(png|jpe?g|webp)$/i.test(a.filename) ? "image/png" : "application/octet-stream", ...(/\.(png|gif|jpe?g|webp)$/i.test(a.filename) ? [640, 400] : [])));
            const stickers = (body.sticker_ids ?? []).map(s => w.guilds.flatMap(g => g.stickers).find(x => x.id === s)).filter(Boolean).map(({ id: sid, name, format_type }) => ({ id: sid, name, format_type }));
            const m = this.send(c, w.me, body.content ?? "", { ...more, flags: (body.flags ?? 0) | (more.flags ?? 0), attachments: files, sticker_items: stickers.length ? stickers : undefined, poll: body.poll ? { ...body.poll, expiry: new Date(Date.now() + 86400000).toISOString(), answers: body.poll.answers?.map((a, i) => ({ answer_id: i + 1, ...a })), results: { is_finalized: false, answer_counts: [] } } : undefined, nonce: body.nonce });
            return json(m);
        });
        on("GET /channels/:id/messages/pins", ({ id }) => json({ items: this.#pins(id).map(message => ({ message, pinned_at: message.timestamp })), has_more: false }));
        on("GET /channels/:id/pins", ({ id }) => json(this.#pins(id)));
        on("* /channels/:id/messages/pins/:mid", ({ id, mid, method }) => this.#pin(id, mid, method === "PUT"));
        on("* /channels/:id/pins/:mid", ({ id, mid, method }) => this.#pin(id, mid, method === "PUT"));
        on("GET /channels/:id/messages/:mid", ({ id, mid }) => this.find(id, mid) ? json(this.find(id, mid)) : NO_MESSAGE);
        on("PATCH /channels/:id/messages/:mid", ({ id, mid, body }) => {
            const m = this.find(id, mid);
            if (!m) return NO_MESSAGE;
            if ("content" in body) Object.assign(m, { content: body.content, edited_timestamp: new Date().toISOString() });
            if ("flags" in body) m.flags = body.flags;
            gateway.dispatch("MESSAGE_UPDATE", this.live(m, w.guildOf(id)));
            return json(m);
        });
        on("DELETE /channels/:id/messages/:mid", ({ id, mid }) => {
            const list = w.messages.get(id), at = list?.findIndex(m => m.id === mid) ?? -1;
            if (at < 0) return NO_MESSAGE;
            list.splice(at, 1);
            gateway.dispatch("MESSAGE_DELETE", { id: mid, channel_id: id, guild_id: w.guildOf(id)?.id });
        });
        on("POST /channels/:id/messages/:mid/ack", ({ id, mid, body }) => {
            const r = w.reads.get(id) ?? { id, last_pin_timestamp: new Date(0).toISOString(), flags: 0, read_state_type: 0 };
            w.reads.set(id, Object.assign(r, { last_message_id: mid, mention_count: body.mention_count ?? 0 }));
            return json({ token: null });
        });
        on("POST /read-states/ack-bulk", ({ body }) => {
            for (const r of body.read_states ?? []) if (w.reads.has(r.channel_id)) Object.assign(w.reads.get(r.channel_id), { last_message_id: r.message_id, mention_count: 0 });
        });
        on("POST /channels/:id/typing", ({ id }) => w.channel(id) ? json({}) : NO_CHANNEL);
        on("GET /channels/:id/messages/:mid/reactions/:emoji", ({ id, mid, emoji }) => {
            const r = this.find(id, mid)?.reactions?.find(x => (x.emoji.id ? `${x.emoji.name}:${x.emoji.id}` : x.emoji.name) === emoji);
            return json(w.others.slice(0, r?.count ?? 0).map(publicUser));
        });
        on("* /channels/:id/messages/:mid/reactions/:emoji/@me", args => this.react(args, w.me, args.method === "PUT"));
        on("* /channels/:id/messages/:mid/reactions/:emoji/:type/@me", args => this.react(args, w.me, args.method === "PUT"));
        on("POST /channels/:id/attachments", ({ id, body }) => json({ attachments: (body.files ?? []).map((f, i) => ({ id: f.id ?? i, upload_url: `https://discord-attachments-uploads-prd.storage.googleapis.com/fake/${id}/${i}`, upload_filename: `fake/${id}/${i}/${f.filename}` })) }));
        on("POST /attachments/refresh-urls", ({ body }) => json({ refreshed_urls: (body.attachment_urls ?? []).map(original => ({ original, refreshed: original })) }));
        on("GET /channels/:id/threads/search", ({ id }) => {
            const threads = w.guildOf(id)?.threads.filter(t => t.parent_id === id) ?? [];
            return json({ threads, members: threads.map(t => t.member), has_more: false, total_results: threads.length, first_messages: threads.map(t => w.messages.get(t.id)?.[0]).filter(Boolean) });
        });
        on("GET /channels/:id/threads/archived/**", () => json({ threads: [], members: [], has_more: false }));
        on("POST /channels/:id/post-data", ({ id, body }) => json({ threads: Object.fromEntries((body.thread_ids ?? []).map(t => [t, { first_message: w.messages.get(t)?.[0] ?? null, owner: this.#owner(id, t) }])) }));
        on("GET /channels/:id/thread-members", ({ id }) => json([{ id, user_id: w.me.id, join_timestamp: new Date(w.now).toISOString(), flags: 1 }]));
        on("* /channels/:id/thread-members/**", () => none);
        on("POST /channels/:id/threads", ({ id, body }) => this.#newThread(id, null, body));
        on("POST /channels/:id/messages/:mid/threads", ({ id, mid, body }) => this.#newThread(id, mid, body));
        on("GET /channels/:id/invites", () => json([]));
        on("POST /channels/:id/invites", ({ id }) => json(this.#invite(id)));
        on("GET /channels/:id/webhooks", () => json([]));
        on("GET /channels/:id/call", () => json({ ringable: true }));
        on("POST /channels/:id/call/**", () => none);
        on("GET /channels/:id/greet**", () => json([]));
        on("GET /channels/:id/application-command-index", () => json({ applications: [], application_commands: [], version: "1" }));
        on("GET /channels/:id/integrations", () => json([]));
        on("GET /channels/:id/polls/:mid/answers/:n", ({ n }) => json({ users: w.others.slice(0, Number(n) + 2).map(publicUser) }));
        on("PUT /channels/:id/polls/:mid/answers/@me", () => none);
        on("* /channels/:id/messages/:mid/crosspost", ({ id, mid }) => json(this.find(id, mid)));

        // servers
        on("GET /guilds/:id", ({ id }) => w.guild(id) ? json(w.guild(id)) : NO_GUILD);
        on("PATCH /guilds/:id", ({ id, body }) => {
            const g = w.guild(id);
            if (!g) return NO_GUILD;
            Object.assign(g, body);
            const rest = without(g, "channels", "threads", "members");
            gateway.dispatch("GUILD_UPDATE", rest);
            return json(rest);
        });
        on("POST /guilds/:id/ack**", () => json({ token: null }));
        on("GET /guilds/:id/roles", ({ id }) => json(w.guild(id)?.roles ?? []));
        on("GET /guilds/:id/channels", ({ id }) => json(w.guild(id)?.channels ?? []));
        on("GET /guilds/:id/roles/member-counts", ({ id }) => json(Object.fromEntries((w.guild(id)?.roles ?? []).map(r => [r.id, w.guild(id).members.filter(m => r.id === id || m.roles.includes(r.id)).length]))));
        on("POST /guilds/:id/members-search", ({ id }) => {
            const g = w.guild(id);
            return g ? json({ guild_id: id, members: g.members.map(m => ({ member: gateway.member(g, m), source_invite_code: null, join_source_type: 0, inviter_id: null })), page_result_count: g.members.length, total_result_count: g.members.length }) : NO_GUILD;
        });
        on("GET /guilds/:id/messages/search", ({ id, query }) => this.#search(w.guild(id)?.channels.map(c => c.id) ?? [], query));
        on("POST /guilds/:id/messages/search/tabs", ({ id, body }) => this.#tabs(w.guild(id)?.channels.map(c => c.id) ?? [], body));
        on("GET /channels/:id/messages/search", ({ id, query }) => this.#search([id], query));
        on("POST /channels/:id/messages/search/tabs", ({ id, body }) => this.#tabs([id], body));
        on("POST /users/@me/messages/search/tabs", ({ body }) => this.#tabs(w.dms.map(c => c.id), body));
        for (const [path, value] of Object.entries({ "application-command-index": { applications: [], application_commands: [], version: "1" }, "scheduled-events**": [], "bans**": [], "invites": [], "integrations": [], "webhooks": [], "emojis": null, "stickers": null, "regions": [{ id: "nowhere", name: "Nowhere", optimal: true, deprecated: false, custom: false }], "audit-logs": { audit_log_entries: [], users: [], integrations: [], webhooks: [], guild_scheduled_events: [], threads: [], application_commands: [], auto_moderation_rules: [] },
            "auto-moderation/rules": [], "entitlements**": [], "premium/subscriptions": [], "powerups**": [], "soundboard-sounds": { items: [] }, "new-member-welcome": { welcome_message: null, new_member_actions: [], resource_channels: [] }, "onboarding": { prompts: [], default_channel_ids: [], enabled: false }, "templates": [], "vanity-url": { code: null, uses: 0 },
            "welcome-screen": { description: null, welcome_channels: [] }, "widget": { enabled: false, channel_id: null }, "member-verification": { version: new Date(w.now).toISOString(), form_fields: [], description: null }, "discovery-requirements": { safe_environment: true, healthy: true, health_score_pending: false, size: false, nsfw_properties: {}, protected: true, sufficient: false, sufficient_without_grace_period: false, valid_rules_channel: true, retention_healthy: true, engagement_healthy: true, age: true, minimum_age: 56, minimum_size: 1000, health_score: { avg_nonnew_communicators: null, avg_nonnew_participators: null, num_intentful_joiners: null, perc_ret_w1_intentful: null } } }))
            on(`GET /guilds/:id/${path}`, ({ id }) => json(Array.isArray(value) ? value : value ? { guild_id: id, ...value } : w.guild(id)?.[path] ?? []));
        on("GET /guilds/:id/profile", ({ id }) => {
            const g = w.guild(id);
            return g ? json({ id, name: g.name, icon_hash: g.icon, member_count: g.members.length, online_count: 20, description: g.description ?? null, brand_color_primary: null, banner_hash: null, custom_banner_hash: null, game_application_ids: [], game_activity: {}, tag: null, badge: 0, badge_color_primary: "#ff0000", badge_color_secondary: "#800000", badge_hash: null, traits: [], features: g.features, visibility: 1, premium_subscription_count: g.premium_subscription_count, premium_tier: g.premium_tier }) : NO_GUILD;
        });
        on("GET /discovery/categories", () => json([{ id: 1, name: "Gaming", is_primary: true }, { id: 5, name: "Education", is_primary: true }]));
        on("PATCH /guilds/:id/members/:user", ({ id, user, body }) => {
            const g = w.guild(id), m = g?.members.find(x => x.user_id === (user === "@me" ? w.me.id : user));
            if (!m) return NO_USER;
            for (const k of ["nick", "roles", "communication_disabled_until"]) if (k in body) m[k] = body[k];
            gateway.dispatch("GUILD_MEMBER_UPDATE", { guild_id: id, ...gateway.member(g, m) });
            return json(gateway.member(g, m));
        });
        on("GET /guilds/:id/members/:user", ({ id, user }) => {
            const g = w.guild(id), m = g?.members.find(x => x.user_id === (user === "@me" ? w.me.id : user));
            return m ? json(gateway.member(g, m)) : NO_USER;
        });
        on("GET /invites/:code", ({ code }) => json({ ...this.#invite(w.channels.general.id), code }));

        // what the start and the settings pages ask for: nothing bought, nothing connected
        for (const path of ["/users/@me/billing/**", "/users/@me/connections", "/users/@me/entitlements/gifts", "/users/@me/entitlements**", "/users/@me/library", "/users/@me/devices", "/users/@me/outbox-promotions/**", "/users/@me/collectibles-purchases", "/users/@me/applications/**", "/users/@me/activities/**", "/oauth2/tokens", "/oauth2/applications", "/outbound-promotions**", "/users/@me/mfa/webauthn/credentials", "/integrations/@me**", "/applications/public**", "/applications/detectable**", "/games/detectable", "/teams", "/store/**", "/voice/regions", "/soundboard-default-sounds", "/activities**", "/users/@me/join-request-guilds", "/channels/:id/followers/stats"])
            on(`GET ${path}`, () => json([]));
        on("GET /users/@me/referrals/eligibility", () => json({ referrals_remaining: 0, sent_user_ids: [], refresh_at: null, has_eligible_friends: false }));
        on("GET /users/@me/guilds/premium/subscriptions", () => json([]));
        on("GET /users/@me/guilds/premium/subscription-slots", () => json([]));
        on("GET /quests/get-decisions", () => json({ decisions: [] }));
        on("GET /quests/decision", () => json({ quest: null }));
        on("POST /dismissible-content/arbitrate", () => json({ winner: null, content: null }));
        on("GET /collectibles-collection-sequenced-offers", () => json([]));
        on("GET /games/detectable/exclusions", () => json([]));
        on("GET /partner-sdk/storefront-config", () => json({ applications: [] }));
        on("GET /users/@me/saved-messages", () => json(this.#saved(w)));
        on("PUT /users/@me/saved-messages/:id/:mid", ({ id, mid }) => { w.saved.set(mid, id); });
        on("DELETE /users/@me/saved-messages/:id/:mid", ({ mid }) => { w.saved.delete(mid); });
        on("GET /users/@me/badges", () => json({ badges: [] }));
        on("GET /users/@me/survey", () => json({ survey: null }));
        on("GET /users/@me/program-rewards", () => json([]));
        on("GET /users/@me/collectibles-marketing", () => json({ marketings: {} }));
        on("POST /guilds/:id/migrate-command-scope", () => none);
        on("GET /users/:id/application-identities", () => json([]));
        on("GET /users/@me/application-command-index", () => json({ applications: [], application_commands: [], version: "1" }));
        on("GET /widget-configs/**", () => json([]));
        on("GET /family-center/@me", () => json({ linked_users: [], teen_audit_log: null, users: [] }));
        on("GET /guilds/:id/discovery-metadata", ({ id }) => json({ guild_id: id, primary_category_id: 0, keywords: null, emoji_discoverability_enabled: true, partner_actioned_timestamp: null, partner_application_timestamp: null, is_published: false, reasons_to_join: [], social_links: [], about: "", category_ids: [] }));
        on("GET /games", () => json([]));
        on("GET /users/@me/scheduled-events", () => json([]));
        on("GET /quests/@me", () => json({ quests: [], excluded_quests: [], quest_enrollment_blocked_until: null }));
        on("GET /promotions**", () => json([]));
        on("GET /changelogs/**", () => none);
        on("GET /sticker-packs", () => json({ sticker_packs: [] }));
        on("GET /content-inventory/**", () => json({ request_id: "fake", entries: [], entries_hash: "0", refresh_stale_inbox_after_ms: 86400000, refresh_token: "fake", since_id: "0", wait_ms_until_next_fetch: 86400000 }));
        on("GET /collectibles-categories**", () => json({ categories: [] }));
        on("GET /gifs/trending**", () => json({ categories: [{ name: "wave", src: this.#gifUrl("wave") }, { name: "dance", src: this.#gifUrl("dance") }], gifs: [this.#gif(0)] }));
        on("GET /gifs/search", () => json([0, 1, 2, 3, 4, 5].map(i => this.#gif(i))));
        on("GET /gifs/trending-gifs", () => json([0, 1, 2].map(i => this.#gif(i))));
        on("GET /gifs/suggest", () => json(["wave", "dance"]));
        on("POST /gifs/select", () => none);
        on("GET /safety-hub/**", () => json({ classifications: [], guild_classifications: [], account_standing: { state: 100 }, is_dsa_eligible: false, username: w.me.username, is_appeal_eligible: false }));
        on("POST /unfurler/**", () => json({ embeds: [] }));
        on("GET /updates**", () => none);
    }

    #gifUrl(name) {
        return `https://media.discordapp.net/fake/${name}.gif`;
    }

    #gif(i) {
        const src = this.#gifUrl(`gif-${i}`);
        return { id: String(i), title: `GIF ${i}`, url: `https://example.com/gif/${i}`, src, gif_src: src, preview: src, width: 320, height: 200 };
    }

    #guildSettings(id, change) {
        const w = this.world, key = id === "@me" ? null : id;
        const s = w.guildSettings.get(id) ?? { guild_id: key, channel_overrides: [], flags: 0, hide_muted_channels: false, message_notifications: 3, mobile_push: true, mute_config: null, mute_scheduled_events: false, muted: false, notify_highlights: 0, suppress_everyone: false, suppress_roles: false, version: 0 };
        const { channel_overrides, ...rest } = change;
        Object.assign(s, rest);
        s.version++;
        for (const [channel, o] of Object.entries(channel_overrides ?? {})) {
            const old = s.channel_overrides.find(x => x.channel_id === channel) ?? { channel_id: channel, collapsed: false, flags: 0, message_notifications: 3, mute_config: null, muted: false };
            s.channel_overrides = [...s.channel_overrides.filter(x => x.channel_id !== channel), Object.assign(old, o)];
        }
        w.guildSettings.set(id, s);
        this.gateway.dispatch("USER_GUILD_SETTINGS_UPDATE", s);
        return s;
    }

    #saved(w) {
        return { saved_messages: [...w.saved].map(([mid, id]) => ({ message: this.find(id, mid), save_data: { channel_id: id, message_id: mid, guild_id: w.guildOf(id)?.id ?? "0", saved_at: new Date(w.now).toISOString(), author_summary: "", channel_summary: "", message_summary: "", notes: "", due_at: null, author_id: this.find(id, mid)?.author.id } })) };
    }

    #pins(id) {
        return (this.world.messages.get(id) ?? []).filter(m => m.pinned).reverse();
    }

    #pin(id, mid, pinned) {
        const m = this.find(id, mid);
        if (!m) return NO_MESSAGE;
        m.pinned = pinned;
        this.gateway.dispatch("MESSAGE_UPDATE", this.live(m, this.world.guildOf(id)));
        this.gateway.dispatch("CHANNEL_PINS_UPDATE", { channel_id: id, guild_id: this.world.guildOf(id)?.id, last_pin_timestamp: new Date().toISOString() });
        if (pinned) this.send(this.world.channel(id), this.world.me, "", { type: 6, message_reference: { type: 0, channel_id: id, message_id: mid, guild_id: this.world.guildOf(id)?.id } });
    }

    react({ id, mid, emoji }, user, add) {
        const m = this.find(id, mid);
        if (!m) return NO_MESSAGE;
        const [name, eid] = emoji.split(":"), mine = user.id === this.world.me.id;
        m.reactions ??= [];
        let r = m.reactions.find(x => eid ? x.emoji.id === eid : x.emoji.name === name);
        if (!r) m.reactions.push(r = { emoji: { id: eid ?? null, name }, count: 0, count_details: { burst: 0, normal: 0 }, me: false, me_burst: false, burst_colors: [] });
        if (mine && r.me === add) return none;
        if (mine) r.me = add;
        r.count += add ? 1 : -1;
        r.count_details.normal = r.count;
        if (r.count <= 0) m.reactions = m.reactions.filter(x => x !== r);
        this.gateway.dispatch(`MESSAGE_REACTION_${add ? "ADD" : "REMOVE"}`, { user_id: user.id, channel_id: id, message_id: mid, guild_id: this.world.guildOf(id)?.id, emoji: r.emoji, burst: false, type: 0, message_author_id: m.author.id });
        return none;
    }

    #owner(channel, thread) {
        const g = this.world.guildOf(channel), t = g?.threads.find(x => x.id === thread), m = g?.members.find(x => x.user_id === t?.owner_id);
        return m ? this.gateway.member(g, m) : null;
    }

    #newThread(id, mid, body) {
        const w = this.world, guild = w.guildOf(id);
        if (!guild) return NO_CHANNEL;
        const now = new Date().toISOString(), forum = guild.channels.find(c => c.id === id)?.type === 15;
        const t = { id: mid ?? w.id(), type: 11, name: body.name ?? "New thread", guild_id: guild.id, parent_id: id, owner_id: w.me.id, last_message_id: null, message_count: 0, member_count: 1, total_message_sent: 0, rate_limit_per_user: 0, flags: 0, applied_tags: body.applied_tags ?? [], newly_created: true,
            thread_metadata: { archived: false, archive_timestamp: now, auto_archive_duration: body.auto_archive_duration ?? 4320, locked: false, create_timestamp: now }, member_ids_preview: [w.me.id] };
        t.member = { id: t.id, user_id: w.me.id, flags: 1, join_timestamp: now, muted: false, mute_config: null };
        guild.threads.push(t);
        this.gateway.dispatch("THREAD_CREATE", t);
        if (forum && body.message) {
            const m = w.message(t, w.me, body.message.content ?? "");
            m.id = t.id;
            t.message = w.add(m);
            this.gateway.dispatch("MESSAGE_CREATE", this.live(m, guild));
        }
        return json(t, 201);
    }

    #invite(id) {
        const w = this.world, guild = w.guildOf(id) ?? w.guilds[0], g = without(guild, "channels", "threads", "members", "roles", "emojis", "stickers");
        return { type: 0, code: "fake-invite", channel: { id, name: w.channel(id)?.name, type: 0 }, guild: g, guild_id: g.id, inviter: publicUser(w.me), uses: 0, max_uses: 0, max_age: 604800, temporary: false, created_at: new Date().toISOString(), expires_at: null, approximate_member_count: guild.members.length, approximate_presence_count: 20 };
    }

    #matches(channels, content, more = () => true) {
        const w = this.world, text = String(content ?? "").toLowerCase();
        return channels.flatMap(id => w.messages.get(id) ?? []).filter(m => m.content.toLowerCase().includes(text) && more(m)).sort((a, b) => timeOf(b.id) - timeOf(a.id));
    }

    #search(channels, query) {
        const from = query.getAll("author_id");
        const found = this.#matches(channels, query.get("content"), m => !from.length || from.includes(m.author.id)), at = Number(query.get("offset")) || 0;
        return json({ analytics_id: "fake", doing_deep_historical_index: false, total_results: found.length, messages: found.slice(at, at + 25).map(m => [{ ...m, hit: true }]), threads: [], members: [] });
    }

    #tabs(channels, body) {
        const tabs = Object.fromEntries(Object.entries(body.tabs ?? {}).map(([k, t]) => {
            const found = this.#matches(channels, t.content, m => !t.author_id?.length || t.author_id.includes(m.author.id));
            return [k, { messages: found.slice(0, t.limit ?? 25).map(m => [{ ...m, hit: true }]), total_results: found.length, cursor: null, channels: channels.map(id => this.world.channel(id)), threads: [], members: [], time_spent_ms: 1 }];
        }));
        return json({ analytics_id: "fake", doing_deep_historical_index: false, tabs });
    }
}
