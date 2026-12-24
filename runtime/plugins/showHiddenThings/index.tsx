/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ShowHiddenThings (Devs.Dolfies).
 *
 * Vencord lifts the moderator check on Discord's timeout icon in chat. Phoenix draws that icon
 * (before the author's name) only when you can moderate the author, as Discord does; for the
 * other timed-out authors Cinder adds a clock after the message time, so everyone's timeout shows
 * (as with the plugin on).
 *
 * Vencord also lifts the Manage Server check on the "invites paused" note in the server list's
 * tooltip. Cinder can't add to that tooltip, so the note is a greyed out row in the server's
 * right-click menu, for everybody. The mod view menu item is not on Cinder yet.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { hasGuildFeature } from "@utils/discord";
import definePlugin, { OptionType, PluginSettingDef } from "@utils/types";
import { GuildMemberStore, Menu, PermissionStore } from "@webpack/common";

const MODERATE_MEMBERS = 1n << 40n;

const opt = (description: string, unavailable?: string) => ({
    type: OptionType.BOOLEAN,
    description,
    unavailable,
    default: true,
    restartNeeded: true
} satisfies PluginSettingDef);

const settings = definePluginSettings({
    showTimeouts: opt("Show member timeout icons in chat."),
    showInvitesPaused: {
        type: OptionType.BOOLEAN,
        description: "Show when a server's invites are paused, in the server's right-click menu.",
        default: true
    },
    showModView: opt("Show the member mod view context menu item in all servers.", "Not on Cinder yet: Cinder can't open that view.")
});

// A clock (Material "schedule", Apache-2.0), in Discord's danger red. Where icons can't be drawn, its label.
const TimeoutIcon = () => (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="#f23f43" aria-label="timed out">
        <path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z" />
    </svg>
);

function isTimedOut(guildId: string | null | undefined, userId: string | undefined) {
    if (!guildId || !userId) return false;
    const until = GuildMemberStore.getMember(guildId, userId)?.communicationDisabledUntil;
    return !!until && Date.parse(until) > Date.now();
}

// Paused until somebody turns them on again (the feature), or for some hours (Security Actions).
function invitesPaused(guild: any) {
    const until = guild?.incidents_data?.invites_disabled_until;
    return hasGuildFeature(guild, "INVITES_DISABLED") || (!!until && Date.parse(until) > Date.now());
}

export default definePlugin({
    name: "ShowHiddenThings",
    searchTerms: ["ShowTimeouts", "ShowInvitesPaused", "ShowModView", "DisableDiscoveryFilters"],
    description: "Displays various hidden & moderator-only things regardless of permissions.",
    tags: ["Servers", "Utility"],
    authors: [Devs.Dolfies],
    privacy: [
        { text: "Shows timeouts and paused invites that Discord shows only to moderators." },
    ],
    security: [],
    settings,

    contextMenus: {
        "guild-context"(children, { guild }: any) {
            if (settings.store.showInvitesPaused && invitesPaused(guild))
                children.push(<Menu.MenuItem id="vc-invites-paused" label="Invites Paused" icon="Pause" disabled />);
        }
    },

    renderMessageDecoration({ message, channel }: any) {
        if (!settings.store.showTimeouts) return null;
        const guildId = channel?.guild_id, userId = message?.author?.id;
        if (!isTimedOut(guildId, userId)) return null;
        // Phoenix shows its own icon to those who can moderate the author.
        if (PermissionStore.canManageUser?.(MODERATE_MEMBERS, userId, guildId)) return null;
        return <TimeoutIcon />;
    },
});
