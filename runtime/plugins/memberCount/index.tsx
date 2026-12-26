/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's MemberCount (Devs.Ven, Devs.Commandtechno, Devs.Apexo).
 *
 * Phoenix has no slot above the member list or in the server tooltip, so the counts are shown as
 * a message menu item on messages in a server: "12 online · 1,234 members · 3 in voice". The item
 * shows while "memberList" or "toolTip" is on; "voiceActivity" adds the voice count as in Vencord.
 * Total members come from the guild (READY, kept current by member joins/leaves and the member
 * list). Online members come from the member list Phoenix receives (as Vencord's
 * OnlineMemberCountStore); until Phoenix has loaded one for the server, Cinder asks Discord for the
 * server's approximate counts once (GET /guilds/:id?with_counts=true, where Vencord preloads the
 * member list) and shows "?" meanwhile. Voice counts members in voice channels you can see.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildMemberCountStore, Menu, PermissionsBits, PermissionStore, RestAPI, VoiceStateStore } from "@webpack/common";

export const settings = definePluginSettings({
    toolTip: {
        type: OptionType.BOOLEAN,
        description: "Show member count on the server tooltip",
        default: true,
        restartNeeded: true
    },
    memberList: {
        type: OptionType.BOOLEAN,
        description: "Show member count in the member list",
        default: true,
        restartNeeded: true
    },
    voiceActivity: {
        type: OptionType.BOOLEAN,
        description: "Show voice activity with member count in the member list",
        default: true
    }
});

// Intl.NumberFormat is not available in Cinder's JS engine.
export const numberFormat = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// Approximate counts fetched when Phoenix has no member list for the guild (Vencord: ensureCount).
const approx = new Map<string, { at: number; online?: number; total?: number; }>();
function ensureCount(guildId: string) {
    const hit = approx.get(guildId);
    if (hit && Date.now() - hit.at < 5 * 60_000) return;
    const entry: { at: number; online?: number; total?: number; } = { at: Date.now() };
    approx.set(guildId, entry);
    RestAPI.get({ url: `/guilds/${guildId}`, query: { with_counts: true } })
        .then(({ body }) => {
            entry.online = body?.approximate_presence_count;
            entry.total = body?.approximate_member_count;
        })
        .catch(() => { });
}

function voiceActivityCount(guildId: string) {
    return Object.values(VoiceStateStore.getVoiceStates(guildId) as Record<string, { channelId?: string; }>)
        .filter(({ channelId }) => {
            if (!channelId) return false;
            const channel = ChannelStore.getChannel(channelId);
            return channel && PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel);
        })
        .length;
}

export default definePlugin({
    name: "MemberCount",
    description: "Shows the number of online members, total members, and users in voice channels on the server — in the member list and tooltip.",
    tags: ["Servers", "Utility"],
    authors: [Devs.Ven, Devs.Commandtechno, Devs.Apexo],
    privacy: [],
    security: [],
    settings,

    stop() {
        approx.clear();
    },

    contextMenus: {
        message(children, { message }) {
            if (!settings.store.memberList && !settings.store.toolTip) return;
            const guildId = message?.channel_id && ChannelStore.getChannel(message.channel_id)?.guild_id;
            if (!guildId) return;

            let onlineCount = GuildMemberCountStore.getOnlineCount(guildId);
            if (onlineCount == null) {
                ensureCount(guildId);
                onlineCount = approx.get(guildId)?.online;
            }
            const totalCount = GuildMemberCountStore.getMemberCount(guildId) ?? approx.get(guildId)?.total;
            if (totalCount == null) return;

            const parts = [
                `${onlineCount != null ? numberFormat(onlineCount) : "?"} online`,
                `${numberFormat(totalCount)} members`,
            ];
            if (settings.store.voiceActivity) {
                const voice = voiceActivityCount(guildId);
                if (voice > 0) parts.push(`${numberFormat(voice)} in voice`);
            }
            children.push(<Menu.MenuItem id="vc-membercount" label={parts.join(" · ")} icon="Group" />);
        },
    },
});
