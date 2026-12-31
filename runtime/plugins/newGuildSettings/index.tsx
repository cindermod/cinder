/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NewGuildSettings (Devs.Glitch, Devs.Nuckyz, Devs.carince, Devs.Mopi,
 * Devs.GabiRP).
 *
 * Applies the chosen notification settings when you join a server: after Phoenix's own invite
 * accept (POST /invites/:code) or join (PUT /guilds/:id/members/@me) succeeds, or when a join
 * request is approved. The settings are saved with Discord's API through Phoenix's client
 * (PATCH /users/@me/guilds/:id/settings, what Discord's updateGuildNotificationSettings sends).
 * The server menu has "Apply NewGuildSettings", as on Vencord.
 * "Show all channels" is the request Discord's web client makes for "Show All Channels" in the server
 * menu (read in its code, 2026-12-22): PATCH /users/@me/guilds/settings with the server's flags,
 * OPT_IN_CHANNELS_ON taken out.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { hasGuildFeature } from "@utils/discord";
import definePlugin, { type HttpRequestInfo, OptionType } from "@utils/types";
import { GuildSettingsFlags } from "@vencord/discord-types/enums";
import { GuildStore, Menu, RestAPI, UserGuildSettingsStore } from "@webpack/common";
import { accountCertain, currentLogin, readOwnGuildJoinRequest } from "cinder/stores";

const logger = new Logger("NewGuildSettings");

const settings = definePluginSettings({
    guild: {
        description: "Mute Guild automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    messages: {
        description: "Server Notification Settings",
        type: OptionType.SELECT,
        options: [
            { label: "All messages", value: 0 },
            { label: "Only @mentions", value: 1 },
            { label: "Nothing", value: 2 },
            { label: "Server default", value: 3, default: true }
        ],
    },
    everyone: {
        description: "Suppress @everyone and @here",
        type: OptionType.BOOLEAN,
        default: true
    },
    role: {
        description: "Suppress All Role @mentions",
        type: OptionType.BOOLEAN,
        default: true
    },
    highlights: {
        description: "Suppress Highlights automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    events: {
        description: "Mute New Events automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    showAllChannels: {
        description: "Show all channels automatically",
        type: OptionType.BOOLEAN,
        default: true
    }
});

function updateGuildNotificationSettings(guildId: string, body: Record<string, unknown>) {
    return RestAPI.patch({ url: `/users/@me/guilds/${guildId}/settings`, body })
        .catch(e => logger.error("could not update the settings of a server:", e));
}

// Servers joined just now: Discord sends their flags after the join, and again after the settings
// below are saved. What the stores have before that can be from an earlier stay in the server.
type Login = NonNullable<ReturnType<typeof currentLogin>>;
const awaited = new Map<string, { login: Login; until: number; flags: boolean; }>();
const AWAIT_MS = 10_000;
const approvals = new Map<string, { confirmed: () => boolean; flags: boolean; }>();

// Two accounts can use the same invite, and the replies can arrive in either order.
// Use the host's local request number. No invite code needs to be kept.
const asked = new Map<string, { login: Login; discovery?: string; at: number; }>();
const ANSWER_MS = 60_000;
function noteJoin({ joinId, method, path }: HttpRequestInfo) {
    const login = currentLogin();
    if (!joinId || !login || !accountCertain()) return;
    const now = Date.now();
    for (const [id, join] of asked) {
        if (join.login !== login || now - join.at > ANSWER_MS) asked.delete(id);
    }
    asked.set(joinId, { login, discovery: method === "PUT" ? path : undefined, at: now });
}
function joinedByThisAccount({ joinId, method, path }: HttpRequestInfo) {
    if (!joinId) return false;
    const join = asked.get(joinId);
    asked.delete(joinId);
    if (!join || join.login !== currentLogin() || !accountCertain()) return false;
    const age = Date.now() - join.at;
    return age >= 0 && age <= ANSWER_MS && join.discovery === (method === "PUT" ? path : undefined);
}

// A server that isn't a community shows all its channels anyway.
function showAllChannels(guildId: string) {
    if (!hasGuildFeature(GuildStore.getGuild(guildId), "COMMUNITY") || !UserGuildSettingsStore.isOptInEnabled(guildId)) return false;
    // The other flags are the user's own and go back as they are.
    const flags = UserGuildSettingsStore.getGuildFlags(guildId) & ~GuildSettingsFlags.OPT_IN_CHANNELS_ON;
    RestAPI.patch({ url: "/users/@me/guilds/settings", body: { guilds: { [guildId]: { flags } } } })
        .catch(e => logger.error("could not show all channels of a server:", e));
    return true;
}

function onNews(guildId: string | undefined, flags: boolean) {
    const join = guildId && awaited.get(guildId);
    if (!join) return;
    if (!accountCertain() || join.login !== currentLogin() || Date.now() > join.until || !settings.store.showAllChannels)
        return void awaited.delete(guildId);
    join.flags ||= flags;
    if (join.flags && showAllChannels(guildId)) awaited.delete(guildId);
}

function applyDefaultSettings(guildId: string | null | undefined, joined = false) {
    const login = currentLogin();
    if (!login || !accountCertain() || !guildId || !/^[1-9]\d{0,19}$/.test(guildId)) return;
    updateGuildNotificationSettings(guildId, {
        muted: settings.store.guild,
        suppress_everyone: settings.store.everyone,
        suppress_roles: settings.store.role,
        mute_scheduled_events: settings.store.events,
        notify_highlights: settings.store.highlights ? 1 : 0
    });
    if (settings.store.messages !== 3) {
        updateGuildNotificationSettings(guildId, {
            message_notifications: settings.store.messages,
        });
    }
    if (!settings.store.showAllChannels) return;
    if (joined) awaited.set(guildId, { login, until: Date.now() + AWAIT_MS, flags: false });
    else showAllChannels(guildId);
}

function inviteAccepted(body: any, info: HttpRequestInfo & { status: number }) {
    if (joinedByThisAccount(info) && info.status >= 200 && info.status < 300) applyDefaultSettings(body?.guild?.id, true);
}

export default definePlugin({
    name: "NewGuildSettings",
    description: "Automatically mute new servers and change various other settings upon joining",
    tags: ["Servers", "Customisation"],
    searchTerms: ["MuteNewGuild", "mute", "server"],
    authors: [Devs.Glitch, Devs.Nuckyz, Devs.carince, Devs.Mopi, Devs.GabiRP],
    privacy: [],
    security: [],
    settings,
    applyDefaultSettings,

    contextMenus: {
        "guild-context"(children, { guild }) {
            if (!guild?.id || !accountCertain()) return;
            const login = currentLogin();
            children.push(
                <Menu.MenuItem label="Apply NewGuildSettings" id="vc-newguildsettings-apply" icon="Settings"
                    freshNavAction action={() => { if (login === currentLogin()) applyDefaultSettings(guild.id); }} />
            );
        },
    },

    httpResponse: {
        // Accepting an invite: the response is the invite, with the guild it belongs to.
        "POST /invites/:code": inviteAccepted,
        "POST /invites/:id": inviteAccepted,   // all digits
        // Joining from server discovery (not lurking).
        "PUT /guilds/:id/members/@me"(_body, info) {
            if (joinedByThisAccount(info) && info.status >= 200 && info.status < 300 && !/lurker=true/.test(info.path))
                applyDefaultSettings(info.path.split("/")[2], true);
        },
    },

    httpRequest: {
        "POST /invites/:code"(_body, info) { noteJoin(info); },
        "POST /invites/:id"(_body, info) { noteJoin(info); },
        "PUT /guilds/:id/members/@me"(_body, info) { noteJoin(info); },
    },

    stop() {
        awaited.clear();
        asked.clear();
        approvals.clear();
    },

    flux: {
        USER_GUILD_SETTINGS_UPDATE({ guildId }) {
            const queued = approvals.get(guildId);
            if (queued) queued.flags = true;
            onNews(guildId, true);
        },
        GUILD_CREATE({ id }) { onNews(id, false); },
        GUILD_DELETE({ guild }) {
            if (!guild?.id || guild.unavailable) return;
            approvals.delete(guild.id);
            awaited.delete(guild.id);
        },
        GUILD_JOIN_REQUEST_UPDATE(event) {
            const join = readOwnGuildJoinRequest(event);
            if (!join) return;
            approvals.delete(join.guildId);
            if (join.status !== "APPROVED") return;
            if (join.confirmed()) applyDefaultSettings(join.guildId, true);
            else approvals.set(join.guildId, { confirmed: join.confirmed, flags: false });
        },
        READY() { approvals.clear(); },
        RESUMED() {
            for (const [guildId, { confirmed, flags }] of approvals) {
                if (!confirmed()) continue;
                applyDefaultSettings(guildId, true);
                if (flags) onNews(guildId, true);
            }
            approvals.clear();
        }
    }
});
