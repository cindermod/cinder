/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoTrack (Devs.Cyn, Devs.Ven, Devs.Nuckyz, Devs.Arrow, Devs.Cramber).
 * Vencord stubs the analytics store; Phoenix sends its analytics as REST batches, so with badge
 * tracking off they are blocked, and with it on only badge events are kept. A batch left with none
 * still goes out as events: [] (Vencord sends nothing): dropping it would take failing the request
 * once its body is known, which Phoenix may report in X-Failed-Requests. Crash reporting is
 * switched off by the Cinder patcher itself.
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
        ifUnreadable: false,   // sends the least
        disabled() { return !this.store.disableAnalytics; }
    }
});

const gameEvents = new Set(["launch_game", "running_game_heartbeat"]);
const streamEvents = new Set(["media_session_joined", "video_stream_started", "video_stream_ended"]);

export default definePlugin({
    name: "NoTrack",
    description: "Disable Discord's tracking (analytics/'science'), metrics and Sentry crash reporting",
    protects: "your activity from Discord's analytics",   // runs first; never sent without it where the host can stop it
    authors: [Devs.Cyn, Devs.Ven, Devs.Nuckyz, Devs.Arrow, Devs.Cramber],
    privacy: [],
    security: [],
    required: true,
    settings,

    isBadgeEvent(type: string, properties?: Record<string, unknown>) {
        if (gameEvents.has(type)) return true;
        return streamEvents.has(type) && properties?.context === "stream" && properties.participant_type !== "receiver";
    },

    // Should its handler fail, run out of time or not be running, these go as "{}" (Discord turns
    // it down; nothing waits for the answer), never as they came: a failing NoTrack never tracks.
    httpRefusable: ["POST /science", "POST /metrics/v2"],

    // Badge tracking off: Vencord swaps the analytics store for a stub, so no batch is ever sent.
    // Blocked before it starts, as SilentTyping blocks typing.
    httpBlock: {
        "POST /science"() {
            return settings.store.disableAnalytics && !settings.store.allowBadgeTracking;
        },
    },
    // Badge tracking on: Vencord drops a batch with no badge events too, but the body is only known
    // once the request is under way, so here it goes out empty (events: []).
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
