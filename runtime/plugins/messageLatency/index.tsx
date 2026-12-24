/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's MessageLatency (Devs.arHSM).
 *
 * Same settings, the same measurement (the message id's time minus its nonce's time, so only
 * messages that arrived over the gateway while Discord was open) and the same signal-bars icon with
 * the same tooltip. Differences, from what Cinder's message decorations can draw:
 * - The icon goes after the message's time (Vencord puts it before the name), as a decoration.
 * - Its tooltip text is a line in the time's own tooltip (Phoenix's, when the time is hovered).
 * - Icons in text are drawn in one colour, so the bars Vencord greys out ("text-muted") are drawn
 *   faded in the icon's colour instead; the colour is that of Vencord's first bar, which tells the
 *   four states apart (warning, danger, too long or clock ahead, old Android client).
 * - Where the icon can't be drawn (no icons in text on the build, or all icon slots used), Cinder
 *   shows its aria-label instead: a short text ("delay of 3 seconds"), set after the Tooltip's props.
 */

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import { isNonNullish } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { AuthenticationStore, SnowflakeUtils, Tooltip } from "@webpack/common";

type FillValue = ("status-danger" | "status-warning" | "status-positive" | "text-muted");
type Fill = [FillValue, FillValue, FillValue];
type DiffKey = "days" | "hours" | "minutes" | "seconds" | "milliseconds";

const DISCORD_KT_DELAY = 1471228928;
// Cinder: how strongly a bar Vencord greys out is drawn (icons in text have one colour).
const UNLIT_OPACITY = 0.3;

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
    privacy: [],
    security: [],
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

        // Also thanks dziurwa
        // 2 minutes
        const TROLL_LIMIT = 2 * 60 * 1000;

        const fill: Fill = isDiscordKotlin
            ? ["status-positive", "status-positive", "text-muted"]
            : delta >= TROLL_LIMIT || ahead
                ? ["text-muted", "text-muted", "text-muted"]
                : delta >= (latencyMillis * 2)
                    ? ["status-danger", "text-muted", "text-muted"]
                    : ["status-warning", "status-warning", "text-muted"];

        return (abs >= latencyMillis || isDiscordKotlin) ? { delta: stringDelta, ahead, fill, isDiscordKotlin } : null;
    },

    Tooltip() {
        return ErrorBoundary.wrap(({ message }: { message: any; }) => {
            const d = this.latencyTooltipData(message);
            if (!isNonNullish(d)) return null;

            let text: string;
            if (!d.delta) {
                text = "User is suspected to be on an old Discord Android client";
            } else {
                text = (d.ahead ? `This user's clock is ${d.delta} ahead.` : `This message was sent with a delay of ${d.delta}.`) + (d.isDiscordKotlin ? " User is suspected to be on an old Discord Android client." : "");
            }

            // Cinder: the icon's text where it can't be drawn.
            const label = !d.delta
                ? "old Discord Android client"
                : (d.ahead ? `clock ${d.delta} ahead` : `delay of ${d.delta}`) + (d.isDiscordKotlin ? ", old Discord Android client" : "");

            return <Tooltip
                text={text}
                position="top"
            >
                {props => <this.Icon delta={d.delta} fill={d.fill} props={props} label={label} />}
            </Tooltip>;
        }, { noop: true });
    },

    Icon({ delta, fill, props, label }: {
        delta: string | null;
        fill: Fill,
        props: Record<string, any>;
        label?: string;
    }) {
        // Cinder: the icon's colour is the root's fill; a bar in another colour is drawn faded.
        const bar = (i: number) => fill[i] === fill[0] ? {} : { opacity: UNLIT_OPACITY };
        return <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 16 16"
            width="12"
            height="12"
            role="img"
            fill={`var(--${fill[0]})`}
            style={{ marginRight: "8px", verticalAlign: -1 }}
            aria-label={delta ?? "Old Discord Android client"}
            aria-hidden="false"
            {...props}
            {...(label ? { "aria-label": label } : {})}
        >
            <path
                fill={`var(--${fill[0]})`}
                {...bar(0)}
                d="M4.8001 12C4.8001 11.5576 4.51344 11.2 4.16023 11.2H2.23997C1.88676 11.2 1.6001 11.5576 1.6001 12V13.6C1.6001 14.0424 1.88676 14.4 2.23997 14.4H4.15959C4.5128 14.4 4.79946 14.0424 4.79946 13.6L4.8001 12Z"
            />
            <path
                fill={`var(--${fill[1]})`}
                {...bar(1)}
                d="M9.6001 7.12724C9.6001 6.72504 9.31337 6.39998 8.9601 6.39998H7.0401C6.68684 6.39998 6.40011 6.72504 6.40011 7.12724V13.6727C6.40011 14.0749 6.68684 14.4 7.0401 14.4H8.9601C9.31337 14.4 9.6001 14.0749 9.6001 13.6727V7.12724Z"
            />
            <path
                fill={`var(--${fill[2]})`}
                {...bar(2)}
                d="M14.4001 2.31109C14.4001 1.91784 14.1134 1.59998 13.7601 1.59998H11.8401C11.4868 1.59998 11.2001 1.91784 11.2001 2.31109V13.6888C11.2001 14.0821 11.4868 14.4 11.8401 14.4H13.7601C14.1134 14.4 14.4001 14.0821 14.4001 13.6888V2.31109Z"
            />
        </svg>;
    },

    // Vencord patches the header to render <Tooltip message={...} />; Cinder shows it as a message
    // decoration (after the time).
    renderMessageDecoration({ message }: { message: any; }) {
        const LatencyTooltip = this.Tooltip();
        return <LatencyTooltip message={message} />;
    },
});
