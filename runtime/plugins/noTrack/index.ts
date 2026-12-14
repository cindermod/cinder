/*
 * Cinder port of Vencord's NoTrack (Devs.Cyn, Devs.Ven, Devs.Nuckyz, Devs.Arrow, Devs.Cramber).
 * Vencord stubs the analytics store; Phoenix sends its analytics as REST batches, so this empties
 * them on the way out (keeping badge events if asked). Crash reporting is switched off by the
 * Cinder patcher itself.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    disableAnalytics: {
        type: OptionType.BOOLEAN,
        description: "Block Discord's tracking analytics",
        default: true,
    },
    allowBadgeTracking: {
        type: OptionType.BOOLEAN,
        description: "Still send the events needed for badges to track your progress (eg: hours played, hours streamed)",
        default: true,
        disabled() { return !this.store.disableAnalytics; }
    }
});

const gameEvents = new Set(["launch_game", "running_game_heartbeat"]);
const streamEvents = new Set(["media_session_joined", "video_stream_started", "video_stream_ended"]);

export default definePlugin({
    name: "NoTrack",
    description: "Disable Discord's tracking (analytics/'science'), metrics and Sentry crash reporting",
    authors: [Devs.Cyn, Devs.Ven, Devs.Nuckyz, Devs.Arrow, Devs.Cramber],
    required: true,
    settings,

    isBadgeEvent(type: string, properties?: Record<string, unknown>) {
        if (gameEvents.has(type)) return true;
        return streamEvents.has(type) && properties?.context === "stream" && properties.participant_type !== "receiver";
    },

    httpRequest: {
        "POST /science"(body) {
            if (!settings.store.disableAnalytics || !Array.isArray(body?.events)) return;
            const events = settings.store.allowBadgeTracking
                ? body.events.filter(e => this.isBadgeEvent(e?.type, e?.properties))
                : [];
            return { ...body, events };
        },
        "POST /metrics/v2"(body) {
            if (Array.isArray(body?.metrics)) return { ...body, metrics: [] };
        },
    },
});
