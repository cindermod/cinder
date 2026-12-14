/*
 * Cinder port of Vencord's PlatformIndicators (Devs.kemo, Devs.TheSun, Devs.Nuckyz, Devs.Ven).
 *
 * Same settings and the same data (each user's client status from presences; your own from your
 * sessions). The platforms are text instead of coloured icons with tooltips: after the message's
 * time ("2:41 PM  ·  Desktop, Mobile") and after the name in the server member list. Phoenix has no
 * profile-badge slot Cinder can add to yet.
 */

import { addMemberListDecorator, removeMemberListDecorator } from "@api/MemberListDecorators";
import { addMessageDecoration, removeMessageDecoration } from "@api/MessageDecorations";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { AuthenticationStore, PresenceStore, SessionsStore } from "@webpack/common";

type ClientStatusMap = Record<string, string>;

const platformMap: Record<string, string> = {
    embedded: "Embedded (Console or Game)",
    vr: "VR"
};

const indicatorLocations = {
    list: {
        description: "In the member list",
        onEnable: () => addMemberListDecorator("platform-indicator", props => renderPlatformIndicators(props.user), "guilds"),
        onDisable: () => removeMemberListDecorator("platform-indicator")
    },
    badges: {
        description: "In user profiles, as badges",
        onEnable: () => { },
        onDisable: () => { }
    },
    messages: {
        description: "Inside messages",
        onEnable: () => addMessageDecoration("platform-indicator", props => renderPlatformIndicators(props.message?.author)),
        onDisable: () => removeMessageDecoration("platform-indicator")
    }
};

const settings = definePluginSettings({
    ...Object.fromEntries(
        Object.entries(indicatorLocations).map(([key, value]) => {
            return [key, {
                type: OptionType.BOOLEAN,
                description: `Show indicators ${value.description.toLowerCase()}` + (key === "badges" ? " (not on Phoenix yet)" : ""),
                restartNeeded: true,
                default: true
            }];
        })
    ),
    colorMobileIndicator: {
        type: OptionType.BOOLEAN,
        description: "Whether to make the mobile indicator match the color of the user status.",
        default: true,
        restartNeeded: true
    }
});

function getPlatformTooltip(platform: string): string {
    return platformMap[platform] ?? platform.charAt(0).toUpperCase() + platform.slice(1);
}

function getOwnStatus(): ClientStatusMap {
    const sessions = SessionsStore.getSessions();
    if (!sessions || typeof sessions !== "object") {
        return {};
    }

    const sortedSessions = Object.values(sessions as Record<string, any>).sort(({ status: a }, { status: b }) => {
        if (a === b) return 0;
        if (a === "online") return 1;
        if (b === "online") return -1;
        if (a === "idle") return 1;
        if (b === "idle") return -1;
        return 0;
    });

    return Object.values(sortedSessions).reduce((acc, curr) => {
        if (curr.clientInfo.client !== "unknown")
            acc[curr.clientInfo.client] = curr.status;
        return acc;
    }, {} as ClientStatusMap);
}

function renderPlatformIndicators(user: any) {
    if (!user || user.bot) return null;
    const statusMap: ClientStatusMap = user.id === AuthenticationStore.getId()
        ? getOwnStatus()
        : PresenceStore.getClientStatus(user.id);
    const platforms = Object.keys(statusMap ?? {});
    if (!platforms.length) return null;
    return platforms.map(getPlatformTooltip).join(", ");
}

export default definePlugin({
    name: "PlatformIndicators",
    description: "Adds platform indicators (Desktop, Mobile, Web...) to users",
    tags: ["Appearance"],
    authors: [Devs.kemo, Devs.TheSun, Devs.Nuckyz, Devs.Ven],
    dependencies: ["MessageDecorationsAPI", "MemberListDecoratorsAPI"],
    settings,

    start() {
        Object.entries(indicatorLocations).forEach(([key, value]) => {
            if (settings.store[key]) value.onEnable();
        });
    },

    stop() {
        Object.entries(indicatorLocations).forEach(([_, value]) => {
            value.onDisable();
        });
    },
});
