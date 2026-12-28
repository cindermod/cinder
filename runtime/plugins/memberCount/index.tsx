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
 * has one switch. Older installations used either of two switches to show the same item.
 * Total members come from the guild (READY, kept current by member joins/leaves and the member
 * list). Online members come from the member list Phoenix receives (as Vencord's
 * OnlineMemberCountStore); until Phoenix has loaded one for the server, Cinder asks Discord for the
 * server's approximate counts once (GET /guilds/:id?with_counts=true, where Vencord preloads the
 * member list) and shows "?" meanwhile. Voice counts members in voice channels you can see.
 */

import { definePluginSettings, savedValue } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { accountCertain, currentLogin } from "cinder/stores";
import { ChannelStore, GuildMemberCountStore, Menu, PermissionsBits, PermissionStore, RestAPI, VoiceStateStore } from "@webpack/common";

export const settings = definePluginSettings({
    // Keep the old keys available for imports. Until the menu choice is set,
    // a user who disabled both old locations still sees no counts.
    toolTip: { type: OptionType.BOOLEAN, description: "Legacy tooltip choice", hidden: true, default: true },
    memberList: { type: OptionType.BOOLEAN, description: "Legacy member list choice", hidden: true, default: true },
    showInMenu: {
        type: OptionType.BOOLEAN,
        description: "Show member counts in the message menu",
        get default(): boolean {
            return savedValue("MemberCount", "memberList") !== false || savedValue("MemberCount", "toolTip") !== false;
        }
    },
    voiceActivity: {
        type: OptionType.BOOLEAN,
        description: "Include members in visible voice channels when counts are shown",
        default: true
    }
});

// Intl.NumberFormat is not available in Cinder's JS engine.
export const numberFormat = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// Approximate counts fetched when Phoenix has no member list for the guild (Vencord: ensureCount).
let owner: ReturnType<typeof currentLogin> = null;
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
    description: "See online, total and voice counts in the menu on a server message.",
    tags: ["Servers", "Utility"],
    authors: [Devs.Ven, Devs.Commandtechno, Devs.Apexo],
    privacy: [],
    security: [],
    settings,

    stop() {
        owner = null;
        approx.clear();
    },

    contextMenus: {
        message(children, { message }) {
            if (!settings.store.showInMenu || !accountCertain()) return;
            if (owner !== currentLogin()) {
                owner = currentLogin();
                approx.clear();
            }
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
