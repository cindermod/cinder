/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's MessageLatency (Devs.arHSM).
 *
 * Same settings and the same measurement (the message id's time minus its nonce's time, so only
 * messages that arrived over the gateway while Discord was open). Phoenix has no tooltips Cinder
 * can add, so instead of Vencord's coloured icon with a tooltip, the text Vencord shows in that
 * tooltip goes after the message's time ("1:06 PM · delay of 3 seconds").
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { isNonNullish } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { AuthenticationStore, SnowflakeUtils } from "@webpack/common";

type DiffKey = "days" | "hours" | "minutes" | "seconds" | "milliseconds";

const DISCORD_KT_DELAY = 1471228928;

const settings = definePluginSettings({
    latency: {
        type: OptionType.NUMBER,
        description: "Threshold in seconds for latency indicator",
        default: 2,
        min: 0
    },
    detectDiscordKotlin: {
        type: OptionType.BOOLEAN,
        description: "Detect old Discord Android clients",
        default: true
    },
    showMillis: {
        type: OptionType.BOOLEAN,
        description: "Show milliseconds",
        default: false
    },
    ignoreSelf: {
        type: OptionType.BOOLEAN,
        description: "Don't add indicator to your own messages",
        default: false
    }
});

export default definePlugin({
    name: "MessageLatency",
    description: "Displays an indicator for messages that took ≥n seconds to send",
    tags: ["Chat", "Utility"],
    authors: [Devs.arHSM],
    settings,

    stringDelta(delta: number, showMillis: boolean) {
        const diff: Record<DiffKey, number> = {
            days: Math.floor(delta / (60 * 60 * 24 * 1000)),
            hours: Math.floor((delta / (60 * 60 * 1000)) % 24),
            minutes: Math.floor((delta / (60 * 1000)) % 60),
            seconds: Math.floor(delta / 1000 % 60),
            milliseconds: Math.floor(delta % 1000)
        };
        const str = (k: DiffKey) => diff[k] > 0 ? `${diff[k]} ${diff[k] > 1 ? k : k.substring(0, k.length - 1)}` : null;
        const keys = Object.keys(diff) as DiffKey[];
        const ts = keys.reduce((prev, k) => {
            const s = str(k);
            return prev + (
                isNonNullish(s)
                    ? (prev !== ""
                        ? (showMillis ? k === "milliseconds" : k === "seconds")
                            ? " and "
                            : " "
                        : "") + s
                    : ""
            );
        }, "");
        return ts || "0 seconds";
    },

    latencyTooltipData(message: any) {
        const { latency, detectDiscordKotlin, showMillis, ignoreSelf } = settings.store;
        const { id, nonce } = message;

        // Message wasn't received through gateway
        if (!isNonNullish(nonce)) return null;

        // Bots basically never send a nonce, and if someone does do it then it's usually not a snowflake
        if (message.author.bot) return null;
        if (ignoreSelf && message.author.id === AuthenticationStore.getId()) return null;

        let isDiscordKotlin = false;
        // Discord's extractTimestamp gives NaN for a nonce that is not a number (so Vencord shows
        // nothing); Cinder's BigInt one throws instead.
        let delta: number;
        try {
            delta = SnowflakeUtils.extractTimestamp(id) - SnowflakeUtils.extractTimestamp(nonce); // milliseconds
        } catch {
            return null;
        }
        if (!showMillis) {
            delta = Math.round(delta / 1000) * 1000;
        }

        // Old Discord Android clients have a delay of around 17 days
        if (-delta >= DISCORD_KT_DELAY - 86400000) { // One day of padding for good measure
            isDiscordKotlin = detectDiscordKotlin;
            delta += DISCORD_KT_DELAY;
        }

        // This is when the user's clock is ahead. Can't do anything if the clock is behind
        const abs = Math.abs(delta);
        const ahead = abs !== delta;
        const latencyMillis = latency * 1000;

        const stringDelta = abs >= latencyMillis ? this.stringDelta(abs, showMillis) : null;

        return (abs >= latencyMillis || isDiscordKotlin) ? { delta: stringDelta, ahead, isDiscordKotlin } : null;
    },

    renderMessageDecoration({ message }: { message: any; }) {
        const d = this.latencyTooltipData(message);
        if (!isNonNullish(d)) return null;
        if (!d.delta) return "old Discord Android client";
        return (d.ahead ? `clock ${d.delta} ahead` : `delay of ${d.delta}`) + (d.isDiscordKotlin ? ", old Discord Android client" : "");
    },
});
