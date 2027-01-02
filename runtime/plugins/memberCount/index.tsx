/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's MemberCount (Devs.Ven, Devs.Commandtechno, Devs.Apexo).
 *
 * The counts are above the member list, as Vencord's. Where Cinder has no place there, they are in the
 * menu on a server message instead: "12 online · 1,234 members · 3 in voice". Phoenix's server tooltip
 * has no place for them, so Vencord's toolTip setting is only kept.
 * Total members come from the guild (READY, kept current by member joins/leaves and the member
 * list). Online members come from the member list Phoenix receives (as Vencord's
 * OnlineMemberCountStore); until Phoenix has loaded one for the server, Cinder asks Discord for the
 * server's approximate counts once (GET /guilds/:id?with_counts=true, where Vencord preloads the
 * member list) and shows "?" meanwhile. Voice counts members in voice channels you can see.
 */

import { definePluginSettings, savedValue } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildMemberCountStore, Menu, PermissionsBits, PermissionStore, RestAPI, Tooltip, VoiceStateStore } from "@webpack/common";
import { hostWorks } from "cinder/host";
import { accountCertain, currentLogin, shownChannelId } from "cinder/stores";
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";

const aboveList = () => hostWorks("slot.memberList");

export const settings = definePluginSettings({
    memberList: {
        type: OptionType.BOOLEAN,
        description: "Show member count in the member list",
        default: true,
        hidden: () => !aboveList()
    },
    showInMenu: {
        type: OptionType.BOOLEAN,
        description: "Show member counts in the message menu",
        hidden: aboveList,
        get default(): boolean {
            return savedValue("MemberCount", "memberList") !== false || savedValue("MemberCount", "toolTip") !== false;
        }
    },
    voiceActivity: {
        type: OptionType.BOOLEAN,
        description: "Show voice activity with member count in the member list",
        default: true
    }
}).withPrivateSettings<{
    // Kept as an import key. Until the menu choice is set, a user who
    // disabled both of Vencord's places still sees no counts there.
    toolTip?: boolean;
}>(["toolTip"]);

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

/** The counts of a server, or nothing while its size is not known. */
function countsOf(guildId: string, channel: any) {
    if (owner !== currentLogin()) {
        owner = currentLogin();
        approx.clear();
    }
    let online = GuildMemberCountStore.getOnlineCount(guildId, channel);
    if (online == null) {
        ensureCount(guildId);
        online = approx.get(guildId)?.online;
    }
    const total = GuildMemberCountStore.getMemberCount(guildId) ?? approx.get(guildId)?.total;
    if (total == null) return;
    return {
        online: online != null ? numberFormat(online) : "?",
        total: numberFormat(total),
        voice: settings.store.voiceActivity ? voiceActivityCount(guildId) : 0
    };
}

const Icon = ({ size, color, path }: { size: number; color: string; path: string; }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" color={color}><path fill="currentColor" d={path} /></svg>
);
const DOT = "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z";
const RING = "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z";
const VOICE = "M12 2.5a4 4 0 0 0-4 4v4a4 4 0 0 0 8 0v-4a4 4 0 0 0-4-4ZM6 10.5a1 1 0 1 0-2 0 8 8 0 0 0 7 7.9v2.1H8.5a1 1 0 1 0 0 2h7a1 1 0 1 0 0-2H13v-2.1a8 8 0 0 0 7-7.9 1 1 0 1 0-2 0 6 6 0 0 1-12 0Z";

const Count = ({ text, color, children, icon }: { text: string; color: string; children: string; icon: any; }) => (
    <Tooltip text={text} position="bottom">
        {props => (
            <div {...props} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {icon}
                <span style={{ color }}>{children}</span>
            </div>
        )}
    </Tooltip>
);

const ONLINE = "var(--status-positive, #23a55a)", OTHER = "var(--status-offline, #80848e)";

const MemberCount = ErrorBoundary.wrap(() => {
    if (!settings.store.memberList || !accountCertain()) return null;
    const channelId = shownChannelId();
    const channel: any = channelId && ChannelStore.getChannel(channelId), guildId = channel?.guild_id;
    const counts = guildId ? countsOf(guildId, channel) : undefined;
    if (!counts) return null;
    return (
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 14, width: "100%", padding: "16px 16px 0", flexShrink: 0 }}>
            <Count text={`${counts.online} online in this channel`} color={ONLINE} icon={<Icon size={18} color={ONLINE} path={DOT} />}>{counts.online}</Count>
            <Count text={`${counts.total} total server members`} color={OTHER} icon={<Icon size={15} color={OTHER} path={RING} />}>{counts.total}</Count>
            {counts.voice > 0 &&
                <Count text={`${numberFormat(counts.voice)} members in voice`} color={OTHER} icon={<Icon size={15} color={OTHER} path={VOICE} />}>{numberFormat(counts.voice)}</Count>}
        </div>
    );
}, { noop: true });
const render = () => <MemberCount />;

export default definePlugin({
    name: "MemberCount",
    description: "Shows how many members a server has, how many are online and how many are in voice channels.",
    tags: ["Servers", "Utility"],
    authors: [Devs.Ven, Devs.Commandtechno, Devs.Apexo],
    privacy: [],
    security: [],
    settings,
    uses: ["slot.memberList"],

    start() {
        if (aboveList()) addSlotRenderer("memberlist-above", render);
    },

    stop() {
        removeSlotRenderer("memberlist-above", render);
        owner = null;
        approx.clear();
    },

    contextMenus: {
        message(children, { message }) {
            if (aboveList() || !settings.store.showInMenu || !accountCertain()) return;
            const channel: any = message?.channel_id && ChannelStore.getChannel(message.channel_id), guildId = channel?.guild_id;
            if (!guildId) return;

            const counts = countsOf(guildId, channel);
            if (!counts) return;

            const parts = [`${counts.online} online`, `${counts.total} members`];
            if (counts.voice > 0) parts.push(`${numberFormat(counts.voice)} in voice`);
            children.push(<Menu.MenuItem id="vc-membercount" label={parts.join(" · ")} icon="Group" />);
        },
    },
});
